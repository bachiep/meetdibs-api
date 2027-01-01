# What backup-test.sh and watch-test.sh share. Read by them, never run. They set COMPOSE_PROJECT_NAME
# and listen_port first. Everything made here is removed at the end.
# shellcheck shell=sh disable=SC2034,SC2154
root=$(cd "$(dirname "$0")/.." && pwd)
MEETDIBS_DIR=$(mktemp -d)
export MEETDIBS_DIR COMPOSE_PROJECT_NAME
storage=$COMPOSE_PROJECT_NAME-storage
log=$MEETDIBS_DIR/log
pings=$MEETDIBS_DIR/pings
touch "$pings"

production() {
  docker compose --env-file "$MEETDIBS_DIR/.env" --env-file "$MEETDIBS_DIR/current" \
    -f "$root/compose.production.yaml" "$@"
}
cleanup() {
  code=$?
  [ $code = 0 ] || { cat "$log"; production logs --no-color --tail 20; docker logs --tail 20 "$storage" 2>/dev/null || true; }
  kill "${listener:-}" 2>/dev/null || true
  docker rm -f "$storage" >/dev/null 2>&1 || true
  production down -v >/dev/null 2>&1 || true
  rm -rf "$MEETDIBS_DIR"
}
trap cleanup EXIT

run() { script=$1; shift; "$root/docker/$script" "$@" > "$log" 2>&1; }
fails() { # expected reason, script, arguments
  reason=$1; shift
  if run "$@"; then echo "FAIL expected a failure: $reason"; exit 1; fi
  grep -q "$reason" "$log" || { echo "FAIL expected: $reason"; exit 1; }
}
is() { # name, expected, actual
  [ "$2" = "$3" ] || { echo "FAIL $1: expected $2, got $3"; exit 1; }
  echo "ok   $1"
}
query() { production exec -T db psql -U postgres -d "${2:-meetdibs}" -Atc "$1"; }
setting() { # name, value
  sed -i "/^$1=/d" "$MEETDIBS_DIR/.env"
  echo "$1=$2" >> "$MEETDIBS_DIR/.env"
}
last_ping() { tail -n 1 "$pings"; }
files() { find "$1" -type f -name "$2" | wc -l | tr -d ' '; }

# Stands in for healthchecks.io: writes down which address was called, and what was sent.
python3 - "$pings" "$listen_port" <<'PY' &
import base64, http.server, sys
class Listener(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        text = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()
        with open(sys.argv[1], 'a') as pings:
            pings.write(f'{self.path} {text}'.strip() + '\n')
        self.send_response(200)
        self.end_headers()
    def do_GET(self): # as the web behind a password of its own
        known = self.headers.get('Authorization') == 'Basic ' + base64.b64encode(b'visitor:secret').decode()
        self.send_response(401)
        self.end_headers()
        self.wfile.write(b'UNAUTHENTICATED' if known else b'password needed')
    def log_message(self, *_):
        pass
http.server.HTTPServer(('127.0.0.1', int(sys.argv[2])), Listener).serve_forever()
PY
listener=$!

secret=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
sed "s/change-me/$secret/" "$root/.env.production.example" > "$MEETDIBS_DIR/.env"
start_database() { # API image; fills it with the sample data
  echo "API_IMAGE=$1" > "$MEETDIBS_DIR/current"
  production up -d --wait db >/dev/null 2>&1
  production run --rm -T migrate >/dev/null 2>&1
  production run --rm -T -e NODE_ENV=test \
    -e "DATABASE_URL=postgresql://meetdibs_app:$secret@db:5432/meetdibs" \
    -e "PLATFORM_DATABASE_URL=postgresql://meetdibs_platform:$secret@db:5432/meetdibs" \
    migrate node dist/cli/seed.js >/dev/null
}
