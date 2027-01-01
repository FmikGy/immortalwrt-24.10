#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
# Run from the OpenWrt root after make defconfig. Leave .config untouched.
set -eu

if [ ! -x scripts/config/conf ] || [ ! -s tmp/.packageinfo ]; then
	echo "Run make defconfig first" >&2
	exit 1
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
stock=configs/ac2100-stock.config
vendor=configs/ac2100-vendor.config

expect() {
	grep -Fxq "$2" "$1" || {
		echo "$variant missing $2" >&2
		exit 1
	}
}

check() {
	variant=$1
	pkg=$2
	KCONFIG_CONFIG="$tmp/openwrt" scripts/config/conf --defconfig="$3" Config.in >/dev/null
	# Mirror the kernel option merge in include/kernel-defaults.mk.
	scripts/kconfig.pl + target/linux/generic/config-6.6 target/linux/ramips/mt7621/config-6.6 > "$tmp/target"
	awk '/^(#[[:space:]]+)?CONFIG_KERNEL_/ {sub("CONFIG_KERNEL_", "CONFIG_"); print}' \
		"$tmp/openwrt" >> "$tmp/target"
	scripts/package-metadata.pl kconfig tmp/.packageinfo "$tmp/openwrt" 6.6 > "$tmp/override"
	scripts/kconfig.pl 'm+' '+' "$tmp/target" /dev/null "$tmp/override" > "$tmp/kernel"
	if [ "$pkg" = n ]; then
		expect "$tmp/openwrt" '# CONFIG_PACKAGE_kmod-ac2100-hnat is not set'
		expect "$tmp/kernel" '# CONFIG_AC2100_HNAT_API is not set'
	else
		expect "$tmp/openwrt" "CONFIG_PACKAGE_kmod-ac2100-hnat=$pkg"
		expect "$tmp/kernel" 'CONFIG_AC2100_HNAT_API=y'
	fi
	if [ "$pkg" = y ]; then
		expect "$tmp/kernel" 'CONFIG_AC2100_SDK_HNAT=y'
		expect "$tmp/openwrt" 'CONFIG_PACKAGE_nftables-json=y'
		expect "$tmp/openwrt" 'CONFIG_PACKAGE_flock=y'
	else
		expect "$tmp/kernel" '# CONFIG_AC2100_SDK_HNAT is not set'
	fi
	if grep -Eq '^CONFIG_PACKAGE_(luci-app-wrtbwmon|wrtbwmon)=[ym]$' "$tmp/openwrt"; then
		echo "$variant selects a separate traffic monitor package" >&2
		exit 1
	fi
	case "$variant" in
		vendor|redmi-vendor|vendor-auto|redmi-auto|vendor-legacy)
			expect "$tmp/openwrt" 'CONFIG_KERNEL_DEBUG_FS=y'
			expect "$tmp/openwrt" 'CONFIG_PACKAGE_luci-app-ac2100-hnat=y'
			;;
		vendor-opt-out)
			expect "$tmp/openwrt" '# CONFIG_PACKAGE_luci-app-ac2100-hnat is not set'
			;;
		*)
			if grep -Fxq 'CONFIG_PACKAGE_luci-app-ac2100-hnat=y' "$tmp/openwrt"; then
				echo "$variant unexpectedly installs an AC2100 application" >&2
				exit 1
			fi
			;;
	esac
	echo "PASS $variant (kmod-ac2100-hnat=$pkg)"
}

check stock n "$stock"
{ cat "$stock"; echo 'CONFIG_PACKAGE_kmod-ac2100-hnat=m'; } > "$tmp/modular"
check stock-modular m "$tmp/modular"
{ cat "$stock"; echo 'CONFIG_ALL_KMODS=y'; } > "$tmp/all"
check stock-all-kmods m "$tmp/all"
{ cat "$stock"; echo 'CONFIG_PACKAGE_kmod-ac2100-hnat=y'; } > "$tmp/standalone"
check stock-hnat y "$tmp/standalone"
expect "$tmp/openwrt" '# CONFIG_PACKAGE_ac2100-wifi is not set'
sed 's/^CONFIG_PACKAGE_kmod-ac2100-hnat=y$/CONFIG_PACKAGE_kmod-ac2100-hnat=m/' "$vendor" > "$tmp/wifi"
check vendor-modular m "$tmp/wifi"
expect "$tmp/openwrt" 'CONFIG_PACKAGE_kmod-ac2100-mt7603e=y'
expect "$tmp/openwrt" 'CONFIG_PACKAGE_kmod-ac2100-mt7615d=y'
check vendor y "$vendor"
sed 's/DEVICE_xiaomi_mi-router-ac2100/DEVICE_xiaomi_redmi-router-ac2100/' "$vendor" > "$tmp/redmi"
check redmi-vendor y "$tmp/redmi"
expect "$tmp/openwrt" 'CONFIG_TARGET_ramips_mt7621_DEVICE_xiaomi_redmi-router-ac2100=y'

# Existing vendor configurations predate the UI. Check its own Kconfig default
# independently of the preset, including an explicit opt-out in menuconfig.
sed '/CONFIG_PACKAGE_luci-app-ac2100-hnat/d' "$vendor" > "$tmp/auto"
check vendor-auto y "$tmp/auto"
sed '/CONFIG_PACKAGE_luci-app-ac2100-hnat/d' "$tmp/redmi" > "$tmp/redmi-auto"
check redmi-auto y "$tmp/redmi-auto"
{
	cat "$tmp/auto"
	echo '# CONFIG_PACKAGE_luci-app-ac2100-hnat is not set'
} > "$tmp/opt-out"
check vendor-opt-out y "$tmp/opt-out"

# Old seeds can still refer to the two packages now shipped inside the app.
{ cat "$vendor"; echo 'CONFIG_PACKAGE_luci-app-wrtbwmon=y'; echo 'CONFIG_PACKAGE_wrtbwmon=y'; } > "$tmp/legacy"
check vendor-legacy y "$tmp/legacy"
