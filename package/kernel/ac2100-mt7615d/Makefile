# SPDX-License-Identifier: GPL-2.0-only

include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=ac2100-mt7615d
PKG_VERSION:=5.1.0.0
PKG_RELEASE:=3
PKG_BUILD_PARALLEL:=1
PKG_EXTMOD_SUBDIRS:=mt_wifi_ap
PKG_CONFIG_DEPENDS:=CONFIG_PACKAGE_kmod-ac2100-hnat
PKG_BUILD_DEPENDS:=PACKAGE_kmod-ac2100-hnat:ac2100-hnat
PKG_FILE_DEPENDS:=$(INCLUDE_DIR)/ac2100-wext.h $(INCLUDE_DIR)/ac2100-wifi-hnat.h
AC2100_WIFI_HNAT:=$(if $(filter y m,$(CONFIG_PACKAGE_kmod-ac2100-hnat)),y)
AC2100_DEVICE_DEPENDS:=@(TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-ac2100||TARGET_ramips_mt7621_DEVICE_xiaomi_redmi-router-ac2100)
PKG_FILE_DEPENDS+=$(if $(AC2100_WIFI_HNAT),$(INCLUDE_DIR)/ac2100-hnat-wifi.h)

AC2100_SDK_SUBDIR:=package/emortal/mt-drivers/mt7615d/src
include $(INCLUDE_DIR)/ac2100-sdk.mk
include $(INCLUDE_DIR)/package.mk

define KernelPackage/ac2100-mt7615d
  SUBMENU:=Wireless Drivers
  TITLE:=MediaTek MT7615D for Xiaomi Router AC2100
  DEPENDS:=$(AC2100_DEVICE_DEPENDS) \
	$(if $(AC2100_WIFI_HNAT),+kmod-ac2100-hnat)
  KCONFIG:=CONFIG_AC2100_WEXT=y
  CONFLICTS:=kmod-mt7615e kmod-mt7615-firmware
  FILES:=$(PKG_BUILD_DIR)/mt_wifi_ap/mt_wifi.ko
endef

define Build/Compile
	+$(KERNEL_MAKE) $(PKG_JOBS) \
		M="$(PKG_BUILD_DIR)/mt_wifi_ap" \
		AC2100_INCDIR="$(TOPDIR)/include" \
		AC2100_WIFI_HNAT="$(AC2100_WIFI_HNAT)" \
		modules
endef

$(eval $(call KernelPackage,ac2100-mt7615d))
