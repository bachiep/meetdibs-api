#!/bin/sh
# Checks a running system from the outside, the way a browser reaches it.
set -eu
url=$1

expect() { # name, expected text, actual text
  case $3 in
    *"$2"*) echo "ok   $1" ;;
    *) echo "FAIL $1: expected '$2' in: $3"; exit 1 ;;
  esac
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
login() {
  curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $url" "$@" \
    -d '{"email":"nobody@example.test","password":"not a real password"}' "$url/api/v1/auth/login"
}

expect 'web page' 'id="root"' "$(curl -s "$url/")"
expect 'deep link opens the web page' 'id="root"' "$(curl -s "$url/users")"
expect 'missing file is not the web page' 404 "$(status "$url/assets/none.js")"
expect 'health check is private' 404 "$(status "$url/health/ready")"
expect 'API needs a sign-in' UNAUTHENTICATED "$(curl -s "$url/api/v1/auth/me")"
expect 'API reads the database' 'Email hoặc mật khẩu không đúng' "$(login)"
page=$(curl -sI "$url/")
api=$(curl -s -D - -o /dev/null "$url/api/v1/auth/me")
expect 'security headers on the page' 'Content-Security-Policy' "$page"
expect 'security headers on the API' 'Content-Security-Policy' "$api"
expect 'API answers are not stored' 'no-store' "$api"
for i in 2 3 4 5; do login -H "X-Forwarded-For: 1.1.1.$i" >/dev/null; done
expect 'a made-up address does not avoid the limit' RATE_LIMITED "$(login -H 'X-Forwarded-For: 1.1.1.6')"
