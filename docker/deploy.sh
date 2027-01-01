#!/bin/sh
# Puts one version on the server, or goes back to the one before:
#   MEETDIBS_DIR=<folder> docker/deploy.sh api|web <full commit>
#   MEETDIBS_DIR=<folder> docker/deploy.sh rollback
# The folder holds .env (see .env.production.example), the backups and which images are running.
# When a step fails, the images that were running come back. Migrations are never undone: each one
# has to work with the code before it.
set -eu
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
dir=${MEETDIBS_DIR:?the folder with .env}
wait=${DEPLOY_WAIT:-90}

say() { echo "== $*"; }
stop() { echo "LỖI: $*" >&2; exit 1; }

[ -f "$dir/.env" ] || stop "không có $dir/.env"
exec 9>"$dir/lock"
flock -n 9 || stop 'đang có một lần triển khai khác chạy'
touch "$dir/current"

compose() { # state file, arguments
  state=$1; shift
  docker compose --env-file "$dir/.env" --env-file "$state" -f "$root/compose.production.yaml" "$@"
}
image() { # state file, service
  sed -n "s/^$(name "$2")=//p" "$1"
}
name() { [ "$1" = api ] && echo API_IMAGE || echo WEB_IMAGE; }

start() { # state file, service
  # Always a new container: the API counts wrong passwords in memory, and the check below uses them up.
  compose "$1" up -d --no-deps --force-recreate --wait --wait-timeout "$wait" "$2"
}
web_reaches_api() {
  url=http://127.0.0.1:$(sed -n 's/^WEB_PORT=//p' "$dir/.env")
  # Any answer of the API will do, "not signed in" is the expected one. Nginx needs up to ten
  # seconds to find a container that has just been replaced.
  for _ in $(seq 20); do
    if curl -s "$url/api/v1/auth/me" | grep -q UNAUTHENTICATED; then
      echo 'ok   web reaches the API'
      return
    fi
    sleep 1
  done
  return 1
}
check() { # state file, service
  if [ "$2" = api ]; then
    address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
      "$(compose "$1" ps -q api)")
    "$root/docker/smoke-test.sh" "http://$address:3000" "$(sed -n 's/^APP_URL=//p' "$dir/.env")" || return 1
    [ -z "$(compose "$1" ps -q web)" ] || web_reaches_api
  else
    web_reaches_api && curl -fsS "$url/" | grep -q 'id="root"' && echo 'ok   web page'
  fi
}
backup() {
  file=$dir/backups/$(date -u +%Y%m%dT%H%M%SZ)-before-$1.dump
  mkdir -p "$dir/backups"
  compose "$dir/next" exec -T db pg_dump -U postgres -Fc meetdibs > "$file" || return 1
  # Reads all of it: a cut-off file still starts like a good one.
  compose "$dir/next" exec -T db pg_restore -f /dev/null < "$file" || return 1
  echo "$file"
}
undo() { # step that failed
  before=$(image "$dir/current" "$service")
  if [ -z "$before" ]; then
    compose "$dir/next" rm -sf "$service" >/dev/null 2>&1 || true
    stop "$1. Chưa có bản trước nên $service đã tắt"
  fi
  say "Lỗi ở bước: $1. Quay về $before"
  start "$dir/current" "$service" || stop "$1; bản trước cũng không chạy được, cần xem ngay"
  [ -z "$(compose "$dir/current" ps -q web)" ] || web_reaches_api ||
    stop "$1; đã quay về bản trước nhưng web chưa gọi được API, cần xem ngay"
  stop "$1. Đã quay về bản trước"
}
use() { # says which image runs from now on
  start "$dir/next" "$service" || undo 'chờ bản mới sẵn sàng'
  check "$dir/next" "$service" || undo 'kiểm tra sau khi đổi'
}

case ${1:-} in
  api | web)
    service=$1 commit=${2:-}
    echo "$commit" | grep -Eqx '[0-9a-f]{40}' || stop 'cần mã commit đủ 40 ký tự'
    new=${IMAGE_PREFIX:-ghcr.io/bachiep/meetdibs}-$service:$commit
    # Sorted, so that the same versions always make the same file: it is compared below.
    { grep -v "^$(name "$service")=" "$dir/current" || true; echo "$(name "$service")=$new"; } | sort > "$dir/next"

    say "Tải $new"
    docker image inspect "$new" >/dev/null 2>&1 || docker pull -q "$new" || stop 'không tải được image'
    if [ "$service" = api ]; then
      compose "$dir/next" up -d --wait --wait-timeout "$wait" db || stop 'database không chạy'
      say 'Sao lưu'
      backup "$commit" || stop 'sao lưu không được, chưa đổi gì'
      say 'Migration'
      compose "$dir/next" run --rm -T migrate || stop 'migration lỗi, vẫn chạy bản cũ'
    fi
    say "Đổi $service"
    use
    # The same version again must not hide the one before it.
    cmp -s "$dir/current" "$dir/next" || cp "$dir/current" "$dir/previous"
    ;;
  rollback)
    [ -f "$dir/previous" ] || stop 'không có bản trước để quay về'
    service=api
    [ "$(image "$dir/previous" api)" != "$(image "$dir/current" api)" ] || service=web
    old=$(image "$dir/previous" "$service")
    [ -n "$old" ] || stop "chưa có bản $service nào trước bản đang chạy"
    cp "$dir/previous" "$dir/next"
    say "Quay $service về $old"
    use
    # Going back twice would return to the version just left.
    rm "$dir/previous"
    ;;
  *) stop 'dùng: deploy.sh api|web <mã commit>, hoặc deploy.sh rollback' ;;
esac
mv "$dir/next" "$dir/current"
say "Xong: $service đang chạy $(image "$dir/current" "$service")"
