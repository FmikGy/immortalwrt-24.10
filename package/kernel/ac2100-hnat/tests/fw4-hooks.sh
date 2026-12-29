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
mkdir -p "$stub" "$pre"

cat > "$stub/utpl" <<'STUB'
#!/bin/sh
printf 'utpl %s\n' "$*" >> "$TEST_LOG"
STUB
cat > "$stub/nft" <<'STUB'
#!/bin/sh
cat >/dev/null
printf 'nft\n' >> "$TEST_LOG"
STUB
chmod +x "$stub/utpl" "$stub/nft"

sed -e "s|^MAIN=/usr/share/firewall4/main.uc\$|MAIN=$tmp/main.uc|" \
	-e "s|^LOCK=/var/run/fw4.lock\$|LOCK=$tmp/fw4.lock|" \
	-e "s|^STATE=/var/run/fw4.state\$|STATE=$state|" \
	-e "s|/etc/firewall4.d/pre|$pre|g" "$fw4" > "$tmp/fw4"
[ -x "$tmp/fw4" ] || chmod +x "$tmp/fw4"

fail() {
	echo "fw4 hook test: $*" >&2
	exit 1
}

run_fw4() {
	action=$1
	TEST_LOG="$log" TEST_STATE="$state" PATH="$stub:$PATH" \
		bash "$tmp/fw4" "$action"
}

cat > "$pre/10-log" <<'HOOK'
#!/bin/sh
if [ -f "$TEST_STATE" ]; then state=yes; else state=no; fi
printf 'hook %s state=%s\n' "$1" "$state" >> "$TEST_LOG"
HOOK
chmod +x "$pre/10-log"

: > "$log"
rm -f "$state"
run_fw4 start || fail "start with non-conflicting hook failed"
[ "$(head -n 1 "$log")" = "hook start state=no" ] ||
	fail "hook did not run before nft"
grep -q '^utpl ' "$log" || fail "utpl was not invoked"
grep -q '^nft$' "$log" || fail "nft was not invoked"

: > "$log"
printf 'state\n' > "$state"
run_fw4 reload || fail "reload with hook failed"
[ "$(head -n 1 "$log")" = "hook reload state=yes" ] ||
	fail "hook did not run before state removal"
[ ! -e "$state" ] || fail "state was not removed after successful hook"

: > "$log"
printf 'state\n' > "$state"
run_fw4 restart || fail "restart with hook failed"
grep -q '^hook start state=no$' "$log" ||
	fail "restart did not present a normalized start action to hooks"

rm -f "$pre"/*
cat > "$pre/10-fail" <<'HOOK'
#!/bin/sh
printf 'fail %s\n' "$1" >> "$TEST_LOG"
exit 1
HOOK
chmod +x "$pre/10-fail"
: > "$log"
printf 'state\n' > "$state"
if run_fw4 reload 2>/dev/null; then
	fail "failing hook did not abort fw4"
fi
[ "$(cat "$log")" = "fail reload" ] || fail "fw4 continued after hook failure"
[ -f "$state" ] || fail "failed hook removed existing state"

rm -f "$pre"/*
touch "$tmp/main.uc"
: > "$log"
rm -f "$state"
run_fw4 start || fail "start without hooks failed"
if grep -q '^hook ' "$log"; then fail "stale hook ran"; fi
grep -q '^nft$' "$log" || fail "nft did not run without hooks"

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
