#!/bin/sh
# Runs once, on an empty data directory. The owner changes the schema; the app only reads and writes rows.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_password="$OWNER_PASSWORD" -v app_password="$APP_PASSWORD" <<'SQL'
CREATE ROLE meetdibs_owner LOGIN PASSWORD :'owner_password';
CREATE ROLE meetdibs_app LOGIN PASSWORD :'app_password';
CREATE DATABASE meetdibs OWNER meetdibs_owner;
REVOKE ALL ON DATABASE meetdibs FROM PUBLIC;
GRANT CONNECT ON DATABASE meetdibs TO meetdibs_app;
SQL
