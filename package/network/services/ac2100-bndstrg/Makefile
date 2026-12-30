# SPDX-License-Identifier: GPL-2.0-only

include $(TOPDIR)/rules.mk

PKG_NAME:=ac2100-bndstrg
PKG_VERSION:=3.1.3
PKG_RELEASE:=3
PKG_LICENSE:=GPL-2.0-only
PKG_FILE_DEPENDS:=./src/btm.h ./src/bndstrg.c ./src/driver.h
AC2100_DEVICE_DEPENDS:=@(TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-ac2100||TARGET_ramips_mt7621_DEVICE_xiaomi_redmi-router-ac2100)

include $(INCLUDE_DIR)/package.mk

define Package/ac2100-bndstrg
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Xiaomi AC2100 dual-band BSS transition service
  DEPENDS:=$(AC2100_DEVICE_DEPENDS) +libiw +libmnl +libjson-c
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) -std=gnu11 -Wall -Wextra \
		-o $(PKG_BUILD_DIR)/ac2100-bndstrg $(PKG_BUILD_DIR)/bndstrg.c \
		$(TARGET_LDFLAGS) -liw -lmnl -ljson-c -lm
endef

define Package/ac2100-bndstrg/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/ac2100-bndstrg $(1)/usr/sbin/
	$(INSTALL_BIN) ./files/ac2100-bndstrg.init $(1)/etc/init.d/ac2100-bndstrg
endef

$(eval $(call BuildPackage,ac2100-bndstrg))
