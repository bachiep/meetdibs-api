#!/bin/sh
# Breaks one thing after another and sees what the outside is told: watch-test.sh <API image> <web image>
# Needs a Linux Docker and python3. Everything it makes is removed at the end.
set -eu
COMPOSE_PROJECT_NAME=meetdibs-watch-test
listen_port=18095
. "$(dirname "$0")/test-lib.sh"

setting WEB_PORT 18096
start_database "$1"
echo "WEB_IMAGE=$2" >> "$MEETDIBS_DIR/current"
production up -d --no-deps --wait api web >/dev/null 2>&1
# Only now: the API itself insists on https.
setting APP_URL http://127.0.0.1:18096
setting PING_ALIVE "http://127.0.0.1:$listen_port/alive"
setting PING_STATE "http://127.0.0.1:$listen_port/state"
export WATCH_MOST_PERCENT=100
told() { wc -l < "$pings" | tr -d ' '; }

run watch.sh alive
is 'a system that works says so' /alive "$(last_ping)"
run watch.sh state
is 'and that nothing is wrong' /state "$(last_ping)"

setting APP_URL "http://127.0.0.1:$listen_port"
fails 'không tới được API' watch.sh alive
setting WATCH_LOGIN visitor:secret
run watch.sh alive
is 'a password in front of the web is no obstacle' '/alive 3' "$(last_ping) $(told)"
setting APP_URL http://127.0.0.1:18096

WATCH_MOST_PERCENT=0 fails 'ổ đĩa đã dùng' watch.sh state
case $(last_ping) in
  '/state/fail ổ đĩa đã dùng '*'%; bộ nhớ đã dùng '*'%') echo 'ok   a full disk and memory are reported' ;;
  *) echo "FAIL disk and memory: $(last_ping)"; exit 1 ;;
esac

query "INSERT INTO notifications (company_id, user_id, type, dedupe_key, status, scheduled_at)
  SELECT company_id, id, 'TEST', 'late', 'PENDING', now() + interval '1 day' FROM users LIMIT 1;
  INSERT INTO notifications (company_id, user_id, type, dedupe_key, status, scheduled_at)
  SELECT company_id, id, 'TEST', 'failed', 'FAILED', now() - interval '25 hours' FROM users LIMIT 1" >/dev/null
run watch.sh state
is 'emails for later and old failures are no news' /state "$(last_ping)"
production stop api >/dev/null 2>&1 # or it would handle the next one
query "UPDATE notifications SET scheduled_at = now() - interval '16 minutes' WHERE dedupe_key = 'late';
  UPDATE notifications SET scheduled_at = now() WHERE dedupe_key = 'failed'" >/dev/null
fails 'thư' watch.sh state
is 'emails that wait or fail are reported' '/state/fail 1 thư chờ quá 15 phút; 1 thư không gửi được' "$(last_ping)"
query "DELETE FROM notifications WHERE dedupe_key IN ('late', 'failed')" >/dev/null

before=$(told)
fails 'không tới được API' watch.sh alive
is 'an API that is down is silence' "$before" "$(told)"

setting APP_URL https://example.test
production up -d --no-deps --wait api >/dev/null 2>&1
# The web takes up to ten seconds to find an API that has been away.
for _ in $(seq 20); do
  curl -s http://127.0.0.1:18096/api/v1/auth/me | grep -q UNAUTHENTICATED && break
  sleep 1
done
query 'ALTER TABLE accounts RENAME TO hidden' >/dev/null
for _ in 1 2 3 4 5; do
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -H 'Origin: https://example.test' \
    -d '{"email":"nobody@example.test","password":"not a real password"}' http://127.0.0.1:18096/api/v1/auth/login
done
query 'ALTER TABLE hidden RENAME TO accounts' >/dev/null
fails 'lỗi 500' watch.sh state
is 'answers that fail are reported' '/state/fail 5 lỗi 500 trong 5 phút' "$(last_ping)"
production up -d --no-deps --force-recreate --wait api >/dev/null 2>&1 # starts a new log

# The constraint makes this impossible, so it has to go first.
query "ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_no_overlap;
  SET session_replication_role = replica;
  WITH two AS (
    SELECT (array_agg(id ORDER BY start_at))[1:2] AS ids FROM room_bookings
    WHERE status = 'CONFIRMED' AND start_at > now() + interval '1 day' GROUP BY company_id ORDER BY count(*) DESC LIMIT 1)
  UPDATE room_bookings b SET room_id = a.room_id, start_at = a.start_at, end_at = a.end_at
  FROM two, room_bookings a WHERE a.id = two.ids[1] AND b.id = two.ids[2]" >/dev/null
fails 'chồng giờ' watch.sh state
is 'two meetings in one room are reported' '/state/fail 1 lượt đặt chồng giờ' "$(last_ping)"

query 'ALTER TABLE invitations RENAME TO hidden' >/dev/null
fails 'không đọc được database' watch.sh state
is 'a question the database cannot answer is reported' '/state/fail không đọc được database' "$(last_ping)"
query 'ALTER TABLE hidden RENAME TO invitations' >/dev/null

production stop db >/dev/null 2>&1
fails 'không đọc được database' watch.sh state
is 'a database that is down is reported' '/state/fail không đọc được database' "$(last_ping)"

mkdir "$MEETDIBS_DIR/units"
run timers.sh "$MEETDIBS_DIR/units"
is 'the timers are valid' '6 ' \
  "$(files "$MEETDIBS_DIR/units" 'meetdibs-*') $(systemd-analyze verify "$MEETDIBS_DIR"/units/* 2>&1 | grep meetdibs- || true)"
