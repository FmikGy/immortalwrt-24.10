#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

fw4=${1:?usage: fw4-hooks.sh FW4_SCRIPT}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
stub=$tmp/bin
pre=$tmp/pre
post=$tmp/post
log=$tmp/log
state=$tmp/fw4.state
table=$tmp/table
mkdir -p "$stub" "$pre" "$post"

cat > "$stub/utpl" <<'STUB'
#!/bin/sh
echo "utpl $ACTION" >> "$TEST_LOG"
case "$ACTION" in
	start|restart)
		[ -n "$FW4_STATE" ] && [ ! -e "$FW4_STATE" ] || exit 1
		[ "$TEST_FAILURE" = state ] || echo 'new state' > "$FW4_STATE"
		[ "$TEST_FAILURE" != empty ] || exit 0
		if [ "$ACTION" = restart ]; then
			echo 'destroy table inet fw4'
		else
			echo 'flush table inet fw4'
		fi
		echo 'table inet fw4 { }'
		[ "$TEST_FAILURE" != render ] || exit 1
	;;
	includes)
		[ "$(cat "$TEST_STATE")" = 'new state' ] || exit 1
		[ "$TEST_FAILURE" != includes ] || exit 1
	;;
	*) exit 1 ;;
esac
STUB
cat > "$stub/nft" <<'STUB'
#!/bin/sh
phase=apply
if [ "$1" = -c ]; then phase=check; shift; fi
[ "$1" = -f ] || exit 1
cat "$2" > "$TEST_LOG.$phase" || exit 1
echo "nft $phase" >> "$TEST_LOG"
[ "$TEST_FAILURE" != "$phase" ] || exit 1
if [ "$phase" = apply ]; then echo new > "$TEST_TABLE"; fi
STUB
chmod +x "$stub/utpl" "$stub/nft"

sed -e "s|^MAIN=/usr/share/firewall4/main.uc\$|MAIN=$tmp/main.uc|" \
	-e "s|^LOCK=/var/run/fw4.lock\$|LOCK=$tmp/fw4.lock|" \
	-e "s|^STATE=/var/run/fw4.state\$|STATE=$state|" \
	-e "s|/etc/firewall4.d/|$tmp/|g" "$fw4" > "$tmp/fw4"

fail() {
	echo "fw4 hook test: $*" >&2
	exit 1
}

run_fw4() {
	TEST_FAILURE="${2:-}" TEST_TABLE="$table" TEST_LOCK="$tmp/fw4.lock" \
	TEST_LOG="$log" TEST_STATE="$state" PATH="$stub:$PATH" \
		bash "$tmp/fw4" "$1"
}

cat > "$pre/10-log" <<'HOOK'
#!/bin/sh
if flock -n "$TEST_LOCK" true; then exit 1; fi
if [ -f "$TEST_STATE" ]; then state=yes; else state=no; fi
cmp "$FW4_RULESET" "$TEST_LOG.check" || exit 1
printf 'pre %s state=%s\n' "$1" "$state" >> "$TEST_LOG"
[ "$TEST_FAILURE" != hook ]
HOOK
cat > "$post/90-log" <<'HOOK'
#!/bin/sh
if flock -n "$TEST_LOCK" true; then exit 1; fi
[ -z "$FW4_RULESET" ] && [ "$(cat "$TEST_STATE")" = 'new state' ] || exit 1
echo "post $1" >> "$TEST_LOG"
[ "$TEST_FAILURE" != post ]
HOOK
chmod +x "$pre/10-log" "$post/90-log"

for action in start reload restart; do
	hook=$action
	render=start
	if [ "$action" = restart ]; then hook=start; render=restart; fi
	for phase in render empty state check hook apply; do
		: > "$log"
		if [ "$action" = start ]; then
			rm -f "$state" "$table"
			existing=no
		else
			echo original > "$state"
			echo old > "$table"
			existing=yes
		fi
		if run_fw4 "$action" "$phase" 2>/dev/null; then fail "$action ignored $phase failure"; fi
		if [ "$existing" = no ]; then
			[ ! -e "$table" ] && [ ! -e "$state" ] || fail "$action left stale state after $phase"
		else
			[ "$(cat "$table")" = old ] && [ "$(cat "$state")" = original ] ||
				fail "$action lost original table or cache after $phase"
		fi
		if grep -qE '^(post |utpl includes)' "$log"; then fail "$action ran includes after $phase failure"; fi
		if [ "$phase" = apply ]; then
			grep -q '^nft apply$' "$log" || fail "apply failure was not reached"
		elif grep -q '^nft apply$' "$log"; then
			fail "$action applied rules after $phase failure"
		fi
		case "$phase" in
			hook|apply) [ "$(grep -c "^pre $hook state=$existing$" "$log")" = 1 ] || fail "incorrect $action hook" ;;
			*) if grep -q '^pre ' "$log"; then fail "hook ran on invalid rules"; fi ;;
		esac
	done

	# Retry directly, without clearing any files left by the failed apply.
	: > "$log"
	run_fw4 "$action" || fail "$action retry failed"
	[ "$(cat "$log")" = "utpl $render
nft check
pre $hook state=$existing
nft apply
utpl includes
post $hook" ] || fail "$action order or hook count changed"
	cmp "$log.check" "$log.apply" || fail "applied rules differ from checked rules"
	[ "$(cat "$table")" = new ] && [ "$(cat "$state")" = "new state" ] || fail "$action did not publish state"
done
: > "$log"
if run_fw4 start 2>/dev/null; then fail "start accepted loaded state"; fi
rm -f "$state" "$table"
if run_fw4 reload 2>/dev/null; then fail "reload accepted missing state"; fi
[ ! -s "$log" ] || fail "invalid request reached renderer"
run_fw4 restart || fail "restart with no previous table failed"
for phase in includes post; do
	: > "$log"
	if run_fw4 reload "$phase" 2>/dev/null; then fail "ignored $phase error"; fi
	grep -q '^post reload$' "$log" || fail "post hook skipped after $phase"
done
[ -z "$(find "$tmp" -name 'fw4.state.*')" ] || fail "leaked temporary files"

rm -f "$pre"/* "$post"/*
: > "$log"
rm -f "$state"
run_fw4 start || fail "start without hooks failed"
grep -q '^nft apply$' "$log" || fail "nft did not run without hooks"
echo 'exit 1' > "$pre/10-not-executable"
chmod 0644 "$pre/10-not-executable"
run_fw4 reload || fail "non-executable hook was not ignored"

echo 'fw4 hook tests passed'
