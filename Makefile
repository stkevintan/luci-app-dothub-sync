# SPDX-License-Identifier: Apache-2.0

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI DotHub Sync - Dotfiles & subscription config puller
LUCI_DESCRIPTION:=Lightweight OpenWrt pull client for DotHub dotfiles manifests and direct URL/subscription config targets (honk-core, dae, sing-box, mihomo, dnsmasq, or custom) with ETag/SHA256 flash-wear protection, pre-install validation, post-sync reload hooks, and automatic rollback.
LUCI_DEPENDS:=+luci-base +rpcd-mod-ucode
LUCI_PKGARCH:=all

PKG_VERSION:=0.1.1
PKG_RELEASE:=1
PKG_PO_VERSION:=0.1.1-r1

PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=stkevintan <stkevintan@zju.edu.cn>
LUCI_MAINTAINER:=$(PKG_MAINTAINER)

define Package/luci-app-dothub-sync/conffiles
/etc/config/dothub-sync
endef

define Package/luci-app-dothub-sync/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || [ "$${PKG_UPGRADE}" = "1" ] || {
	if [ -f /etc/crontabs/root ] && grep -Fq '# dothub-sync' /etc/crontabs/root; then
		grep -Fv '# dothub-sync' /etc/crontabs/root > /etc/crontabs/root.tmp || true
		mv -f /etc/crontabs/root.tmp /etc/crontabs/root
		/etc/init.d/cron restart 2>/dev/null || true
	fi
	rm -rf /tmp/dothub-sync
}
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
