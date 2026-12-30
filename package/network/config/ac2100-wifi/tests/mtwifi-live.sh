#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

source_script=${1:?usage: mtwifi-live.sh MTWIFI_SCRIPT}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
stub=$tmp/bin
sys=$tmp/sys
runstate=$tmp/state
log=$tmp/log
mkdir -p "$stub" "$sys/module" "$sys/class/net/rai0"

cat > "$stub/ucode" <<'STUB'
#!/bin/sh
exit 0
STUB
cat > "$stub/logger" <<'STUB'
#!/bin/sh
printf 'logger %s\n' "$*" >> "$TEST_LOG"
STUB
cat > "$stub/iwpriv" <<'STUB'
#!/bin/sh
printf 'iwpriv %s\n' "$*" >> "$TEST_LOG"
[ "${TEST_IWPRIV_FAIL:-0}" = 1 ] && exit 1
exit 0
STUB
cat > "$stub/ip" <<'STUB'
#!/bin/sh
printf 'ip %s\n' "$*" >> "$TEST_LOG"
[ "${TEST_IP_FAIL:-0}" = 1 ] && exit 1
exit 0
STUB
cat > "$stub/rmmod" <<'STUB'
#!/bin/sh
printf 'rmmod %s\n' "$*" >> "$TEST_LOG"
rmdir "$TEST_SYS/module/$1" 2>/dev/null || true
STUB
cat > "$stub/modprobe" <<'STUB'
#!/bin/sh
printf 'modprobe %s\n' "$*" >> "$TEST_LOG"
[ "${TEST_MODPROBE_FAIL:-0}" = 1 ] && exit 1
mkdir -p "$TEST_SYS/module/$1"
STUB
cat > "$stub/irq" <<'STUB'
#!/bin/sh
printf 'irq %s\n' "$*" >> "$TEST_LOG"
STUB
cat > "$stub/bndstrg" <<'STUB'
#!/bin/sh
printf 'bndstrg %s\n' "$*" >> "$TEST_LOG"
STUB
chmod +x "$stub"/*

cat > "$tmp/netifd-lib.sh" <<'STUB'
init_wireless_driver() { :; }
add_driver() { :; }
json_select() { return 0; }
json_load() { return 0; }
json_get_keys() { eval "$1=1"; }
json_get_var() {
	case "$1" in
	next) eval "$1=newstate" ;;
	live) eval "$1=${TEST_LIVE:-1}" ;;
	name) eval "$1=rai0" ;;
	setting) eval "$1=Channel=44" ;;
	esac
}
STUB

sed -e 's|^\. /lib/netifd/netifd-wireless.sh$|. "$TEST_NETIFD_LIB"|' \
	-e "s|/sys/module|$sys/module|g" \
	-e "s|/sys/class/net|$sys/class/net|g" \
	-e "s|/var/run/ac2100|$runstate|g" \
	-e "s|/etc/init.d/ac2100-bndstrg|$stub/bndstrg|g" \
	-e "s|/usr/libexec/ac2100/mt7615-irq|$stub/irq|g" \
	"$source_script" > "$tmp/mtwifi.sh"

export TEST_LOG="$log" TEST_SYS="$sys" TEST_NETIFD_LIB="$tmp/netifd-lib.sh"
TEST_IWPRIV_FAIL=0 TEST_IP_FAIL=0 TEST_MODPROBE_FAIL=0
export TEST_IWPRIV_FAIL TEST_IP_FAIL TEST_MODPROBE_FAIL
export PATH="$stub:$PATH"

fail() {
	echo "mtwifi live test: $*" >&2
	exit 1
}

setup_case() {
	rm -rf "$runstate" "$sys/module/mt_wifi"
	mkdir -p "$runstate" "$sys/module/mt_wifi"
	: > "$log"
	state=$runstate
	main=rai0
	slot=2
	module=mt_wifi
	profile=$state/mt7615.2.dat
	printf 'old profile\n' > "$profile"
	printf 'new profile\n' > "$profile.new"
	printf 'rai0\n' > "$state/rai0"
	printf '1\n' > "$sys/class/net/rai0/flags"
	live=1
	opened=rai0
	data='{}'
	. "$tmp/mtwifi.sh"
}

run_success() (
	setup_case
	live=1
	mtwifi_update || fail "successful live update failed"
	[ "$live" = 1 ] || fail "successful update was not live"
	[ "$(cat "$profile")" = "new profile" ] || fail "profile was not replaced"
	[ ! -e "$profile.new" ] || fail "temporary profile was left behind"
	[ -f "$state/rai0" ] || fail "runtime state was removed on success"
	grep -q '^iwpriv rai0 set Channel=44$' "$log" || fail "iwpriv was not invoked"
	if grep -q '^rmmod ' "$log"; then fail "successful live update unloaded the driver"; fi
)

run_flags() (
	setup_case
	config_add_string() { printf '%s\n' "$@"; }
	drv_mtwifi_init_device_config > "$tmp/strings"
	for option in bandsteering irq_affinity steer_rssi steer_dwell steer_cooldown; do
		grep -Fxq "$option" "$tmp/strings" || fail "$option may be lost during netifd conversion"
	done
	for flag in 1 on yes true; do
		mtwifi_enabled "$flag" || fail "rejected $flag"
		mtwifi_irq_affinity "$flag"
		[ "$(tail -1 "$log")" = 'irq enable' ] || fail "did not enable IRQ for $flag"
	done
	for flag in 0 off no false ''; do
		if mtwifi_enabled "$flag"; then fail "accepted $flag"; fi
		mtwifi_irq_affinity "$flag"
		[ "$(tail -1 "$log")" = 'irq disable' ] || fail "did not disable IRQ for $flag"
	done
)

run_command_failure() (
	setup_case
	live=1
	TEST_IWPRIV_FAIL=1
	mtwifi_update || fail "live recovery failed"
	[ "$live" = 0 ] || fail "failure recovery did not switch to cold mode"
	[ "$(cat "$profile")" = "new profile" ] || fail "new profile was not installed during recovery"
	[ ! -e "$profile.new" ] || fail "temporary profile remained after recovery"
	[ ! -e "$state/rai0" ] || fail "runtime state remained after recovery"
	grep -q '^rmmod mt_wifi$' "$log" || fail "driver was not unloaded during recovery"
	grep -q '^modprobe mt_wifi$' "$log" || fail "driver was not reloaded during recovery"
)

run_stop_failure() (
	setup_case
	live=1
	TEST_IWPRIV_FAIL=1
	TEST_IP_FAIL=1
	if mtwifi_update; then
		fail "update reported success when radio stop failed"
	fi
	[ "$live" = 1 ] || fail "failed recovery changed live state"
	if grep -q '^modprobe mt_wifi$' "$log"; then fail "driver was reloaded after failed stop"; fi
)

run_modprobe_failure() (
	setup_case
	live=1
	TEST_IWPRIV_FAIL=1
	TEST_MODPROBE_FAIL=1
	if mtwifi_update; then
		fail "update reported success when module reload failed"
	fi
	[ "$live" = 0 ] || fail "failed reload did not switch to cold mode"
	[ ! -e "$state/rai0" ] || fail "runtime state remained after failed reload"
	[ ! -e "$profile" ] || fail "profile remained after failed reload cleanup"
)

run_flags
run_success
run_command_failure
run_stop_failure
run_modprobe_failure
echo 'mtwifi live tests passed'
