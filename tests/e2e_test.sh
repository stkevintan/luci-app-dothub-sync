#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
BIN="$REPO_DIR/root/usr/bin/dothub-sync"

echo "==> 1. Shell & JSON syntax checks"
sh -n "$BIN"
sh -n "$REPO_DIR/root/etc/init.d/dothub-sync"
sh -n "$REPO_DIR/root/etc/uci-defaults/40-luci-app-dothub-sync"
python3 -c "
import json, pathlib
for p in [
    '$REPO_DIR/root/usr/share/luci/menu.d/luci-app-dothub-sync.json',
    '$REPO_DIR/root/usr/share/rpcd/acl.d/luci-app-dothub-sync.json',
]:
    json.loads(pathlib.Path(p).read_text(encoding='utf-8'))
print('JSON OK')
"

TMP_WORK=$(mktemp -d)
SERVER_PID=""
cleanup() {
	[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
	rm -rf "$TMP_WORK"
}
trap cleanup EXIT INT TERM

ROOT_FS="$TMP_WORK/rootfs"
STATE_DIR="$TMP_WORK/state"
BACKUP_DIR="$TMP_WORK/backups"
mkdir -p "$ROOT_FS/etc" "$STATE_DIR" "$BACKUP_DIR"

# Start mock DotHub HTTP server
SERVER_PORT_FILE="$TMP_WORK/port"
SERVER_MODE_FILE="$TMP_WORK/server_mode"
printf 'v1' > "$SERVER_MODE_FILE"

python3 - "$SERVER_PORT_FILE" "$SERVER_MODE_FILE" <<'PY' &
import hashlib, http.server, socketserver, sys, pathlib

port_file = pathlib.Path(sys.argv[1])
mode_file = pathlib.Path(sys.argv[2])

def get_files(mode):
    if mode == 'v1':
        return {
            'openwrt/etc/homepage/config.yaml': b'title: Home V1\n',
            'openwrt/etc/homepage/extra.yaml': b'extra: 1\n',
            'common/.zshrc': b'export FOO=bar\n',
            'openwrt/usr/bin/evil': b'#!/bin/sh\necho bad\n',
        }
    return {
        'openwrt/etc/homepage/config.yaml': b'title: Home V2\n',
        'openwrt/etc/homepage/extra.yaml': b'extra: 1\n',
        'common/.zshrc': b'export FOO=bar\n',
        'openwrt/usr/bin/evil': b'#!/bin/sh\necho bad\n',
    }

def get_sub(mode):
    if mode == 'v1':
        return b'{"version":1,"status":"good"}\n'
    if mode == 'bad_syntax':
        return b'NOT_VALID_JSON\n'
    if mode == 'crash_after_reload':
        return b'{"version":2,"crash":true}\n'
    return b'{"version":3,"status":"good"}\n'

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        mode = mode_file.read_text().strip()
        if self.path == '/dotfiles/SECRET_DOT_TOKEN/manifest?format=tsv':
            files = get_files(mode)
            rows = []
            for src, data in sorted(files.items()):
                if src.startswith('openwrt/'):
                    target = src[len('openwrt/'):]
                elif src.startswith('common/'):
                    target = src[len('common/'):]
                else:
                    target = src
                h = hashlib.sha256(data).hexdigest()
                rows.append(f'{target}\t{src}\t{h}')
            body = ('\n'.join(rows) + '\n').encode()
            etag = '"' + hashlib.sha256(body).hexdigest()[:16] + '"'
            if self.headers.get('If-None-Match') == etag:
                self.send_response(304)
                self.send_header('ETag', etag)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Content-Type', 'text/tab-separated-values')
            self.send_header('ETag', etag)
            self.end_headers()
            self.wfile.write(body)
            return

        prefix = '/dotfiles/SECRET_DOT_TOKEN/raw/'
        if self.path.startswith(prefix):
            rel = self.path[len(prefix):]
            files = get_files(mode)
            if rel in files:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(files[rel])
                return

        if self.path == '/SECRET_SUB_TOKEN/singbox':
            body = get_sub(mode)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()

with socketserver.TCPServer(('127.0.0.1', 0), Handler) as httpd:
    port_file.write_text(str(httpd.server_address[1]))
    httpd.serve_forever()
PY
SERVER_PID=$!

# Wait for port
i=0
while [ ! -s "$SERVER_PORT_FILE" ]; do
	i=$((i + 1))
	[ "$i" -gt 50 ] && { echo "Mock server failed to start"; exit 1; }
	sleep 0.1
done
PORT=$(cat "$SERVER_PORT_FILE")
BASE_URL="http://127.0.0.1:$PORT"

# Helper binaries for mock validate / reload / health-check
RELOAD_LOG="$TMP_WORK/reloads.log"
: > "$RELOAD_LOG"

cat > "$TMP_WORK/mock_validate.sh" <<'SH'
#!/bin/sh
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$1"
SH
chmod +x "$TMP_WORK/mock_validate.sh"

cat > "$TMP_WORK/mock_reload.sh" <<SH
#!/bin/sh
echo "\$1" >> "$RELOAD_LOG"
SH
chmod +x "$TMP_WORK/mock_reload.sh"

cat > "$TMP_WORK/mock_check.sh" <<SH
#!/bin/sh
# Fail health check if installed config contains "crash":true
if grep -q '"crash":true' "$ROOT_FS/etc/sing-box/config.json" 2>/dev/null; then
	exit 1
fi
exit 0
SH
chmod +x "$TMP_WORK/mock_check.sh"

# Create mock /lib/functions.sh implementing OpenWrt config_load / config_get / config_foreach
MOCK_FUNCS="$TMP_WORK/functions.sh"
cat > "$MOCK_FUNCS" <<SH
config_load() { :; }

config_get() {
	_var=\$1
	_sec=\$2
	_opt=\$3
	_def=\${4:-}
	_val=""
	case "\$_sec:\$_opt" in
		main:enabled) _val="1" ;;
		main:server_url) _val="$BASE_URL" ;;
		main:dotfiles_token) _val="SECRET_DOT_TOKEN" ;;
		main:skip_common) _val="1" ;;
		main:allowed_prefix) _val="etc/" ;;
		main:backup_enabled) _val="1" ;;
		main:timeout) _val="10" ;;
		main:insecure_tls) _val="0" ;;

		hook1:enabled) _val="1" ;;
		hook1:name) _val="homepage" ;;
		hook1:pattern) _val="etc/homepage/*" ;;
		hook1:validate_cmd) _val="" ;;
		hook1:reload_cmd) _val="$TMP_WORK/mock_reload.sh homepage" ;;

		tgt1:enabled) _val="1" ;;
		tgt1:name) _val="singbox" ;;
		tgt1:preset) _val="sing-box" ;;
		tgt1:url) _val="$BASE_URL/SECRET_SUB_TOKEN/singbox" ;;
		tgt1:target_path) _val="" ;;
		tgt1:user_agent) _val="sing-box-test" ;;
		tgt1:mode) _val="" ;;
		tgt1:validate_cmd) _val="$TMP_WORK/mock_validate.sh %s" ;;
		tgt1:reload_cmd) _val="$TMP_WORK/mock_reload.sh singbox" ;;
		tgt1:check_cmd) _val="$TMP_WORK/mock_check.sh" ;;
		tgt1:check_delay) _val="0" ;;
		tgt1:rollback_on_fail) _val="1" ;;
	esac
	[ -z "\$_val" ] && _val="\$_def"
	eval "\$_var=\\\$_val"
}

