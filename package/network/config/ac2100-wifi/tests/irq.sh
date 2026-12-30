#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

helper=${1:?usage: irq.sh MT7615_IRQ_HELPER}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
sys=$tmp/sys
proc=$tmp/proc
state=$tmp/run/rai0-irq
mkdir -p "$sys" "$proc/7"

fail() {
	echo "irq test: $*" >&2
	exit 1
}

reset() {
	printf '7\n' > "$sys/irq"
	printf '0-3\n' > "$proc/7/smp_affinity_list"
	printf '0\n' > "$proc/7/effective_affinity_list"
	rm -rf "$tmp/run"
}

run_irq() {
	AC2100_IRQ_SYSDEV="$sys" AC2100_IRQ_PROC="$proc" AC2100_IRQ_STATE="$state" \
		sh "$helper" "$1"
}

reset
run_irq enable || fail "enable failed"
[ "$(cat "$proc/7/smp_affinity_list")" = 3 ] || fail "affinity was not changed"
[ "$(cat "$state")" = "7 0-3" ] || fail "original allowed list was not saved"

# 模拟内核把写入的亲和性反映到 effective_affinity_list。
printf '3\n' > "$proc/7/effective_affinity_list"
run_irq enable || fail "second enable failed"
[ "$(cat "$state")" = "7 0-3" ] || fail "second enable lost original list"
printf '1\n' > "$proc/7/effective_affinity_list"
run_irq disable || fail "disable with user override failed"
[ "$(cat "$proc/7/smp_affinity_list")" = 3 ] ||
	fail "disable overwrote a later user setting"
[ ! -e "$state" ] || fail "state was not removed after user override"

reset
for cycle in 1 2; do
	printf '0\n' > "$proc/7/effective_affinity_list"
	run_irq enable || fail "enable failed in cycle $cycle"
	[ "$(cat "$proc/7/smp_affinity_list")" = 3 ] || fail "cycle $cycle did not pin IRQ"
	printf '3\n' > "$proc/7/effective_affinity_list"
	run_irq disable || fail "restore failed in cycle $cycle"
	[ "$(cat "$proc/7/smp_affinity_list")" = 0-3 ] || fail "allowed list was not restored"
	[ ! -e "$state" ] || fail "state was not removed after restore"
	run_irq disable || fail "second disable was not a no-op"
done

reset
run_irq enable
printf '3\n' > "$proc/7/effective_affinity_list"
printf '1-3\n' > "$proc/7/smp_affinity_list"
run_irq disable
[ "$(cat "$proc/7/smp_affinity_list")" = 1-3 ] || fail "manual allowed list was overwritten"
[ ! -e "$state" ] || fail "state survived manual override"

for event in changed removed; do
	reset
	run_irq enable
	printf '3\n' > "$proc/7/effective_affinity_list"
	if [ "$event" = changed ]; then printf '8\n' > "$sys/irq"; else rm "$sys/irq"; fi
	run_irq disable
	[ "$(cat "$proc/7/smp_affinity_list")" = 3 ] || fail "wrote stale IRQ after $event"
	[ ! -e "$state" ] || fail "state survived $event"
done

reset
run_irq enable
printf '7 0\n' > "$state"
printf '3\n' > "$proc/7/effective_affinity_list"
run_irq disable
[ "$(cat "$proc/7/smp_affinity_list")" = 0-3 ] || fail "legacy state pinned IRQ to CPU0"

reset
printf '4-7\n' > "$proc/7/smp_affinity_list"
printf '4\n' > "$proc/7/effective_affinity_list"
run_irq enable || fail "unexpected allowed mask should be ignored"
[ ! -e "$state" ] || fail "state created for an unexpected allowed mask"
[ "$(cat "$proc/7/smp_affinity_list")" = 4-7 ] || fail "unexpected allowed mask was changed"

reset
printf '1\n' > "$proc/7/effective_affinity_list"
run_irq enable || fail "non-default affinity should be ignored"
[ ! -e "$state" ] || fail "state created for a non-default affinity"
[ "$(cat "$proc/7/smp_affinity_list")" = 0-3 ] || fail "non-default affinity was changed"

reset
rm -f "$sys/irq"
if run_irq enable 2>/dev/null; then fail "enable succeeded without a radio IRQ"; fi

if run_irq invalid 2>/dev/null; then fail "invalid action succeeded"; fi

echo 'irq tests passed'
