#!/bin/sh
# Tries the backup and the way back for real, in a project of its own: backup-test.sh <API image>
# Needs a Linux Docker, age and python3. Everything it makes is removed at the end.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
MEETDIBS_DIR=$(mktemp -d)
export MEETDIBS_DIR COMPOSE_PROJECT_NAME=meetdibs-backup-test
storage=meetdibs-backup-test-storage
log=$MEETDIBS_DIR/log
pings=$MEETDIBS_DIR/pings
touch "$pings"

production() {
  docker compose --env-file "$MEETDIBS_DIR/.env" --env-file "$MEETDIBS_DIR/current" \
    -f "$root/compose.production.yaml" "$@"
}
cleanup() {
  code=$?
  [ $code = 0 ] || { cat "$log"; production logs --no-color --tail 20; docker logs --tail 20 $storage; }
  kill "${listener:-}" 2>/dev/null || true
  docker rm -f $storage >/dev/null 2>&1 || true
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
python3 - "$pings" <<'PY' &
import http.server, sys
class Listener(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        text = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()
        with open(sys.argv[1], 'a') as pings:
            pings.write(f'{self.path} {text}'.strip() + '\n')
        self.send_response(200)
        self.end_headers()
    def log_message(self, *_):
        pass
http.server.HTTPServer(('127.0.0.1', 18097), Listener).serve_forever()
PY
listener=$!

# Checks signatures like the real storage does.
docker run -d --name $storage -p 127.0.0.1:18098:7070 --entrypoint sh \
  ghcr.io/versity/versitygw:v1.12.0 -c \
  'mkdir -p /data/copies && exec versitygw --access test-id --secret test-key --region test-1 --port :7070 posix /data' >/dev/null
stored() { docker exec $storage sh -c "ls /data/copies | grep -v '^\.' || true"; }

secret=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
sed "s/change-me/$secret/" "$root/.env.production.example" > "$MEETDIBS_DIR/.env"
echo "API_IMAGE=$1" > "$MEETDIBS_DIR/current"
production up -d --wait db >/dev/null 2>&1
production run --rm -T migrate >/dev/null 2>&1
production run --rm -T -e NODE_ENV=test \
  -e "DATABASE_URL=postgresql://meetdibs_app:$secret@db:5432/meetdibs" \
  -e "PLATFORM_DATABASE_URL=postgresql://meetdibs_platform:$secret@db:5432/meetdibs" \
  migrate node dist/cli/seed.js >/dev/null
query "INSERT INTO accounts (email) VALUES ('kept@example.test')" >/dev/null

run backup.sh
is 'without a storage there is only the copy on this machine' '1 0' \
  "$(files "$MEETDIBS_DIR/backups" '*.dump') $(stored | wc -l | tr -d ' ')"
is 'and nobody is told that it is safe' '' "$(last_ping)"

age-keygen -o "$MEETDIBS_DIR/identity" 2>/dev/null
setting BACKUP_URL http://127.0.0.1:18098/copies
setting BACKUP_REGION test-1
setting BACKUP_KEY_ID test-id
setting BACKUP_KEY test-key
setting BACKUP_RECIPIENT "$(age-keygen -y "$MEETDIBS_DIR/identity")"
setting PING_BACKUP http://127.0.0.1:18097/backup

touch -d '15 days ago' "$MEETDIBS_DIR/backups/old.dump"
touch -d '13 days ago' "$MEETDIBS_DIR/backups/recent.dump"
run backup.sh
is 'success is reported' /backup "$(last_ping)"
is 'copies on this machine go after 14 days' 'no yes' \
  "$([ -f "$MEETDIBS_DIR/backups/old.dump" ] && echo yes || echo no) $([ -f "$MEETDIBS_DIR/backups/recent.dump" ] && echo yes || echo no)"
name=$(stored)
is 'one copy is outside' 1 "$(stored | wc -l | tr -d ' ')"
docker cp -q "$storage:/data/copies/$name" "$MEETDIBS_DIR/copy.age"
is 'it cannot be read without the key' 0 "$(grep -c PGDMP "$MEETDIBS_DIR/copy.age" || true)"
age -d -i "$MEETDIBS_DIR/identity" "$MEETDIBS_DIR/copy.age" > "$MEETDIBS_DIR/copy.dump"
is 'with the key it is the whole database' 1 \
  "$(production exec -T db pg_restore --data-only -t accounts -f - < "$MEETDIBS_DIR/copy.dump" | grep -c 'kept@example.test')"
is 'nothing encrypted or unfinished stays behind' 0 \
  "$(find "$MEETDIBS_DIR/backups" -type f ! -name '*.dump' | wc -l | tr -d ' ')"
is 'only this account can read the folder' '700 600' \
  "$(stat -c %a "$MEETDIBS_DIR/backups") $(stat -c %a "$(find "$MEETDIBS_DIR/backups" -name '*nightly.dump' | head -n 1)")"
is 'no secret is written down' 0 "$(grep -c "$secret\|test-key" "$log" || true)"

setting BACKUP_KEY wrong
fails 'không gửi được' backup.sh
is 'a refused copy is reported' '/backup/fail không gửi được bản sao lưu ra ngoài' "$(last_ping)"
setting BACKUP_KEY test-key

setting BACKUP_RECIPIENT not-a-key
fails 'không mã hóa được' backup.sh
is 'nothing is sent when it cannot be encrypted' 1 "$(stored | wc -l | tr -d ' ')"
setting BACKUP_RECIPIENT "$(age-keygen -y "$MEETDIBS_DIR/identity")"

before=$(files "$MEETDIBS_DIR/backups" '*.dump')
production stop db >/dev/null 2>&1
fails 'không sao lưu được' backup.sh
is 'a database that is down is reported' '/backup/fail không sao lưu được' "$(last_ping)"
is 'and leaves no half copy' "$before" "$(files "$MEETDIBS_DIR/backups" '*')"
production up -d --wait db >/dev/null 2>&1

# What is used up or taken back after the copy was made must not work again.
query "
  INSERT INTO sessions (token_hash, expires_at, account_id)
    SELECT sha256('session'), now() + interval '7 days', id FROM accounts WHERE email LIKE 'kept@%';
  INSERT INTO account_tokens (account_id, purpose, token_hash, expires_at)
    SELECT id, 'RESET_PASSWORD', sha256('reset'), now() + interval '1 hour' FROM accounts WHERE email LIKE 'kept@%';
  INSERT INTO account_emails (account_id, type, scheduled_at, created_at)
    SELECT id, 'PASSWORD_CHANGED', now(), now() FROM accounts WHERE email LIKE 'kept@%';
  INSERT INTO notifications (company_id, user_id, type, dedupe_key)
    SELECT company_id, id, 'TEST', 'test' FROM users LIMIT 1;
  INSERT INTO invitations (company_id, email, roles, invited_by, created_at, expires_at, token_hash, asked_at, scheduled_at)
    SELECT company_id, 'invited@example.test', '{ORGANIZER}', id, now(), now() + interval '3 days', sha256('invited'), '{}', now()
    FROM users LIMIT 1" >/dev/null
count_rows="SELECT string_agg(format('%s %s', t, (xpath('//n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', t), false, true, '')))[1]), chr(10) ORDER BY t COLLATE \"C\")
  FROM (SELECT tablename::text AS t FROM pg_tables WHERE schemaname = 'public') tables"
saved=$(query "$count_rows")
run backup.sh
name=$(stored | tail -n 1)
docker cp -q "$storage:/data/copies/$name" "$MEETDIBS_DIR/copy.dump.age"
query "INSERT INTO accounts (email) VALUES ('later@example.test')" >/dev/null
production up -d --no-deps --wait api >/dev/null 2>&1

restore() { "$root/docker/restore.sh" "$@" > "$log" 2>&1; }
refuses() { # expected reason, input, arguments
  reason=$1 input=$2; shift 2
  if echo "$input" | restore "$@"; then echo "FAIL expected a refusal: $reason"; exit 1; fi
  grep -q "$reason" "$log" || { echo "FAIL expected: $reason"; exit 1; }
}
refuses 'chạy prepare trước' DOI switch
age-keygen -o "$MEETDIBS_DIR/other" 2>/dev/null
refuses 'no identity matched' "$(cat "$MEETDIBS_DIR/other")" prepare "$MEETDIBS_DIR/copy.dump.age"

restore prepare "$MEETDIBS_DIR/copy.dump.age" < "$MEETDIBS_DIR/identity"
is 'every row is back' "$saved" "$(grep -E '^[a-z_]+ [0-9]+$' "$log" | LC_ALL=C sort)"
is 'the decrypted copy is gone' no "$([ -e "$MEETDIBS_DIR/decrypted" ] && echo yes || echo no)"
is 'old sessions, links and waiting emails are dead' '0 0 0 0 0' "$(query "
  SELECT concat_ws(' ', (SELECT count(*) FROM sessions), (SELECT count(*) FROM account_tokens),
    (SELECT count(*) FROM invitations WHERE expires_at > now() OR token_hash IS NOT NULL OR status = 'PENDING'),
    (SELECT count(*) FROM notifications WHERE status = 'PENDING'),
    (SELECT count(*) FROM account_emails WHERE status = 'PENDING'))" meetdibs_restored)"
is 'the running database is untouched' 1 "$(query "SELECT count(*) FROM accounts WHERE email LIKE 'later@%'")"
refuses 'từ lần trước' '' prepare "$MEETDIBS_DIR/copy.dump.age"

refuses 'chưa đổi gì' '' switch
echo DOI | restore switch
is 'the copy runs' '1 0' "$(query "
  SELECT concat_ws(' ', count(*) FILTER (WHERE email LIKE 'kept@%'), count(*) FILTER (WHERE email LIKE 'later@%')) FROM accounts")"
is 'the API works with it' healthy "$(docker inspect -f '{{.State.Health.Status}}' "$(production ps -q api)")"
kept=$(query "SELECT datname FROM pg_database WHERE datname LIKE 'meetdibs_before_%'" postgres)
is 'the database before it is kept' 1 "$(query "SELECT count(*) FROM accounts WHERE email LIKE 'later@%'" "$kept")"

# A copy that the API cannot run with: the database before comes back.
query "CREATE DATABASE meetdibs_restored" postgres >/dev/null
if echo DOI | restore switch; then echo 'FAIL an empty copy was accepted'; exit 1; fi
is 'a copy that does not work is taken back' 'Đã quay về database trước 1 healthy' \
  "$(grep -o 'Đã quay về database trước' "$log") $(query "SELECT count(*) FROM accounts WHERE email LIKE 'kept@%'") $(docker inspect -f '{{.State.Health.Status}}' "$(production ps -q api)")"
