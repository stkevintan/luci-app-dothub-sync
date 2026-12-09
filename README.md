# luci-app-dothub-sync

Lightweight, zero-daemon OpenWrt / ImmortalWrt LuCI pull client for **[DotHub](https://github.com/stkevintan/dothub)** dotfiles manifests and direct URL / subscription configuration targets.

## Features

- **Dotfiles Manifest Sync**: Pulls router configuration files (e.g. `/etc/homepage/config.yaml`, `/etc/dnsmasq.d/*.conf`, `/etc/nftables.d/*`) from DotHub's `/dotfiles/<token>/manifest?format=tsv` endpoint.
  - **Flash-wear protection**: Uses `If-None-Match` ETag (`304 Not Modified`) and per-file SHA256 comparison in RAM (`/tmp/dothub-sync`) — zero flash writes when unchanged.
  - **Router safety guardrails**: Skips desktop `common/` dotfiles by default, enforces `allowed_prefix` (default `etc/`), and rejects path traversal (`..`).
  - **Path-matched hooks**: Run pre-install validation commands and deduplicated service reload commands (e.g. `/etc/init.d/homepage reload`) only when matching files change.
- **Direct URL / Subscription Targets**: Safely pull complete configuration files from any HTTPS URL (DotHub subscriptions, remote configs, etc.) for bare cores that only read local files:
  - Built-in presets for **`honk-core`**, **`dae`**, **`sing-box`**, **`mihomo`**, **`dnsmasq`**, plus **`custom`**.
  - SHA256 deduplication, pre-install validation (`sing-box check -c %s`, `mihomo -t -f %s`, `dae validate -c %s`, etc.), `0600` credential permissions, atomic replacement, reload, and **post-reload health check with automatic rollback** on failure.
- **One-Click LuCI Management** (`Services → DotHub Sync`):
  - Manual **Sync Now**, **Dry Run**, **Force Sync**, per-target **Sync**, live **Last Sync Log**, and one-click **Backup Rollback**.
  - Pure `noarch` / `all` package (`+luci-base +rpcd-mod-ucode`), works with `curl`, `uclient-fetch`, or `wget`, zero background daemons (uses native `cron`).

## Install

Using the signed third-party feed (`openwrt.divcat.net`):

```sh
wget -qO- https://openwrt.divcat.net/install.sh | sh

# OpenWrt 25.12+ (apk)
apk add luci-app-dothub-sync luci-i18n-dothub-sync-zh-cn

# OpenWrt 24.10 (opkg)
opkg install luci-app-dothub-sync luci-i18n-dothub-sync-zh-cn
```

## CLI Usage

```sh
dothub-sync sync                     # Run full sync (dotfiles + URL targets)
dothub-sync sync --dry-run           # Preview changes & run validators without writing
dothub-sync sync --force             # Ignore ETag/SHA256 cache and force sync
dothub-sync sync --only dotfiles     # Sync Dotfiles manifest only
dothub-sync sync --only <target>     # Sync a single named URL target
dothub-sync rollback /etc/honk/config.dae
dothub-sync status
```

## License

Apache-2.0
