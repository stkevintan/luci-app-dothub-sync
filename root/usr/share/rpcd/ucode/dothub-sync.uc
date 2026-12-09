'use strict';

import { stat, lsdir, readfile } from 'fs';
import * as uci from 'uci';

const STATE_JSON = '/tmp/dothub-sync/last_run.json';
const LOG_FILE = '/tmp/dothub-sync/last_run.log';
const BACKUP_DIR = '/etc/dothub-sync/backups';
const SYNC_BIN = '/usr/bin/dothub-sync';
const INIT_SCRIPT = '/etc/init.d/dothub-sync';

function readJsonFile(path) {
	let raw = readfile(path);
	if (!raw) return null;
	try { return json(raw); } catch (e) { return null; }
}

function detectHttpClient() {
	for (let bin in ['/usr/bin/curl', '/bin/uclient-fetch', '/usr/bin/wget', '/bin/wget']) {
		if (stat(bin)) {
			let parts = split(bin, '/');
			return parts[length(parts) - 1];
		}
	}
	return 'unknown';
}

function listBackups() {
	let entries = lsdir(BACKUP_DIR);
	if (!entries) return [];

	let out = [];
	for (let name in entries) {
		if (substr(name, -5) != '.meta') continue;
		let stem = substr(name, 0, length(name) - 5);
		let bakPath = BACKUP_DIR + '/' + stem + '.bak';
		let bakStat = stat(bakPath);
		if (!bakStat || bakStat.type != 'file') continue;

		let metaRaw = readfile(BACKUP_DIR + '/' + name) || '';
		let targetPath = '';
		let savedAt = '';
		let mode = '';
		for (let line in split(metaRaw, '\n')) {
			if (substr(line, 0, 5) == 'path=') targetPath = trim(substr(line, 5));
			else if (substr(line, 0, 9) == 'saved_at=') savedAt = trim(substr(line, 9));
			else if (substr(line, 0, 5) == 'mode=') mode = trim(substr(line, 5));
		}
		if (!length(targetPath)) continue;

		push(out, {
			path: targetPath,
			saved_at: savedAt,
			mode: mode || '0644',
			size: bakStat.size || 0,
			mtime: bakStat.mtime || 0
		});
	}

	return sort(out, (a, b) => (b.mtime - a.mtime));
}

function isSafeName(s) {
	if (type(s) != 'string' || !length(s) || length(s) > 128) return false;
	return match(s, /^[A-Za-z0-9._-]+$/) != null;
}

function readStatusPayload() {
	let cur = uci.cursor();
	let enabled = cur.get('dothub-sync', 'main', 'enabled') == '1';
	let cron_enabled = cur.get('dothub-sync', 'main', 'cron_enabled') == '1';
	let cron_expr = cur.get('dothub-sync', 'main', 'cron_expr') || '*/30 * * * *';
	let server_url = cur.get('dothub-sync', 'main', 'server_url') || '';
	let has_token = length(cur.get('dothub-sync', 'main', 'dotfiles_token') || '') > 0;

	let logRaw = readfile(LOG_FILE) || '';
	if (length(logRaw) > 32768) {
		logRaw = substr(logRaw, length(logRaw) - 32768);
	}

	return {
		enabled: enabled,
		cron_enabled: cron_enabled,
		cron_expr: cron_expr,
		dotfiles_configured: length(server_url) > 0 && has_token,
		http_client: detectHttpClient(),
		last_run: readJsonFile(STATE_JSON),
		log: logRaw,
		backups: listBackups()
	};
}

const methods = {
	status: {
		call: function() {
			return readStatusPayload();
		}
	},

	run: {
		args: {
			dry_run: true,
			force: true,
			only: 'all'
		},
		call: function(req) {
			let argv = [ SYNC_BIN, 'sync', '--manual' ];
			if (req.args.dry_run) push(argv, '--dry-run');
			if (req.args.force) push(argv, '--force');
			if (type(req.args.only) == 'string' && length(req.args.only)) {
				let only = req.args.only;
				if (only == 'all' || only == 'dotfiles' || only == 'urls' || isSafeName(only)) {
					push(argv, '--only');
					push(argv, only);
				} else {
					return { ok: false, error: 'Invalid target filter' };
				}
			}

			let rc = system(argv);
			let status = readStatusPayload();
			return {
				ok: (rc == 0),
				exit_code: rc,
				status: status
			};
		}
	},

	rollback: {
		args: {
			path: ''
		},
		call: function(req) {
			let targetPath = req.args.path;
			if (type(targetPath) != 'string' || !length(targetPath)) {
				return { ok: false, error: 'Missing path' };
			}
			// Only allow rolling back paths that actually exist in our backup registry
			let backups = listBackups();
			let found = false;
			for (let b in backups) {
				if (b.path == targetPath) {
					found = true;
					break;
				}
			}
			if (!found) {
				return { ok: false, error: 'No backup exists for requested path' };
			}

			let rc = system([ SYNC_BIN, 'rollback', targetPath ]);
			return {
				ok: (rc == 0),
				exit_code: rc,
				status: readStatusPayload()
			};
		}
	},

	apply: {
		call: function() {
			let rc = system([ INIT_SCRIPT, 'restart' ]);
			return {
				ok: (rc == 0),
				exit_code: rc,
				status: readStatusPayload()
			};
		}
	}
};

return { 'luci.dothub-sync': methods };
