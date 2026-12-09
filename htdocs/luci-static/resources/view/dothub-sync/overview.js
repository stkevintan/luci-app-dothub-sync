'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';

var callStatus = rpc.declare({
	object: 'luci.dothub-sync',
	method: 'status',
	reject: true
});

var callRun = rpc.declare({
	object: 'luci.dothub-sync',
	method: 'run',
	params: ['dry_run', 'force', 'only'],
	reject: true
});

var callRollback = rpc.declare({
	object: 'luci.dothub-sync',
	method: 'rollback',
	params: ['path'],
	reject: true
});

var callApply = rpc.declare({
	object: 'luci.dothub-sync',
	method: 'apply',
	reject: true
});

function formatBytes(n) {
	if (!n || n < 0) return '0 B';
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
	return (n / 1048576).toFixed(2) + ' MB';
}

function validateCronExpr(section_id, value) {
	if (!value || !value.trim()) return _('Cron schedule cannot be empty');
	var s = value.trim();
	if (/[;|&`$()<>'"\\]/.test(s)) return _('Invalid characters in cron expression');
	var parts = s.split(/\s+/);
	if (parts.length !== 5) return _('Cron expression must have exactly 5 fields (e.g. */30 * * * *)');
	for (var i = 0; i < parts.length; i++) {
		if (!/^[0-9*/,-]+$/.test(parts[i])) {
			return _('Invalid cron field: %s').format(parts[i]);
		}
	}
	return true;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('dothub-sync'),
			callStatus().catch(function() { return {}; })
		]);
	},

	handleSaveApply: function(ev, mode) {
		return this.super('handleSaveApply', [ev, mode]).then(function() {
			return callApply().catch(function() {});
		});
	},

	render: function(data) {
		var self = this;
		var st = data[1] || {};
		var statusBoxEl = null;
		var logPreEl = null;
		var backupsBodyEl = null;

		function renderStatusInner(cur) {
			var last = cur.last_run || null;
			var enabled = !!cur.enabled;
			var badgeColor = enabled ? '#10b981' : '#64748b';
			var badgeText = enabled ? _('Enabled') : _('Disabled');

			var lastBadge = null;
			var summaryLine = _('No sync has run since last reboot.');
			if (last && last.timestamp) {
				var okColor = last.ok ? '#10b981' : '#ef4444';
				var okText = last.dry_run
					? (last.ok ? _('Dry Run OK') : _('Dry Run Failed'))
					: (last.ok ? _('Last Sync OK') : _('Last Sync Failed'));
				lastBadge = E('span', {
					style: 'display:inline-block;padding:2px 9px;border-radius:999px;background:' + okColor + ';color:#fff;font-size:12px;font-weight:600;margin-right:8px;'
				}, okText);

				var df = last.dotfiles || {};
				var ut = last.url_targets || {};
				summaryLine = _('%s · Dotfiles: %s (%d updated, %d unchanged, %d failed) · URL Targets: %d updated, %d unchanged, %d rolled back, %d failed').format(
					last.timestamp,
					df.status || '-',
					df.updated || 0,
					df.unchanged || 0,
					df.failed || 0,
					ut.updated || 0,
					ut.unchanged || 0,
					ut.rolled_back || 0,
					ut.failed || 0
				);
			}

			return [
				E('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;' }, [
					E('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;' }, [
						E('span', {
							style: 'display:inline-block;padding:2px 9px;border-radius:999px;background:' + badgeColor + ';color:#fff;font-size:12px;font-weight:600;margin-right:4px;'
						}, badgeText),
						lastBadge || '',
						E('span', { style: 'font-size:12px;opacity:.8;' },
							_('HTTP client: %s · Cron: %s').format(
								cur.http_client || 'unknown',
								(cur.enabled && cur.cron_enabled) ? (cur.cron_expr || '*/30 * * * *') : _('Off')
							))
					]),
					E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;' }, [
						E('button', {
							class: 'btn cbi-button-action',
							click: ui.createHandlerFn(self, function() { return runSync(false, false); })
						}, _('Sync Now')),
						E('button', {
							class: 'btn cbi-button-neutral',
							click: ui.createHandlerFn(self, function() { return runSync(true, false); })
						}, _('Dry Run')),
						E('button', {
							class: 'btn cbi-button-neutral',
							click: ui.createHandlerFn(self, function() { return runSync(false, true); })
						}, _('Force Sync')),
						E('button', {
							class: 'btn cbi-button-neutral',
							click: ui.createHandlerFn(self, function() { return refreshStatus(); })
						}, _('Refresh'))
					])
				]),
				E('div', { style: 'font-size:12px;opacity:.85;' }, summaryLine)
			];
		}

		function renderBackupsRows(backups) {
			if (!backups || !backups.length) {
				return [
					E('tr', { class: 'tr placeholder' }, [
						E('td', { class: 'td', colspan: '5', style: 'text-align:center;opacity:.7;' },
							_('No backups stored yet. Backups are created automatically before overwriting files.'))
					])
				];
			}
			return backups.map(function(b) {
				return E('tr', { class: 'tr' }, [
					E('td', { class: 'td' }, E('code', {}, b.path)),
					E('td', { class: 'td' }, b.saved_at || '-'),
					E('td', { class: 'td' }, formatBytes(b.size)),
					E('td', { class: 'td' }, E('code', {}, b.mode || '0644')),
					E('td', { class: 'td right' }, [
						E('button', {
							class: 'btn cbi-button-reset',
							click: ui.createHandlerFn(self, function() {
								if (!window.confirm(_('Restore backup for "%s" and reload its service?').format(b.path))) {
									return;
								}
								return callRollback(b.path).then(function(res) {
									if (res && res.status) updatePanels(res.status);
									if (res && res.ok) {
										ui.addNotification(null, E('p', _('Restored backup for %s.').format(b.path)), 'info');
									} else {
										ui.addNotification(null, E('p', _('Rollback failed: %s').format((res && res.error) || _('Unknown error'))), 'danger');
									}
								}).catch(function(err) {
									ui.addNotification(null, E('p', _('Rollback failed: %s').format(err.message || err)), 'danger');
								});
							})
						}, _('Rollback'))
					])
				]);
			});
		}

		function updatePanels(cur) {
			st = cur || {};
			if (statusBoxEl) {
				statusBoxEl.innerHTML = '';
				renderStatusInner(st).forEach(function(node) {
					if (node) statusBoxEl.appendChild(node);
				});
			}
			if (logPreEl) {
				logPreEl.textContent = (st.log && st.log.trim()) ? st.log : _('No sync log yet.');
			}
			if (backupsBodyEl) {
				backupsBodyEl.innerHTML = '';
				renderBackupsRows(st.backups || []).forEach(function(tr) {
					backupsBodyEl.appendChild(tr);
				});
			}
		}

		function refreshStatus() {
			return callStatus().then(function(cur) {
				updatePanels(cur);
			}).catch(function(err) {
				ui.addNotification(null, E('p', _('Failed to load status: %s').format(err.message || err)), 'danger');
			});
		}

		function runSync(dryRun, force) {
			return callRun(!!dryRun, !!force, 'all').then(function(res) {
				if (res && res.status) updatePanels(res.status);
				if (res && res.ok) {
					ui.addNotification(null, E('p', dryRun ? _('Dry run completed with no errors.') : _('Sync completed successfully.')), 'info');
				} else {
					ui.addNotification(null, E('p', _('Sync finished with errors (exit code %d). Check the log below.').format((res && res.exit_code) || 1)), 'warning');
				}
			}).catch(function(err) {
				ui.addNotification(null, E('p', _('Sync failed: %s').format(err.message || err)), 'danger');
			});
		}

		var m = new form.Map('dothub-sync', _('DotHub Sync'),
			_('Pull router dotfiles from a DotHub server and safely update direct URL/subscription configs (honk-core, dae, sing-box, mihomo, dnsmasq, or custom) with ETag/SHA256 flash-wear protection, validation, reload hooks, and automatic rollback.'));

		/* Status Banner */
		var statusSection = m.section(form.NamedSection, 'main', 'dothub');
		statusSection.anonymous = true;
		statusSection.render = function() {
			statusBoxEl = E('div', {
				class: 'cbi-section',
				style: 'padding:12px 16px;border:1px solid var(--border-color-medium,#d0d7de);border-radius:6px;margin-bottom:14px;'
			}, renderStatusInner(st));
			return statusBoxEl;
		};

		/* Main Settings */
		var s = m.section(form.NamedSection, 'main', 'dothub', _('General & Dotfiles Manifest'));
		s.anonymous = true;
		s.addremove = false;

		var o;

		o = s.option(form.Flag, 'enabled', _('Enable DotHub Sync'),
			_('Master switch for unattended scheduled syncs. Manual "Sync Now" and "Dry Run" work anytime.'));
		o.rmempty = false;

		o = s.option(form.Value, 'server_url', _('DotHub Server URL'),
			_('Base URL of your DotHub instance (e.g. https://dothub.example.com). Required only if using Dotfiles Manifest Sync.'));
		o.placeholder = 'https://dothub.example.com';
		o.optional = true;
		o.validate = function(section_id, value) {
			if (!value || !value.trim()) return true;
			if (!/^https?:\/\/[^/\s]+/i.test(value.trim())) {
				return _('URL must start with https:// or http://');
			}
			return true;
		};

		o = s.option(form.Value, 'dotfiles_token', _('Dotfiles Token'),
			_('Per-system dotfiles token from DotHub Portal. Leave empty if you only use the "URL Targets" tab.'));
		o.password = true;
		o.optional = true;

		o = s.option(form.Flag, 'skip_common', _('Skip Desktop common/ Layer'),
			_('Ignore files coming from DotHub\'s desktop common/ layer (e.g. .zshrc, .gitconfig) so desktop dotfiles are never written to the router.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Value, 'allowed_prefix', _('Allowed Target Prefixes'),
			_('Comma-separated relative path prefixes under / that dotfiles sync is permitted to write (default: etc/). Protects system directories from unintended writes.'));
		o.default = 'etc/';
		o.placeholder = 'etc/';
		o.rmempty = false;

		o = s.option(form.Flag, 'backup_enabled', _('Keep Backups Before Overwriting'),
			_('Save the previous version of modified files under /etc/dothub-sync/backups/ to enable one-click rollback and automatic recovery.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Flag, 'cron_enabled', _('Enable Scheduled Sync (Cron)'),
			_('Automatically run dothub-sync via /etc/crontabs/root. Unchanged files are skipped via ETag and SHA256 with zero flash writes.'));
		o.default = '0';
		o.rmempty = false;

		o = s.option(form.Value, 'cron_expr', _('Cron Schedule'),
			_('Standard 5-field cron expression (e.g. "*/30 * * * *" for every 30 minutes, "0 */6 * * *" for every 6 hours).'));
		o.default = '*/30 * * * *';
		o.placeholder = '*/30 * * * *';
		o.depends('cron_enabled', '1');
		o.validate = validateCronExpr;

		o = s.option(form.Value, 'timeout', _('HTTP Timeout (seconds)'),
			_('Maximum time in seconds for each HTTP request (5-300, default 30).'));
		o.datatype = 'range(5,300)';
		o.default = '30';
		o.rmempty = false;

		o = s.option(form.Flag, 'insecure_tls', _('Skip TLS Certificate Verification'),
			_('Only enable if your DotHub server uses a self-signed certificate inside your LAN.'));
		o.default = '0';
		o.rmempty = false;

		return m.render().then(function(mapEl) {
			logPreEl = E('pre', {
				style: 'max-height:280px;overflow:auto;padding:10px 12px;border:1px solid var(--border-color-medium,#d0d7de);border-radius:6px;font-size:12px;line-height:1.5;margin:0;white-space:pre-wrap;word-break:break-word;'
			}, (st.log && st.log.trim()) ? st.log : _('No sync log yet.'));

			backupsBodyEl = E('tbody', {}, renderBackupsRows(st.backups || []));

			var logSection = E('div', { class: 'cbi-section', style: 'margin-top:16px;' }, [
				E('h3', {}, _('Last Sync Log')),
				logPreEl
			]);

			var backupsSection = E('div', { class: 'cbi-section', style: 'margin-top:16px;' }, [
				E('h3', {}, _('Available Backups')),
				E('table', { class: 'table cbi-section-table' }, [
					E('thead', {}, [
						E('tr', { class: 'tr table-titles' }, [
							E('th', { class: 'th' }, _('Target File')),
							E('th', { class: 'th' }, _('Saved At (UTC)')),
							E('th', { class: 'th' }, _('Size')),
							E('th', { class: 'th' }, _('Mode')),
							E('th', { class: 'th right' }, _('Action'))
						])
					]),
					backupsBodyEl
				])
			]);

			mapEl.appendChild(logSection);
			mapEl.appendChild(backupsSection);
			return mapEl;
		});
	}
});
