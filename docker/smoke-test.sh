#!/bin/sh
# Checks a running API from the outside. What Nginx adds is checked in meetdibs-web.
set -eu
url=$1
origin=$2 # must match APP_URL of the running API

expect() { # name, expected text, actual text
  case $3 in
    *"$2"*) echo "ok   $1" ;;
    *) echo "FAIL $1: expected '$2' in: $3"; exit 1 ;;
  esac
}
login() {
  curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $origin" \
    -d '{"email":"nobody@example.test","password":"not a real password"}' "$url/api/v1/auth/login"
}

expect 'ready' 200 "$(curl -s -o /dev/null -w '%{http_code}' "$url/health/ready")"
expect 'API needs a sign-in' UNAUTHENTICATED "$(curl -s "$url/api/v1/auth/me")"
expect 'API reads the database' 'Email hoặc mật khẩu không đúng' "$(login)"
for i in 2 3 4 5; do login >/dev/null; done
expect 'repeated failures are limited' RATE_LIMITED "$(login)"