config_get_bool() {
	config_get "\$1" "\$2" "\$3" "\${4:-0}"
}

config_foreach() {
	_cb=\$1
	_type=\$2
	case "\$_type" in
		hook) "\$_cb" hook1 ;;
		url_target) "\$_cb" tgt1 ;;
	esac
}
SH

export DOTHUB_SYNC_ROOT="$ROOT_FS"
export DOTHUB_SYNC_STATE_DIR="$STATE_DIR"
export DOTHUB_SYNC_BACKUP_DIR="$BACKUP_DIR"
export DOTHUB_SYNC_FUNCTIONS_SH="$MOCK_FUNCS"

echo "==> 2. Dry-run test (should not write target files)"
"$BIN" sync --dry-run
[ ! -f "$ROOT_FS/etc/homepage/config.yaml" ] || { echo "FAIL: dry-run wrote dotfiles"; exit 1; }
[ ! -f "$ROOT_FS/etc/sing-box/config.json" ] || { echo "FAIL: dry-run wrote url target"; exit 1; }
[ ! -s "$RELOAD_LOG" ] || { echo "FAIL: dry-run ran reload"; exit 1; }

echo "==> 3. First real sync (v1)"
"$BIN" sync
grep -q "Home V1" "$ROOT_FS/etc/homepage/config.yaml"
grep -q "extra: 1" "$ROOT_FS/etc/homepage/extra.yaml"
[ ! -e "$ROOT_FS/.zshrc" ] || { echo "FAIL: common/.zshrc was not skipped"; exit 1; }
[ ! -e "$ROOT_FS/usr/bin/evil" ] || { echo "FAIL: disallowed prefix was written"; exit 1; }
grep -q '"version":1' "$ROOT_FS/etc/sing-box/config.json"
# Check 0600 mode from sing-box preset
PERM=$(stat -c '%a' "$ROOT_FS/etc/sing-box/config.json")
[ "$PERM" = "600" ] || { echo "FAIL: expected mode 600, got $PERM"; exit 1; }
# Verify homepage hook reloaded ONCE despite 2 files matching etc/homepage/*
HP_RELOADS=$(grep -c '^homepage$' "$RELOAD_LOG")
[ "$HP_RELOADS" -eq 1 ] || { echo "FAIL: expected 1 deduplicated homepage reload, got $HP_RELOADS"; exit 1; }
SB_RELOADS=$(grep -c '^singbox$' "$RELOAD_LOG")
[ "$SB_RELOADS" -eq 1 ] || { echo "FAIL: expected 1 singbox reload, got $SB_RELOADS"; exit 1; }
# Verify secrets never appear in log or json
if grep -q "SECRET_DOT_TOKEN\|SECRET_SUB_TOKEN" "$STATE_DIR/last_run.log" "$STATE_DIR/last_run.json"; then
	echo "FAIL: secret token leaked into logs/json!"
	exit 1
