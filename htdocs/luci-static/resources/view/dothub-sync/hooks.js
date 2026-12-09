'use strict';
'require view';
'require form';
'require uci';

return view.extend({
	load: function() {
		return uci.load('dothub-sync');
	},

	render: function() {
		var m = new form.Map('dothub-sync', _('Dotfiles Sync Hooks'),
			_('Match relative target paths synced from DotHub dotfiles (e.g. "etc/homepage/*" or "etc/dnsmasq.d/*.conf") to validate staged files before writing and reload services once after updates.'));

		var s = m.section(form.GridSection, 'hook', _('Configured Hooks'));
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;
		s.nodescriptions = true;

		s.modaltitle = function(section_id) {
			var name = uci.get('dothub-sync', section_id, 'name');
			return name ? _('Edit Hook: %s').format(name) : _('Add Hook');
		};

		var o;

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.default = '1';
		o.rmempty = false;
		o.editable = true;

		o = s.option(form.Value, 'name', _('Name'),
			_('Short label for this hook (e.g. homepage, dnsmasq, firewall).'));
		o.rmempty = false;
		o.placeholder = 'homepage';

		o = s.option(form.Value, 'pattern', _('Path Glob Pattern'),
			_('Shell glob matched against relative target path without leading slash (e.g. "etc/homepage/*", "etc/config/homepage").'));
		o.rmempty = false;
		o.placeholder = 'etc/homepage/*';

		o = s.option(form.Value, 'validate_cmd', _('Pre-Install Validate Command'),
			_('Optional command run on each matched staged file before overwriting (%s is replaced with the staged file path).'));
		o.optional = true;
		o.placeholder = 'dnsmasq --test -C %s';

		o = s.option(form.Value, 'reload_cmd', _('Reload Command'),
			_('Command executed once at the end of dotfiles sync if any matched file was updated.'));
		o.optional = true;
		o.placeholder = '/etc/init.d/homepage reload';

		return m.render();
	}
});
