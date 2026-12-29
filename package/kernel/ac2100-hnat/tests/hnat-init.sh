#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

init=${1:?usage: hnat-init.sh INIT_SCRIPT}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
stub=$tmp/bin
mkdir -p "$stub"
control=$tmp/enable
log=$tmp/log

cat > "$stub/uci" <<'STUB'
#!/bin/sh
case "$*" in
	*"ac2100_hnat.main.enabled"*) printf '%s\n' "${TEST_HNAT_ENABLED:-0}" ;;
	*"flow_offloading_hw"*) printf '%s\n' "${TEST_FLOW_HW:-0}" ;;
	*"flow_offloading"*) printf '%s\n' "${TEST_FLOW:-0}" ;;
	*) exit 1 ;;
esac
STUB
cat > "$stub/logger" <<'STUB'
#!/bin/sh
printf 'logger %s\n' "$*" >> "$TEST_LOG"
STUB
cat > "$stub/modprobe" <<'STUB'
#!/bin/sh
printf 'modprobe %s\n' "$*" >> "$TEST_LOG"
[ -z "${TEST_CONTROL:-}" ] || printf '0\n' > "$TEST_CONTROL"
STUB
cat > "$stub/nft" <<'STUB'
#!/bin/sh
if [ "${TEST_NFT_ACTIVE:-0}" = 1 ]; then
	printf 'table inet fw4 {\n\tflowtable ft {\n\t}\n}\n'
else
	printf 'table inet fw4 {\n}\n'
fi
STUB
chmod +x "$stub/uci" "$stub/logger" "$stub/modprobe" "$stub/nft"

fail() {
	echo "hnat-init test: $*" >&2
	exit 1
}

reset_case() {
	rm -rf "$control"
	rm -f "$tmp/status"
	: > "$log"
	hnat=0
	flow=0
	flow_hw=0
	nft_active=0
}

run_init() {
	action=$1
	PATH="$stub:$PATH" TEST_LOG="$log" TEST_CONTROL="$control" \
	TEST_HNAT_ENABLED="$hnat" TEST_FLOW="$flow" TEST_FLOW_HW="$flow_hw" \
	TEST_NFT_ACTIVE="$nft_active" AC2100_HNAT_CONTROL="$control" \
	AC2100_HNAT_LOCK="$tmp/lock" AC2100_HNAT_STATUS="$tmp/status" \
	sh -c '. "$1"; shift; "$@"' sh "$init" "$action"
}

assert_control() {
	[ -f "$control" ] || fail "missing control file"
	[ "$(cat "$control")" = "$1" ] || fail "control is $(cat "$control"), expected $1"
}

reset_case
run_init start || fail "disabled start failed"
[ ! -e "$control" ] || fail "disabled start created control"
if grep -q '^modprobe ' "$log"; then fail "disabled start loaded module"; fi

reset_case
hnat=1
printf 'active 0\n' > "$tmp/status"
run_init start || fail "enabled start failed"
assert_control 1
grep -q '^modprobe mtkhnat$' "$log" || fail "enabled start did not load module"
grep -q 'waiting for an Ethernet interface' "$log" || fail "pending start was not logged"

reset_case
hnat=1 flow=1
printf '1\n' > "$control"
run_init start || fail "conflicting start returned failure"
assert_control 0
grep -q 'flowtable is active' "$log" || fail "UCI conflict was not logged"
if grep -q '^modprobe ' "$log"; then fail "conflicting start loaded module"; fi

reset_case
hnat=1 nft_active=1
printf '1\n' > "$control"
run_init start || fail "runtime conflict start returned failure"
assert_control 0
grep -q 'flowtable is active' "$log" || fail "runtime conflict was not logged"

reset_case
hnat=1 flow_hw=1
printf '1\n' > "$control"
run_init start || fail "hardware offload conflict start returned failure"
assert_control 0

reset_case
hnat=1
run_init reconcile || fail "non-conflicting reconcile failed"
[ ! -e "$control" ] || fail "reconcile created control"
if grep -q '^modprobe ' "$log"; then fail "reconcile loaded module"; fi

reset_case
hnat=1 flow=1
printf '1\n' > "$control"
run_init reconcile || fail "conflicting reconcile failed"
assert_control 0
grep -q 'before a firewall ruleset' "$log" || fail "reconcile did not log conflict"

reset_case
hnat=0 flow_hw=1
run_init start || fail "disabled hardware-offload warning start failed"
grep -q 'native MT7621 hardware offload is disabled' "$log" ||
	fail "native offload warning missing"

reset_case
printf '1\n' > "$control"
run_init stop || fail "stop failed"
assert_control 0

reset_case
mkdir "$control"
if run_init stop >/dev/null 2>&1; then
	fail "stop succeeded when control could not be written"
fi
grep -q 'failed to disable mtkhnat' "$log" || fail "write failure was not logged"
rmdir "$control"

if [ $# -ge 2 ]; then
	root=$2
	reset_case
	hnat=1
	flow=1
	printf '1\n' > "$control"
	PATH="$stub:$PATH" IPKG_INSTROOT="$root" TEST_LOG="$log" \
	TEST_CONTROL="$control" TEST_HNAT_ENABLED="$hnat" TEST_FLOW="$flow" \
	TEST_FLOW_HW="$flow_hw" TEST_NFT_ACTIVE="$nft_active" \
	AC2100_HNAT_CONTROL="$control" AC2100_HNAT_LOCK="$tmp/lock" \
	AC2100_HNAT_STATUS="$tmp/status" \
		sh "$root/etc/rc.common" "$init" reconcile || fail "rc.common reconcile failed"
	assert_control 0
	grep -q 'before a firewall ruleset' "$log" || fail "reconcile dispatch did not run"
fi

echo 'hnat init tests passed'
