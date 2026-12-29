#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
set -eu

script=${1:?usage: defaults-perm.sh UCI_DEFAULTS_SCRIPT}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0 1 2 15
mkdir -p "$tmp/bin" "$tmp/etc/config" "$tmp/other/etc/config"
log=$tmp/ucode.log

cat > "$tmp/bin/ucode" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >> "$TEST_UCODE_LOG"
STUB
chmod +x "$tmp/bin/ucode"

sed -e 's|^\. /lib/functions.sh$|board_name() { echo xiaomi,mi-router-ac2100; }|' \
	-e "s|/etc/config|$tmp/etc/config|g" "$script" > "$tmp/init.sh"
(
	umask 000
	PATH="$tmp/bin:$PATH" TEST_UCODE_LOG="$log" sh "$tmp/init.sh"
)
[ "$(stat -c %a "$tmp/etc/config/wireless")" = 600 ] ||
	{ echo "defaults-perm test: unexpected mode" >&2; exit 1; }
grep -q "$tmp/etc/config" "$log" || { echo "defaults-perm test: defaults.uc was not called" >&2; exit 1; }

# 非目标机型应直接退出，不创建配置。
sed -e 's|^\. /lib/functions.sh$|board_name() { echo generic; }|' \
	-e "s|/etc/config|$tmp/other/etc/config|g" "$script" > "$tmp/other-init.sh"
(
	umask 000
	PATH="$tmp/bin:$PATH" TEST_UCODE_LOG="$log" sh "$tmp/other-init.sh"
)
[ ! -e "$tmp/other/etc/config/wireless" ] ||
	{ echo "defaults-perm test: created config on another board" >&2; exit 1; }

echo 'defaults permission tests passed'
