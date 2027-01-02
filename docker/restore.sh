#!/bin/sh
# Brings the database back from a copy, in two steps, so that nothing is lost when the copy is bad:
#   MEETDIBS_DIR=<folder> docker/restore.sh prepare <file.dump or file.dump.age>
#   MEETDIBS_DIR=<folder> docker/restore.sh switch
# `prepare` leaves the running system alone. For an .age file it reads the secret key from stdin,
# so that the key is never stored here. `switch` keeps the database that was running under another name.
set -eu
. "$(dirname "$0")/lib.sh"
new=meetdibs_restored
started=$(date +%s)
lock 0 || stop 'đang có việc khác chạy'

psql() { compose "$dir/current" exec -T db psql -U postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
# Without /dev/null it would swallow the key or the answer that is still to be read.
exists() { [ "$(psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname = '$1'" </dev/null)" = 1 ]; }
took() { say "Xong sau $(($(date +%s) - started)) giây"; }

case ${1:-} in
  prepare)
    file=${2:-}
    [ -f "$file" ] || stop 'cần đường dẫn tới bản sao lưu'
    compose "$dir/current" up -d --wait db || stop 'database không chạy'
    ! exists $new || stop "đã có database $new từ lần trước. Xem lại rồi tự xóa nó trước khi làm lại"
    plain=$file
    if [ "${file%.age}" != "$file" ]; then
      plain=$dir/decrypted
      trap 'rm -f "$plain"' EXIT
      [ ! -t 0 ] || echo 'Dán khóa giải mã (AGE-SECRET-KEY-…), Enter, rồi Ctrl+D:' >&2
      age -d -i - -o "$plain" "$file" || stop 'không giải mã được, sai khóa hoặc hỏng tệp'
    fi

    say "Dựng lại vào $new, hệ thống đang chạy không bị ảnh hưởng"
    psql -d postgres <<SQL
CREATE DATABASE $new OWNER meetdibs_owner;
REVOKE ALL ON DATABASE $new FROM PUBLIC;
GRANT CONNECT ON DATABASE $new TO meetdibs_app, meetdibs_platform;
SQL
    compose "$dir/current" exec -T db pg_restore -U postgres -d $new --exit-on-error < "$plain" ||
      stop 'bản sao lưu không dựng lại được'
    say 'Số dòng từng bảng'
    psql -d $new -At -F ' ' <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I', tablename, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
SQL
    # What was used up or taken back after the copy was made would work again, and emails that were
    # sent would be sent again. A copy from before 0013 or 0014 does not have all of these tables.
    say 'Xóa phiên đăng nhập, mã và lời mời cũ, hủy thư đang chờ'
    psql -d $new -1 <<'SQL'
DELETE FROM sessions;
UPDATE notifications SET status = 'CANCELLED' WHERE status = 'PENDING';
DO $$
BEGIN
  IF to_regclass('account_emails') IS NOT NULL THEN
    DELETE FROM account_tokens;
    UPDATE account_emails SET status = 'CANCELLED' WHERE status = 'PENDING';
  END IF;
  IF to_regclass('invitations') IS NOT NULL THEN
    UPDATE invitations SET token_hash = NULL, expires_at = least(expires_at, now());
    UPDATE invitations SET status = 'FAILED', last_error = 'RESTORED' WHERE status = 'PENDING';
  END IF;
END
$$;
SQL
    took
    echo "Xem thử $new rồi chạy: restore.sh switch"
    ;;
  switch)
    exists $new || stop 'chưa có database nào để đổi sang, chạy prepare trước'
    echo 'Mọi thay đổi sau lúc sao lưu sẽ không còn trên web. Gõ DOI rồi Enter để đổi:' >&2
    read -r answer || true
    [ "${answer:-}" = DOI ] || stop 'chưa đổi gì'
    old=meetdibs_before_$(date -u +%Y%m%d%H%M%S)
    hasApi=$(setting API_IMAGE "$dir/current")

    swap() { # name for the running one, name of the one to run
      psql -d postgres -1 <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity
WHERE datname IN ('meetdibs', '$2') AND pid <> pg_backend_pid() \g /dev/null
ALTER DATABASE meetdibs RENAME TO $1;
ALTER DATABASE $2 RENAME TO meetdibs;
SQL
    }
    start() { [ -z "$hasApi" ] || compose "$dir/current" up -d --no-deps --wait --wait-timeout "${DEPLOY_WAIT:-90}" api; }
    undo() { # reason
      compose "$dir/current" stop api
      swap $new "$old" || stop "$1; không đổi lại được, cần xem ngay"
      start || stop "$1; đã đổi lại nhưng API không chạy, cần xem ngay"
      stop "$1. Đã quay về database trước"
    }

    say 'Dừng API và đổi database'
    compose "$dir/current" stop api
    swap "$old" $new || { start; stop 'không đổi được, vẫn chạy database cũ'; }
    # The copy can be older than the code that runs now.
    [ -z "$hasApi" ] || compose "$dir/current" run --rm -T migrate || undo 'migration lỗi'
    start || undo 'API không chạy với dữ liệu này'
    took
    echo "Database trước đó còn nguyên với tên $old. Xóa khi chắc chắn không cần nữa."
    echo 'Còn phải làm tay: khóa lại người bị khóa sau lúc sao lưu, báo người dùng dữ liệu đã mất và mật khẩu cũ.'
    ;;
  *) stop 'dùng: restore.sh prepare <bản sao lưu>, rồi restore.sh switch' ;;
esac
