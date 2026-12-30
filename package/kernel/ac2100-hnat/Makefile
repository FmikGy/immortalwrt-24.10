# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=ac2100-hnat
PKG_VERSION:=5.10.109
PKG_RELEASE:=5
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_PARALLEL:=1
PKG_FILE_DEPENDS:=$(INCLUDE_DIR)/ac2100-hnat-wifi.h

AC2100_SDK_SUBDIR:=target/linux/ramips/files/drivers/net/ethernet/mediateksdk/mtk_hnat
AC2100_DEVICE_DEPENDS:=@(TARGET_ramips_mt7621_DEVICE_xiaomi_mi-router-ac2100||TARGET_ramips_mt7621_DEVICE_xiaomi_redmi-router-ac2100)
include $(INCLUDE_DIR)/ac2100-sdk.mk
include $(INCLUDE_DIR)/package.mk

define KernelPackage/ac2100-hnat
  SUBMENU:=Network Devices
  TITLE:=MediaTek SDK hardware NAT for Xiaomi AC2100
  DEPENDS:=$(AC2100_DEVICE_DEPENDS) +kmod-nf-conntrack +nftables-json +flock
  KCONFIG:=CONFIG_AC2100_HNAT_API=y CONFIG_NETFILTER_EGRESS=y
  FILES:=$(PKG_BUILD_DIR)/mtkhnat.ko
endef

# KCONFIG applies to both m and y. Reserve the PPE only for installed HNAT.
define KernelPackage/ac2100-hnat/config
  config KERNEL_AC2100_SDK_HNAT
    bool
    default y if PACKAGE_kmod-ac2100-hnat=y
endef

define Build/Compile
	+$(KERNEL_MAKE) $(PKG_JOBS) M="$(PKG_BUILD_DIR)" \
		AC2100_INCDIR="$(TOPDIR)/include" modules
endef

define KernelPackage/ac2100-hnat/install
	$(INSTALL_DIR) $(1)/etc/init.d $(1)/etc/config $(1)/etc/firewall4.d/pre $(1)/etc/firewall4.d/post
	$(INSTALL_BIN) ./files/ac2100-hnat.init $(1)/etc/init.d/ac2100-hnat
	$(INSTALL_BIN) ./files/etc/firewall4.d/pre/10-ac2100-hnat $(1)/etc/firewall4.d/pre/10-ac2100-hnat
	$(LN) ../pre/10-ac2100-hnat $(1)/etc/firewall4.d/post/99-ac2100-hnat
	$(INSTALL_CONF) ./files/ac2100_hnat.config $(1)/etc/config/ac2100_hnat
endef

$(eval $(call KernelPackage,ac2100-hnat))
