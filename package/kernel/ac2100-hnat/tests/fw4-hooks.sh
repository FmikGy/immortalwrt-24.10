#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

fw4=${1:?usage: fw4-hooks.sh FW4_SCRIPT}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
stub=$tmp/bin
pre=$tmp/pre
log=$tmp/log
state=$tmp/fw4.state
table=$tmp/table
mkdir -p "$stub" "$pre"

cat > "$stub/utpl" <<'STUB'
#!/bin/sh
echo "utpl $ACTION" >> "$TEST_LOG"
if [ "$ACTION" = restart ]; then
	printf 'new state\n' > "$FW4_RESTART_STATE" || exit 1
	printf 'destroy table inet fw4\ntable inet fw4 { }\n'
	[ "$TEST_FAILURE" != render ] || exit 1
fi
STUB
cat > "$stub/nft" <<'STUB'
#!/bin/sh
case "$*" in
	'list tables inet')
		[ ! -f "$TEST_TABLE" ] || echo 'table inet fw4'
	;;
	'delete table inet fw4')
		echo delete >> "$TEST_LOG"
		rm -f "$TEST_TABLE"
	;;
	*)
		phase=apply
		if [ "$1" = -c ]; then phase=check; shift; fi
		[ "$1" = -f ] || exit 1
		cat "$2" > "$TEST_LOG.$phase" || exit 1
		echo "nft $phase" >> "$TEST_LOG"
		[ "$TEST_FAILURE" != "$phase" ] || exit 1
		if [ "$phase" = apply ]; then echo new > "$TEST_TABLE"; fi
	;;
esac
STUB
chmod +x "$stub/utpl" "$stub/nft"

sed -e "s|^MAIN=/usr/share/firewall4/main.uc\$|MAIN=$tmp/main.uc|" \
	-e "s|^LOCK=/var/run/fw4.lock\$|LOCK=$tmp/fw4.lock|" \
	-e "s|^STATE=/var/run/fw4.state\$|STATE=$state|" \
	-e "s|/etc/firewall4.d/pre|$pre|g" "$fw4" > "$tmp/fw4"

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
printf 'hook %s state=%s\n' "$1" "$state" >> "$TEST_LOG"
[ "$TEST_FAILURE" != hook ]
HOOK
chmod +x "$pre/10-log"

: > "$log"
run_fw4 start || fail "start with non-conflicting hook failed"
[ "$(head -n 1 "$log")" = "hook start state=no" ] ||
	fail "hook did not run before nft"
grep -q '^utpl start$' "$log" || fail "utpl was not invoked"
grep -q '^nft apply$' "$log" || fail "nft was not invoked"

: > "$log"
printf 'state\n' > "$state"
run_fw4 reload || fail "reload with hook failed"
[ "$(head -n 1 "$log")" = "hook reload state=yes" ] ||
	fail "hook did not run before state removal"
[ ! -e "$state" ] || fail "state was not removed after successful hook"

: > "$log"
echo original > "$state"
if run_fw4 reload hook 2>/dev/null; then fail "reload ignored hook failure"; fi
[ "$(cat "$log")" = "hook reload state=yes" ] || fail "fw4 continued after hook failure"
[ "$(cat "$state")" = original ] || fail "failed hook removed existing state"

for phase in hook render check apply; do
	: > "$log"
	echo old > "$table"
	echo original > "$state"
	if run_fw4 restart "$phase" 2>/dev/null; then fail "restart ignored $phase failure"; fi
	[ "$(cat "$table")" = old ] || fail "$phase failure lost the previous table"
	[ "$(cat "$state")" = original ] || fail "$phase failure lost the previous state"
	if grep -qE '^(delete|utpl includes)$' "$log"; then fail "restart continued after $phase failure"; fi
	if [ "$phase" = apply ]; then
		grep -q '^nft apply$' "$log" || fail "apply failure was not reached"
	elif grep -q '^nft apply$' "$log"; then
		fail "applied rules after $phase failure"
	fi
	case "$phase" in
		hook|apply) [ "$(grep -c '^hook start state=yes$' "$log")" = 1 ] || fail "incorrect restart hook" ;;
		*) if grep -q '^hook ' "$log"; then fail "hook ran on invalid rules"; fi ;;
	esac
done

for existing in yes no; do
	: > "$log"
	if [ "$existing" = no ]; then rm -f "$table" "$state"; fi
	run_fw4 restart || fail "restart with table=$existing failed"
	[ "$(cat "$log")" = "utpl restart
nft check
hook start state=$existing
nft apply
utpl includes" ] || fail "restart order or hook count changed"
	cmp "$log.check" "$log.apply" || fail "applied rules differ from checked rules"
	[ "$(cat "$table")" = new ] && [ "$(cat "$state")" = "new state" ] || fail "restart did not publish state"
done
[ -z "$(find "$tmp" -name 'fw4.state.*')" ] || fail "restart leaked temporary files"

rm -f "$pre"/*
: > "$log"
rm -f "$state"
run_fw4 start || fail "start without hooks failed"
if grep -q '^hook ' "$log"; then fail "stale hook ran"; fi
grep -q '^nft apply$' "$log" || fail "nft did not run without hooks"

cat > "$pre/10-not-executable" <<'HOOK'
#!/bin/sh
printf 'should-not-run\n' >> "$TEST_LOG"
exit 1
HOOK
chmod 0644 "$pre/10-not-executable"
: > "$log"
rm -f "$state"
run_fw4 start || fail "non-executable hook was not ignored"
if grep -q '^should-not-run$' "$log"; then fail "non-executable hook ran"; fi

echo 'fw4 hook tests passed'