fi

echo "==> 4. Second sync (unchanged -> ETag 304 + SHA256 skip, zero reloads)"
"$BIN" sync
python3 -c "
import json
d = json.load(open('$STATE_DIR/last_run.json'))
assert d['ok'] is True, d
assert d['dotfiles']['status'] == 'not_modified', d
assert d['url_targets']['unchanged'] == 1, d
"
HP_RELOADS=$(grep -c '^homepage$' "$RELOAD_LOG")
SB_RELOADS=$(grep -c '^singbox$' "$RELOAD_LOG")
[ "$HP_RELOADS" -eq 1 ] && [ "$SB_RELOADS" -eq 1 ] || { echo "FAIL: unexpected reload on unchanged sync"; exit 1; }

echo "==> 5. Invalid syntax URL target -> rejected before install, old config preserved"
printf 'bad_syntax' > "$SERVER_MODE_FILE"
if "$BIN" sync --only singbox; then
	echo "FAIL: bad_syntax should have exited non-zero"
	exit 1
fi
grep -q '"version":1' "$ROOT_FS/etc/sing-box/config.json"
SB_RELOADS=$(grep -c '^singbox$' "$RELOAD_LOG")
[ "$SB_RELOADS" -eq 1 ] || { echo "FAIL: reload should not run when validate fails"; exit 1; }

echo "==> 6. Post-reload health check failure -> automatic rollback to v1 + reload"
printf 'crash_after_reload' > "$SERVER_MODE_FILE"
if "$BIN" sync --only singbox; then
	echo "FAIL: crash_after_reload should have exited non-zero"
	exit 1
fi
grep -q '"version":1' "$ROOT_FS/etc/sing-box/config.json"
python3 -c "
import json
d = json.load(open('$STATE_DIR/last_run.json'))
assert d['ok'] is False, d
assert d['url_targets']['rolled_back'] == 1, d
"
# Reload ran once for v2, once again after rollback to v1 (total 3)
SB_RELOADS=$(grep -c '^singbox$' "$RELOAD_LOG")
[ "$SB_RELOADS" -eq 3 ] || { echo "FAIL: expected 3 singbox reloads after rollback, got $SB_RELOADS"; exit 1; }

echo "==> 7. Valid v3 update + manual rollback back to v1"
printf 'v3' > "$SERVER_MODE_FILE"
"$BIN" sync --only singbox
grep -q '"version":3' "$ROOT_FS/etc/sing-box/config.json"
"$BIN" rollback /etc/sing-box/config.json
grep -q '"version":1' "$ROOT_FS/etc/sing-box/config.json"

echo "==> 8. Dotfiles v2 update (only changed file written, backup created)"
"$BIN" sync --only dotfiles
grep -q "Home V2" "$ROOT_FS/etc/homepage/config.yaml"
HP_RELOADS=$(grep -c '^homepage$' "$RELOAD_LOG")
[ "$HP_RELOADS" -eq 2 ] || { echo "FAIL: expected 2 homepage reloads after v2, got $HP_RELOADS"; exit 1; }

echo "ALL E2E TESTS PASSED!"
