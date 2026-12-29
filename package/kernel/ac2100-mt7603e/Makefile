# SPDX-License-Identifier: GPL-2.0-only

include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=ac2100-mt7603e
PKG_VERSION:=4.1.2.0
PKG_RELEASE:=5
PKG_BUILD_PARALLEL:=1
PKG_EXTMOD_SUBDIRS:=mt7603_wifi_ap
PKG_CONFIG_DEPENDS:=CONFIG_PACKAGE_kmod-ac2100-hnat
PKG_BUILD_DEPENDS:=PACKAGE_kmod-ac2100-hnat:ac2100-hnat
PKG_FILE_DEPENDS:=$(INCLUDE_DIR)/ac2100-wext.h $(INCLUDE_DIR)/ac2100-wifi-hnat.h
AC2100_WIFI_HNAT:=$(if $(filter y m,$(CONFIG_PACKAGE_kmod-ac2100-hnat)),y)
AC2100_DEVICE_DEPENDS:=@(TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-ac2100||TARGET_ramips_mt7621_DEVICE_xiaomi_redmi-router-ac2100)
PKG_FILE_DEPENDS+=$(if $(AC2100_WIFI_HNAT),$(INCLUDE_DIR)/ac2100-hnat-wifi.h)

AC2100_SDK_SUBDIR:=package/emortal/mt-drivers/mt7603e/src
include $(INCLUDE_DIR)/ac2100-sdk.mk
include $(INCLUDE_DIR)/package.mk

define KernelPackage/ac2100-mt7603e
  SUBMENU:=Wireless Drivers
  TITLE:=MediaTek MT7603E 2.4 GHz AP driver for Xiaomi AC2100
  DEPENDS:=$(AC2100_DEVICE_DEPENDS) @PCI_SUPPORT \
	$(if $(AC2100_WIFI_HNAT),+kmod-ac2100-hnat)
  CONFLICTS:=kmod-mt7603
  KCONFIG:=CONFIG_AC2100_WEXT=y
  FILES:=$(PKG_BUILD_DIR)/mt7603_wifi_ap/mt7603e.ko
endef

define Build/Compile
	+$(KERNEL_MAKE) $(PKG_JOBS) M="$(PKG_BUILD_DIR)/mt7603_wifi_ap" \
		AC2100_INCDIR="$(TOPDIR)/include" AC2100_WIFI_HNAT="$(AC2100_WIFI_HNAT)" modules
endef

$(eval $(call KernelPackage,ac2100-mt7603e))
