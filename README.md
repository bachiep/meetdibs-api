# MeetDibs API

MeetDibs helps teams book meeting rooms and equipment without conflicts. It releases rooms automatically when nobody checks in. This repository contains the backend, database migrations and operations scripts. The [web application](https://github.com/bachiep/meetdibs-web) lives in a separate repository.

## Capabilities

- Find available rooms by capacity and equipment. PostgreSQL exclusion constraints prevent overlapping reservations.
- Book rooms and equipment, reschedule or cancel meetings, and transfer organizer responsibilities.
- Invite attendees, record responses and send email with calendar attachments.
- Check in and out using QR codes and release rooms after no-shows.
- Isolate company data, invite employees by email and assign administrator, booker and attendee roles.

Live room status updates, a booking assistant and reporting are still planned.

## Run locally

Install Docker. Copy `.env.example` to `.env` and replace all `change-me` values. Use alphanumeric database passwords because they appear in connection URLs.

```sh
docker compose up -d --build --wait
docker compose exec api node dist/cli/create-admin.js
```

The API listens on [localhost:3000](http://localhost:3000). The second command prompts for the company and its owner. Run it once for the initial setup. Start the web repository separately to access [localhost:8080](http://localhost:8080).

| Administrative task | Command |
|---|---|
| Add a user | `docker compose exec api node dist/cli/create-user.js` |
| Reset a forgotten password or recover an account locked after 100 consecutive failures | `docker compose exec api node dist/cli/reset-password.js` |
| Load sample rooms, users and meetings outside production | `docker compose exec api node dist/cli/seed.js` |

The seed command refuses to run with `NODE_ENV=production`. The sample companies are Sao Mai (`admin@meetdibs.test`) and Bến Xanh (`admin@benxanh.test`). The account `nv02@meetdibs.test` belongs to both. See `src/seed/seed.ts` for the shared sample password. For local development, use `npm run db:seed`.

### Development

Use Node.js 24 (24.7 or later in the 24.x series). If the Docker API is running, stop it with `docker compose stop api` to free port 3000.

```sh
npm ci
npm run db:up         # start only the database
npm run db:migrate
npm run dev
```

### Checks

```sh
npm run db:test:up    # isolated test database on memory-backed storage
npm test
npm run lint
npm run typecheck
npm run db:types:check
```

After changing the schema, regenerate types with `npm run db:types`. After changing endpoints, run `npm run openapi` and update the copy of `openapi.json` in the web repository.

### Email

Set `SMTP_URL` and `MAIL_FROM` in `.env`. If both are empty, the API runs without email delivery. Notifications are discarded and company invitations report delivery failure. Use a local mail catcher during development.

## Architecture

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| N[Reverse proxy]
  N --> F[React and Vite web application]
  N --> B[NestJS API]
  B --> D[(PostgreSQL 18)]
  B --> M[SMTP service]
```

NestJS provides dependency injection and shares TypeScript with the client. React and Vite serve the interactive application without server-side rendering. PostgreSQL 18 enforces booking constraints and queues email for delivery after commit. SMTP configuration determines the provider.

```text
src/
  main.ts, app.ts   Startup and module wiring
  platform/         Configuration, database, HTTP, errors and health checks
  identity/         Sessions, companies, users, roles and role audit history
  catalog/          Rooms, equipment, instructions and rules
  booking/          Availability, bookings, calendars and resource status
  notification/     Queued email delivery and retries
  cli/              Migrations, account setup, password resets, seed data and OpenAPI
  seed/             Sample data
migrations/         Append-only, sequential database migrations
test/               Tests organized by module and backed by PostgreSQL
```

- Dependencies flow from `booking` to `catalog` to `identity` to `platform`. ESLint enforces the direction through `moduleUses` in `eslint.config.js`.
- Only the owning module writes to a table. Other modules may read it or call the owner's functions to make changes.
- Company requests include `Company-Id`. Controllers receive a scoped connection via `@CompanyDb()`. PostgreSQL row-level security isolates company records.
- Controllers (`*.controller.ts`) handle requests and declare permissions. Other module files implement business rules and queries.

## Deployment

Pushes to `main` build ARM64 images tagged with the commit SHA on `ghcr.io`. Deploy the API before the web application when both change.

The server needs Docker, a checkout of this repository and a separate directory with a production `.env` based on `.env.production.example`. Set the directory and image tags before running the relevant commands.

```sh
export MEETDIBS_DIR=/path/to/production-config
docker/deploy.sh api "$API_SHA"   # back up, verify, migrate, switch image and check
docker/deploy.sh web "$WEB_SHA"
```

For initial company setup, run:

```sh
docker compose --env-file "$MEETDIBS_DIR/.env" --env-file "$MEETDIBS_DIR/current" -f compose.production.yaml exec api node dist/cli/create-admin.js
```

- A failed deployment stops and restores the previous image. Migrations remain applied, so new migrations must support the preceding application version. See the [one-time upgrade exception](#single-company-upgrade-migration-0009).
- Use `docker/deploy.sh rollback` for the preceding release or deploy a specific older commit SHA after checking schema compatibility.
- Only the web container publishes a port, bound to localhost. Host Nginx must overwrite incoming `X-Real-IP` because the API counts failed logins by client address.
- Each API deployment creates a backup. An off-site upload failure generates a warning and deployment continues.
- Test on Linux with Docker using `docker/deploy-test.sh <api-image> <web-image>`.

## Backups and recovery

`docker/backup.sh` writes database dumps to `$MEETDIBS_DIR/backups`, reads back the full dump, encrypts an off-site copy with [age](https://github.com/FiloSottile/age) and uploads it to S3-compatible storage. Install `age` on the server. Local retention is 14 days.

- Configure `BACKUP_*` and `PING_BACKUP` using `.env.production.example`. Without `BACKUP_URL`, only local backups run and no off-site success signal is sent.
- Give the server write-only storage credentials and enable a 14-day object lock to protect uploaded backups.
- Set `BACKUP_RECIPIENT` to the public key. Keep the decryption key in two locations outside the server. Losing it makes encrypted backups unreadable.

On the current host or a new host initialized with `deploy.sh api`, prepare a separate database and inspect the reported row counts before switching:

```sh
docker/restore.sh prepare "$BACKUP_FILE"   # .dump or .dump.age
docker/restore.sh switch                   # asks for confirmation and keeps the old database
```

Encrypted restores prompt for the key without saving it. Restore invalidates sessions, password reset tokens and invitations, and cancels pending email to prevent reuse. Missing migrations run automatically. If the API fails to start, the previous database is restored.

**After recovery**, reapply account locks imposed after the backup. Tell users which changes were lost and that passwords reverted to their earlier values.

Test recovery on Linux with Docker, age and Python 3 using `docker/backup-test.sh <api-image>`.

## Monitoring

Configure the `PING_*` URLs in `.env` with a monitoring service such as healthchecks.io. Alert on explicit failure or a missed signal.

| Signal | What it checks | Interval | Grace period |
|---|---|---|---|
| `PING_ALIVE` | API readiness through the public domain | 1 minute | 5 minutes |
| `PING_STATE` | Disk and memory below 80%, healthy mail queue, low HTTP 500 count and no overlapping bookings | 5 minutes | 10 minutes |
| `PING_BACKUP` | Off-site upload at 02:00 daily and on each API deployment | 1 day | 2 hours |

Install timers as root:

```sh
docker/timers.sh
systemctl daemon-reload
systemctl enable --now meetdibs-backup.timer meetdibs-alive.timer meetdibs-state.timer
```

Inspect logs with `journalctl -u 'meetdibs-*'`. Exercise failure scenarios in a test environment with `docker/watch-test.sh <api-image> <web-image>`.

## Single-company upgrade (migration 0009)

**Stop the API and back up the database first.** The preceding API cannot run against this migration. All users must sign in again.

1. Add `PLATFORM_PASSWORD` and `PLATFORM_DATABASE_URL` to `.env` using `.env.example`. Use an alphanumeric password.
2. Connect as `postgres` and replace `<password>` with the configured value.

   ```sql
   CREATE ROLE meetdibs_platform LOGIN PASSWORD '<password>';
   GRANT CONNECT ON DATABASE meetdibs TO meetdibs_platform;
   ```

3. Set `FIRST_OWNER_EMAIL` to the administrator who will own the company and run the migration. A missing or invalid owner stops the migration with an explanation and leaves the data unchanged.
4. Remove `FIRST_OWNER_EMAIL` from `.env`, restart the API and run `docker/smoke-test.sh`.

A migration failure rolls back the transaction. If a problem appears after completion, restore the backup.

See the [contribution guide](CONTRIBUTING.md).
