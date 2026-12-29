# SPDX-License-Identifier: GPL-2.0-only

AC2100_SDK_REV:=edd25462a13ab1fde900869b4d1464601d857dc3
PKG_SOURCE:=immortalwrt-$(AC2100_SDK_REV).tar.gz
PKG_SOURCE_URL:=https://codeload.github.com/padavanonly/immortalwrt/tar.gz/$(AC2100_SDK_REV)?
PKG_HASH:=8cb7d57e42a1b38fd55b5f7dc6f40ddb7a95c3b5114a0f260dd84283566cc4f3
PKG_FILE_DEPENDS+=$(INCLUDE_DIR)/ac2100-sdk.mk

ifndef AC2100_SDK_SUBDIR
  $(error AC2100_SDK_SUBDIR is required)
endif

PKG_UNPACK=$(HOST_TAR) -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR) \
	--strip-components=$(words $(subst /, ,immortalwrt-$(AC2100_SDK_REV)/$(AC2100_SDK_SUBDIR))) \
	immortalwrt-$(AC2100_SDK_REV)/$(AC2100_SDK_SUBDIR)/
