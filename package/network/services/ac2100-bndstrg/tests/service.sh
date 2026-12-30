#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-only
# Use the target binary's actual parser and the image's config_get helpers.
set -eo pipefail
root=${1:?usage: service.sh ROOTFS}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
IPKG_INSTROOT=$root
. "$root/lib/functions.sh"
sed -e "s|/var/run/ac2100/|$tmp/|g" \
	-e 's|/usr/sbin/ac2100-bndstrg --check|check_args --check|' \
	"$root/etc/init.d/ac2100-bndstrg" > "$tmp/service"
. "$tmp/service"
touch "$tmp/ra0" "$tmp/rai0"

config_load() { :; }
logger() { echo "$*" > "$tmp/error"; }
procd_open_instance() { echo open > "$tmp/instance"; }
procd_set_param() { echo "$*" >> "$tmp/instance"; }
procd_close_instance() { echo close >> "$tmp/instance"; }
check_args() { qemu-mipsel -L "$root" "$root/usr/sbin/ac2100-bndstrg" "$@"; }

run() {
	local CONFIG_ac2100_2g_bandsteering=true CONFIG_ac2100_5g_bandsteering=yes
	local CONFIG_ac2100_2g_steer_rssi=$1 CONFIG_ac2100_5g_steer_rssi=$2
	local CONFIG_ac2100_2g_steer_dwell=$3 CONFIG_ac2100_2g_steer_cooldown=$4
	rm -f "$tmp/instance" "$tmp/error"
	start_service
	if [ -n "$5" ]; then
		test ! -e "$tmp/instance"
		grep -Fq "$5" "$tmp/error"
	else
		test ! -e "$tmp/error"
		grep -Fxq "command /usr/sbin/ac2100-bndstrg $1 $2 $3 $4" "$tmp/instance"
	fi
}

run -58 -74 8 90 ''
run -20 -25 2 20 ''
run -100 -105 300 3600 ''
run -19 -74 8 90 ac2100_2g.steer_rssi
run -58 -106 8 90 ac2100_5g.steer_rssi
run -74 -74 8 90 'must be greater'
run -58 -74 1 90 steer_dwell
run -58 -74 301 90 steer_dwell
run -58 -74 8 19 steer_cooldown
run -58 -74 8 3601 steer_cooldown
run -58 -74 8s 90 steer_dwell
run -58 -74 8 90 ''
echo 'MIPS steering service validation passed'
