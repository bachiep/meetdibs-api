#!/bin/sh
# Tries deploy.sh for real, in a project of its own: deploy-test.sh <API image> <web image>
# Needs a Linux Docker. Everything it makes is removed at the end.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
MEETDIBS_DIR=$(mktemp -d)
export MEETDIBS_DIR COMPOSE_PROJECT_NAME=meetdibs-deploy-test IMAGE_PREFIX=meetdibs-deploy-test DEPLOY_WAIT=25
port=${WEB_PORT:-18099}
url=http://127.0.0.1:$port
one=1111111111111111111111111111111111111111
two=2222222222222222222222222222222222222222
bad=dddddddddddddddddddddddddddddddddddddddd
log=$MEETDIBS_DIR/log

sed "s/change-me/$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')/; s/^WEB_PORT=.*/WEB_PORT=$port/" \
  "$root/.env.production.example" > "$MEETDIBS_DIR/.env"
for commit in $one $two; do
  docker tag "$1" "$IMAGE_PREFIX-api:$commit"
  docker tag "$2" "$IMAGE_PREFIX-web:$commit"
done
# Migrates like the good one, but the API itself never starts.
printf 'FROM %s\nCMD ["node", "-e", "process.exit(1)"]\n' "$1" | docker build -q -t "$IMAGE_PREFIX-api:$bad" - >/dev/null

production() {
  docker compose --env-file "$MEETDIBS_DIR/.env" --env-file "$MEETDIBS_DIR/current" \
    -f "$root/compose.production.yaml" "$@"
}
cleanup() {
  code=$?
  [ $code = 0 ] || { cat "$log"; production logs --no-color --tail 40; }
  production down -v >/dev/null 2>&1 || true
  docker rmi -f "$IMAGE_PREFIX-api:$one" "$IMAGE_PREFIX-api:$two" "$IMAGE_PREFIX-api:$bad" \
    "$IMAGE_PREFIX-web:$one" "$IMAGE_PREFIX-web:$two" >/dev/null 2>&1 || true
  rm -rf "$MEETDIBS_DIR"
}
trap cleanup EXIT

deploy() { "$root/docker/deploy.sh" "$@" > "$log" 2>&1; }
refused() { # expected reason, arguments
  reason=$1; shift
  if deploy "$@"; then echo "FAIL expected a refusal: $reason"; exit 1; fi
  grep -q "$reason" "$log" || { echo "FAIL expected: $reason"; exit 1; }
}
running() { docker inspect -f '{{.Config.Image}}' "$(production ps -q "$1")"; }
is() { # name, expected, actual
  [ "$2" = "$3" ] || { echo "FAIL $1: expected $2, got $3"; exit 1; }
  echo "ok   $1"
}
query() { production exec -T db psql -U postgres -d meetdibs -Atc "$1"; }
login() { # address of the visitor, more arguments for curl
  address=$1; shift
  curl -s -X POST -H 'Content-Type: application/json' -H 'Origin: https://example.test' \
    -H "X-Real-IP: $address" "$@" \
    -d '{"email":"nobody@example.test","password":"not a real password"}' "$url/api/v1/auth/login"
}

refused 'đủ 40 ký tự' api main
refused 'không có bản trước' rollback
deploy api $one; deploy web $one
is 'both run' "$IMAGE_PREFIX-api:$one $IMAGE_PREFIX-web:$one" "$(running api) $(running web)"
is 'only the web can be reached, and only from this machine' "127.0.0.1:$port" \
  "$(docker ps --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" --format '{{.Ports}}' |
    grep -o '[0-9.:]*->' | sed 's/->//')"

limits() { docker inspect -f '{{.HostConfig.SecurityOpt}} {{.HostConfig.CapDrop}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.PidsLimit}}' "$(production ps -q "$1")"; }
is 'the API can gain no rights and write no files' '[no-new-privileges:true] [ALL] true 256' "$(limits api)"
is 'the web can gain no rights and write no files' '[no-new-privileges:true] [ALL] true 256' "$(limits web)"
is 'the database can gain no rights' '[no-new-privileges:true] [] false 256' "$(limits db)"

for _ in 1 2 3 4 5; do login 203.0.113.1 >/dev/null; done
case $(login 203.0.113.1 -H 'X-Forwarded-For: 198.51.100.7') in
  *RATE_LIMITED*) echo 'ok   five mistakes stop one address, whatever else it claims' ;;
  *) echo 'FAIL the first address is not limited'; exit 1 ;;
esac
case $(login 203.0.113.2) in
  *RATE_LIMITED*) echo 'FAIL another address is limited too'; exit 1 ;;
  *) echo 'ok   another address can still sign in' ;;
esac

query "INSERT INTO accounts (email) VALUES ('kept@example.test')" >/dev/null
refused 'Đã quay về bản trước' api $bad
is 'a version that does not start is taken back' "$IMAGE_PREFIX-api:$one" "$(running api)"
is 'the data is still there' 1 "$(query "SELECT count(*) FROM accounts WHERE email LIKE 'kept@%'")"
is 'the web still reaches the API' 401 "$(curl -s -o /dev/null -w '%{http_code}' "$url/api/v1/auth/me")"

# Nothing listens there: a storage that is down must not stop a fix.
sed -i 's|^BACKUP_URL=.*|BACKUP_URL=http://127.0.0.1:9/copies|' "$MEETDIBS_DIR/.env"
deploy api $two
is 'the copy outside is missed out loud' 1 "$(grep -c 'Chưa có bản ngoài máy' "$log")"
is 'the next version runs' "$IMAGE_PREFIX-api:$two" "$(running api)"
is 'there is a backup for each API deployment' 3 "$(find "$MEETDIBS_DIR/backups" -name '*.dump' -size +1k | wc -l | tr -d ' ')"
deploy api $two # the same one again
deploy web $one # and the web that already runs
is 'the same version can be deployed again' "$IMAGE_PREFIX-api:$two" "$(running api)"
deploy rollback
is 'rollback returns to the version before' "$IMAGE_PREFIX-api:$one $IMAGE_PREFIX-web:$one" "$(running api) $(running web)"
refused 'không có bản trước' rollback

(flock 9; sleep 5) 9>"$MEETDIBS_DIR/lock" &
sleep 1
refused 'đang có một lần triển khai khác' api $two
is 'two deployments at once: the second changes nothing' "$IMAGE_PREFIX-api:$one" "$(running api)"
wait

id=$(production ps -q api)
docker run --rm --privileged --pid=host "$1" node -e "process.kill($(docker inspect -f '{{.State.Pid}}' "$id"), 'SIGKILL')"
for _ in $(seq 30); do
  [ "$(docker inspect -f '{{.RestartCount}} {{.State.Health.Status}}' "$id")" = '1 healthy' ] && break
  sleep 1
done
is 'an API that dies starts again' '1 healthy' "$(docker inspect -f '{{.RestartCount}} {{.State.Health.Status}}' "$id")"
