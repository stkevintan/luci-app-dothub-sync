'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';

var callRun = rpc.declare({
	object: 'luci.dothub-sync',
	method: 'run',
	params: ['dry_run', 'force', 'only'],
	reject: true
});

var PRESET_DEFAULTS = {
	'honk-core': {
		path: '/etc/honk/config.dae',
		validate: '',
		reload: '/etc/init.d/honk reload',
		check: 'pidof honk-core >/dev/null',
		mode: '0600'
	},
	'dae': {
		path: '/etc/dae/config.dae',
		validate: 'dae validate -c %s',
		reload: '/etc/init.d/dae reload',
		check: 'pidof dae >/dev/null',
		mode: '0600'
	},
	'sing-box': {
		path: '/etc/sing-box/config.json',
		validate: 'sing-box check -c %s',
		reload: '/etc/init.d/sing-box reload',
		check: 'pidof sing-box >/dev/null',
		mode: '0600'
	},
	'mihomo': {
		path: '/etc/mihomo/config.yaml',
		validate: 'mihomo -t -f %s',
		reload: '/etc/init.d/mihomo reload',
		check: 'pidof mihomo >/dev/null',
		mode: '0600'
	},
	'dnsmasq': {
		path: '/etc/dnsmasq.d/dothub.conf',
		validate: 'dnsmasq --test -C %s',
		reload: '/etc/init.d/dnsmasq reload',
		check: 'pidof dnsmasq >/dev/null',
		mode: '0644'
	}
};

function maskUrl(raw) {
	if (!raw) return '-';
	var m = raw.match(/^(https?:\/\/[^/]+)(\/.*)?$/i);
	if (!m) return '***';
	var origin = m[1];
	var rest = m[2] || '';
	var segs = rest.split('/').filter(Boolean);
	if (segs.length <= 1) return origin + '/…';
	var tail = segs[segs.length - 1].replace(/\?.*$/, '');
	return origin + '/…/' + tail;
}

function validateAbsPath(section_id, value) {
	if (!value || !value.trim()) return true;
	var p = value.trim();
	if (p.charAt(0) !== '/' || p === '/') return _('Must be an absolute file path starting with /');
	if (p.indexOf('..') !== -1 || p.indexOf('\\') !== -1) return _('Path must not contain ".." or backslashes');
	if (/^\/(bin|sbin|lib|usr\/bin|usr\/sbin|proc|sys|dev)\//.test(p)) {
		return _('Refusing to write into protected system directory');
	}
	return true;
}

