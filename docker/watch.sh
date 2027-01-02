#!/bin/sh
# Tells the outside how the system is. Silence means trouble too, so a machine that is off is noticed:
#   MEETDIBS_DIR=<folder> docker/watch.sh alive   each minute: people can reach the API
#   MEETDIBS_DIR=<folder> docker/watch.sh state   every five minutes: nothing is going wrong
set -eu
. "$(dirname "$0")/lib.sh"
most=${WATCH_MOST_PERCENT:-80}

container() { compose "$dir/current" ps -q "$1"; }

case ${1:-} in
  alive)
    # Through the real address, so DNS, certificate, proxy and web app are tried as well. "Not signed
    # in" can only come from the API. Says nothing when it fails: a restart is no reason to worry.
    login=$(setting WATCH_LOGIN)
    printf '%s\n' "${login:+user = \"$login\"}" |
      curl -sS -K - -m 20 "$(setting APP_URL)/api/v1/auth/me" | grep -q UNAUTHENTICATED ||
      stop 'không tới được API qua tên miền'
    # Healthy also means that the database answers and that empty rooms are being released.
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(container api)")" = healthy ] ||
      stop 'API báo chưa sẵn sàng'
    ping PING_ALIVE
    ;;
  state)
    wrong=
    add() { wrong="$wrong${wrong:+; }$1"; }

    disk=$(df -P / "$dir" | awk 'NR > 1 { sub("%", "", $5); if ($5 > most) most = $5 } END { print most + 0 }')
    [ "$disk" -lt "$most" ] || add "ổ đĩa đã dùng $disk%"
    memory=$(awk '/^MemTotal/ { total = $2 } /^MemAvailable/ { free = $2 } END { print int(100 - 100 * free / total) }' /proc/meminfo)
    [ "$memory" -lt "$most" ] || add "bộ nhớ đã dùng $memory%"

    errors=$(docker logs --since 5m "$(container api)" 2>&1 |
      grep '"context":"HTTP"' | grep -v '"path":"/health/' | grep -c '"status":5[0-9][0-9]' || true)
    [ "$errors" -lt 5 ] || add "$errors lỗi 500 trong 5 phút"

    # Three numbers: emails that should have gone, emails given up in the last day, double bookings.
    if numbers=$(compose "$dir/current" exec -T db psql -U postgres -d meetdibs -X -v ON_ERROR_STOP=1 -At -F ' ' <<'SQL'
WITH emails AS (
  SELECT status, scheduled_at FROM notifications
  UNION ALL SELECT status, scheduled_at FROM account_emails
  UNION ALL SELECT status, scheduled_at FROM invitations
), bookings AS (
  SELECT id, room_id AS thing, start_at, end_at FROM room_bookings
  WHERE status IN ('CONFIRMED', 'CHECKED_IN') AND end_at > now()
  UNION ALL
  SELECT id, equipment_id, start_at, end_at FROM equipment_bookings
  WHERE status = 'RESERVED' AND end_at > now()
)
SELECT
  (SELECT count(*) FROM emails WHERE status = 'PENDING' AND scheduled_at < now() - interval '15 minutes'),
  (SELECT count(*) FROM emails WHERE status = 'FAILED' AND scheduled_at > now() - interval '1 day'),
  (SELECT count(*) FROM bookings a JOIN bookings b
    ON a.thing = b.thing AND a.id < b.id AND a.start_at < b.end_at AND b.start_at < a.end_at);
SQL
    ); then
      # shellcheck disable=SC2086
      set -- $numbers
      [ "$1" = 0 ] || add "$1 thư chờ quá 15 phút"
      [ "$2" = 0 ] || add "$2 thư không gửi được"
      [ "$3" = 0 ] || add "$3 lượt đặt chồng giờ"
    else
      add 'không đọc được database'
    fi

    if [ -n "$wrong" ]; then
      ping PING_STATE /fail "$wrong"
      stop "$wrong"
    fi
    ping PING_STATE
    ;;
  *) stop 'dùng: watch.sh alive, hoặc watch.sh state' ;;
esac
