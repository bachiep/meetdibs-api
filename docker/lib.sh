# What the scripts for the server share. Read by them, never run.
# shellcheck shell=sh disable=SC2034
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
dir=${MEETDIBS_DIR:?the folder with .env}

say() { echo "== $*"; }
stop() { echo "LỖI: $*" >&2; exit 1; }

[ -f "$dir/.env" ] || stop "không có $dir/.env"
touch "$dir/current"

compose() { # state file, arguments
  state=$1; shift
  docker compose --env-file "$dir/.env" --env-file "$state" -f "$root/compose.production.yaml" "$@"
}
setting() { sed -n "s/^$1=//p" "${2:-$dir/.env}"; } # name, optional file

# Deploying, saving and restoring never run at the same time.
lock() { # seconds to wait
  exec 9>"$dir/lock"
  flock -w "$1" 9
}

# Tells the outside that something went well, or adds /fail and says what is wrong. The text leaves
# the machine: no data, names or addresses in it.
ping() { # setting with the address, optional /fail, optional text
  address=$(setting "$1")
  [ -z "$address" ] || curl -fsS -m 10 --retry 3 -o /dev/null --data-raw "${3:-}" "$address${2:-}" ||
    echo "LỖI: không báo được ra ngoài ($1)" >&2
}
