#!/bin/sh
# Saves the database, and sends a copy away that nobody on this machine can read or delete:
#   MEETDIBS_DIR=<folder> docker/backup.sh
# deploy.sh calls it too, with a label and while it holds the lock. Ends with 2 when only the copy
# outside is missing.
set -eu
. "$(dirname "$0")/lib.sh"
label=${1:-nightly}
keep_days=14

part=$dir/backups/unfinished
trap 'rm -f "$part" "$part.age"' EXIT
failed() { # exit code, reason
  ping PING_BACKUP /fail "$2"
  echo "LỖI: $2" >&2
  exit "$1"
}

[ -n "${LOCK_HELD:-}" ] || lock 1800 || failed 1 'chờ quá lâu, đang có việc khác chạy'
mkdir -p "$dir/backups"
name=$(date -u +%Y%m%dT%H%M%SZ)-$label.dump
compose "$dir/current" exec -T db pg_dump -U postgres -Fc meetdibs > "$part" ||
  failed 1 'không sao lưu được'
# Reads all of it: a cut-off file still starts like a good one.
compose "$dir/current" exec -T db pg_restore -f /dev/null < "$part" ||
  failed 1 'bản sao lưu không đọc được'
mv "$part" "$dir/backups/$name"
find "$dir/backups" -name '*.dump' -mtime "+$((keep_days - 1))" -delete
say "Đã lưu $name"

url=$(setting BACKUP_URL)
if [ -z "$url" ]; then
  say 'Chưa đặt BACKUP_URL nên chỉ có bản trên máy này'
  exit 0
fi
age -r "$(setting BACKUP_RECIPIENT)" -o "$part.age" "$dir/backups/$name" ||
  failed 2 'không mã hóa được bản sao lưu'
# The storage compares the checksum with what arrived. The key goes in through stdin, because
# everybody on the machine can see the arguments of a program.
printf 'user = "%s:%s"\n' "$(setting BACKUP_KEY_ID)" "$(setting BACKUP_KEY)" |
  curl -fsS -K - --aws-sigv4 "aws:amz:$(setting BACKUP_REGION):s3" --retry 5 --max-time 1800 \
    -H "Content-MD5: $(openssl dgst -md5 -binary "$part.age" | base64)" \
    -o /dev/null -T "$part.age" "$url/$name.age" ||
  failed 2 'không gửi được bản sao lưu ra ngoài'
ping PING_BACKUP
say "Đã gửi $name.age ra ngoài"