return view.extend({
	load: function() {
		return uci.load('dothub-sync');
	},

	render: function() {
		var self = this;
		var m = new form.Map('dothub-sync', _('URL / Subscription Targets'),
			_('Pull full configuration files directly from any HTTPS URL (such as DotHub subscription endpoints or remote config files). Each update is SHA256-deduplicated, optionally validated before replacing, backed up, reloaded, and automatically rolled back if the service fails to stay up.'));

		var s = m.section(form.GridSection, 'url_target', _('Configured URL Targets'));
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.nodescriptions = true;

		s.modaltitle = function(section_id) {
			var name = uci.get('dothub-sync', section_id, 'name');
			return name ? _('Edit URL Target: %s').format(name) : _('Add URL Target');
		};

		var o;

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.default = '1';
		o.rmempty = false;
		o.editable = true;

		o = s.option(form.Value, 'name', _('Name'),
			_('Short unique identifier (letters, digits, "-", "_", ".").'));
		o.rmempty = false;
		o.placeholder = 'singbox-config';
		o.validate = function(section_id, value) {
			if (!value || !value.trim()) return _('Name cannot be empty');
			if (!/^[A-Za-z0-9._-]+$/.test(value.trim())) {
				return _('Use only letters, digits, ".", "-", and "_"');
			}
			return true;
		};

		o = s.option(form.ListValue, 'preset', _('Core Preset'),
			_('Pre-fills default Target Path, Validate, Reload, Health Check, and File Mode when left blank below. Any field you fill in overrides the preset.'));
		o.value('custom', _('Custom'));
		o.value('honk-core', 'honk-core (/etc/honk/config.dae)');
		o.value('dae', 'dae (/etc/dae/config.dae)');
		o.value('sing-box', 'sing-box (/etc/sing-box/config.json)');
		o.value('mihomo', 'mihomo (/etc/mihomo/config.yaml)');
		o.value('dnsmasq', 'dnsmasq (/etc/dnsmasq.d/dothub.conf)');
		o.default = 'custom';

		o = s.option(form.Value, 'url', _('Source URL'),
			_('Full HTTP(S) URL to fetch (e.g. https://dothub.example.com/<token>/singbox). Stored with 0600 permissions in UCI and masked in logs.'));
		o.password = true;
		o.rmempty = false;
		o.placeholder = 'https://dothub.example.com/<token>/singbox';
		o.textvalue = function(section_id) {
			return maskUrl(uci.get('dothub-sync', section_id, 'url'));
		};
		o.validate = function(section_id, value) {
			if (!value || !value.trim()) return _('URL cannot be empty');
			if (!/^https?:\/\/[^/\s]+/i.test(value.trim())) {
				return _('URL must start with https:// or http://');
			}
			return true;
		};

		o = s.option(form.Value, 'target_path', _('Target File Path'),
			_('Absolute destination path on the router. Leave empty to use the selected Core Preset default.'));
		o.optional = true;
		o.placeholder = '/etc/sing-box/config.json';
		o.textvalue = function(section_id) {
			var p = uci.get('dothub-sync', section_id, 'target_path');
			if (p) return p;
			var preset = uci.get('dothub-sync', section_id, 'preset');
			return (PRESET_DEFAULTS[preset] && PRESET_DEFAULTS[preset].path) || '-';
		};
		o.validate = validateAbsPath;

		o = s.option(form.Value, 'user_agent', _('User-Agent'),
			_('Optional HTTP User-Agent header (useful for endpoints that auto-detect client format by User-Agent).'));
		o.optional = true;
		o.modalonly = true;
		o.placeholder = 'sing-box';

		o = s.option(form.ListValue, 'mode', _('File Permissions'),
			_('Use 0600 for proxy configs containing credentials.'));
		o.value('', _('Preset Default'));
		o.value('0600', '0600 (root read/write only)');
		o.value('0644', '0644 (world readable)');
		o.default = '';
		o.modalonly = true;

		o = s.option(form.Value, 'validate_cmd', _('Pre-Install Validate Command'),
			_('Command executed against the staged file before overwriting (%s is replaced with the staged file path). Leave empty for preset default, or set "none" to disable.'));
		o.optional = true;
		o.modalonly = true;
		o.placeholder = 'sing-box check -c %s';

		o = s.option(form.Value, 'reload_cmd', _('Reload Command'),
			_('Command run after installing an updated file. Leave empty for preset default.'));
		o.optional = true;
		o.modalonly = true;
		o.placeholder = '/etc/init.d/sing-box reload';

		o = s.option(form.Value, 'check_cmd', _('Post-Reload Health Check'),
			_('Optional command run after Reload Command to verify the service stayed alive (e.g. pidof sing-box >/dev/null).'));
		o.optional = true;
		o.modalonly = true;
		o.placeholder = 'pidof sing-box >/dev/null';

		o = s.option(form.Value, 'check_delay', _('Health Check Delay (s)'),
			_('Seconds to wait after reload before running the health check (0-60, default 3).'));
		o.datatype = 'range(0,60)';
		o.default = '3';
		o.modalonly = true;

		o = s.option(form.Flag, 'rollback_on_fail', _('Auto-Rollback'),
			_('If reload or post-reload health check fails, automatically restore the previous backup and reload again.'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.Button, '_sync_btn', _('Action'));
		o.inputtitle = _('Sync');
		o.inputstyle = 'action';
		o.editable = true;
		o.modalonly = false;
		o.onclick = function(ev, section_id) {
			var name = uci.get('dothub-sync', section_id, 'name') || section_id;
			return callRun(false, false, name).then(function(res) {
				if (res && res.ok) {
					ui.addNotification(null, E('p', _('Target "%s" synced successfully.').format(name)), 'info');
				} else {
					ui.addNotification(null, E('p', _('Target "%s" sync failed. See Overview → Last Sync Log for details.').format(name)), 'warning');
				}
			}).catch(function(err) {
				ui.addNotification(null, E('p', _('Sync failed: %s').format(err.message || err)), 'danger');
			});
		};

		return m.render();
	}
});
