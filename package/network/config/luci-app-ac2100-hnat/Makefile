# SPDX-License-Identifier: GPL-2.0-only
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-ac2100-hnat
PKG_VERSION:=1.0
PKG_RELEASE:=2
PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

# Do not select a different kernel/PPE owner just by enabling the LuCI app.
define Package/luci-app-ac2100-hnat
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for AC2100 network acceleration
  PKGARCH:=all
  DEFAULT:=y if PACKAGE_ac2100-wifi=y && PACKAGE_kmod-ac2100-hnat=y, m if ALL
  DEPENDS:=kmod-ac2100-hnat +luci-base +firewall4 +rpcd +ucode +ucode-mod-uci +ucode-mod-fs
endef

define Build/Compile
endef

define Package/luci-app-ac2100-hnat/install
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view $(1)/usr/libexec/rpcd
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/ac2100-hnat.js $(1)/www/luci-static/resources/view/
	$(INSTALL_BIN) ./root/usr/libexec/rpcd/luci.ac2100-hnat $(1)/usr/libexec/rpcd/
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/*.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/*.json $(1)/usr/share/rpcd/acl.d/
endef

define Package/luci-app-ac2100-hnat/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	rm -f /tmp/luci-indexcache.*
	/etc/init.d/rpcd reload
}
endef

$(eval $(call BuildPackage,luci-app-ac2100-hnat))
