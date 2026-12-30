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
if [ -n "$FW4_RULESET" ]; then
	[ "$1" = -c ] && [ "$2" = "include \"$FW4_RULESET\"
list flowtables" ] || exit 2
	echo 'nft candidate' >> "$TEST_LOG"
else
	[ "$*" = "list flowtables" ] || exit 2
	echo 'nft live' >> "$TEST_LOG"
fi
case "$TEST_NFT" in
	active) printf 'table inet fw4 {\n\tflowtable ft {\n\t}\n}\n' ;;
	empty) exit 0 ;;
	failed) exit 1 ;;
	partial) printf 'table inet fw4 {\n'; exit 1 ;;
	*) printf 'table inet fw4 {\n}\n' ;;
esac
STUB
chmod +x "$stub/uci" "$stub/logger" "$stub/modprobe" "$stub/nft"
for tool in sh cat grep flock; do
	ln -s "$(command -v "$tool")" "$stub/$tool"
done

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
	nft_result=none
	candidate=
}

run_init() {
	action=$1
	PATH="$stub" TEST_LOG="$log" TEST_CONTROL="$control" \
	TEST_HNAT_ENABLED="$hnat" TEST_FLOW="$flow" TEST_FLOW_HW="$flow_hw" \
	TEST_NFT="$nft_result" FW4_RULESET="$candidate" AC2100_HNAT_CONTROL="$control" AC2100_FW4_LOCK="$tmp/fw4.lock" \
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
grep -q 'flow offloading is configured' "$log" || fail "UCI conflict was not logged"
if grep -q '^modprobe ' "$log"; then fail "conflicting start loaded module"; fi

reset_case
hnat=1 nft_result=active
printf '1\n' > "$control"
run_init start || fail "runtime conflict start returned failure"
assert_control 0
grep -q 'flowtable is active' "$log" || fail "runtime conflict was not logged"

reset_case
hnat=on nft_result=empty
run_init start || fail "successful empty dump prevented start"
assert_control 1

for result in failed partial missing; do
	reset_case
	hnat=1 nft_result=$result
	[ "$result" != missing ] || mv "$stub/nft" "$tmp/nft"
	for action in start reload; do
		printf '1\n' > "$control"
		if run_init "$action"; then fail "$action accepted $result nft"; fi
		assert_control 0
		grep -q 'cannot query nft flowtables' "$log" || fail "$result nft was not logged"
		if grep -q '^modprobe ' "$log"; then fail "$result nft loaded module"; fi
	done
	[ "$result" != missing ] || mv "$tmp/nft" "$stub/nft"
done

for value in 1 on yes true; do
	for option in flow flow_hw; do
		reset_case
		hnat=1
		if [ "$option" = flow ]; then flow=$value; else flow_hw=$value; fi
		for action in start reload reconcile; do
			printf '1\n' > "$control"
			run_init "$action" || fail "$action failed for $option=$value"
			assert_control 0
		done
		if grep -q '^modprobe ' "$log"; then fail "$option=$value loaded module"; fi
	done
done

for value in 0 off no false; do
	reset_case
	hnat=1 flow=$value flow_hw=$value
	run_init reload || fail "false value $value prevented reload"
	assert_control 1
	run_init reconcile || fail "reconcile failed with $value"
	assert_control 1
done

(
	reset_case
	hnat=1
	flock -x 7
	for action in start reload; do
		if run_init "$action"; then fail "$action raced fw4"; fi
		[ ! -e "$control" ] || fail "$action enabled HNAT while fw4 held lock"
	done
	flow_hw=true
	printf '1\n' > "$control"
	run_init reconcile || fail "fw4 hook could not reconcile while holding its lock"
	assert_control 0
) 7>"$tmp/fw4.lock"

reset_case
hnat=1
run_init reconcile || fail "non-conflicting reconcile failed"
[ ! -e "$control" ] || fail "reconcile created control"
if grep -q '^modprobe ' "$log"; then fail "reconcile loaded module"; fi

printf 'include "/etc/nftables.d/*.nft"\n' > "$tmp/rules"
for mode in candidate live; do
	for result in none active failed partial empty; do
		reset_case
		hnat=1 nft_result=$result
		if [ "$mode" = candidate ]; then candidate=$tmp/rules; fi
		printf '1\n' > "$control"
		run_init reconcile || fail "cannot reconcile $mode $result"
		grep -q "^nft $mode$" "$log" || fail "did not query $mode ruleset"
		case "$mode/$result" in
			*/none|live/empty) assert_control 1 ;;
			*) assert_control 0 ;;
		esac
		if grep -q '^modprobe ' "$log"; then fail "reconcile restarted HNAT"; fi
	done
done

reset_case
candidate=$tmp/missing
printf '1\n' > "$control"
run_init reconcile || fail "missing ruleset did not stop HNAT"
assert_control 0

reset_case
candidate=$tmp/rules nft_result=active
mkdir "$control"
if run_init reconcile 2>/dev/null; then fail "reconcile ignored stop failure"; fi
rmdir "$control"

reset_case
hnat=1 flow=1
printf '1\n' > "$control"
run_init reconcile || fail "conflicting reconcile failed"
assert_control 0
grep -q 'before a firewall ruleset' "$log" || fail "reconcile did not log conflict"

reset_case
hnat=0 flow_hw=yes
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
	TEST_FLOW_HW="$flow_hw" TEST_NFT="$nft_result" AC2100_FW4_LOCK="$tmp/fw4.lock" \
	AC2100_HNAT_CONTROL="$control" AC2100_HNAT_LOCK="$tmp/lock" \
	AC2100_HNAT_STATUS="$tmp/status" \
		sh "$root/etc/rc.common" "$init" reconcile || fail "rc.common reconcile failed"
	assert_control 0
	grep -q 'before a firewall ruleset' "$log" || fail "reconcile dispatch did not run"
fi

echo 'hnat init tests passed'
