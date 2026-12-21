# CLAUDE.md — ManQI

ManQI is a self-hosted CMMS (maintenance management system): assets, work orders, preventive maintenance, spare parts, an offline-capable technician PWA, and MQTT/REST sensor ingestion with rules. It is maintained by **one developer with a coding agent**, so simplicity beats cleverness every time.

## Source of truth (read before working)

| Doc | Use it for |
|---|---|
| `docs/IMPLEMENTATION_PLAN.md` | **What to do next.** Work on the first unchecked task of the current milestone. Tick it when done. |
| `docs/PRD.md` | Requirements (IDs like `WO-03`, `IOT-05`) and acceptance criteria. |
| `docs/ARCHITECTURE.md` | How to build: stack, layout, PostgreSQL conventions, API conventions, sync, IoT, jobs. **Binding.** |
| `docs/DECISIONS.md` | Resolved product/architecture choices. `Proposed` = implement as written; `Open` = stop and ask. |

Read only the sections relevant to the current task, but always read ARCHITECTURE §6 (database rules) before touching SQL or migrations.

## Non-negotiable rules

1. **One process, few parts.** Never add a service, container, queue, cache, ORM or framework. Never add an npm dependency that is not in ARCHITECTURE §3. If one seems necessary, stop, propose it as a new entry in DECISIONS.md, and ask. ManQI is MIT-licensed: any proposed dependency (including transitive ones) must be MIT, ISC, BSD, 0BSD, Apache-2.0 or BlueOak-1.0.0, or MPL-2.0 if used unmodified. Never GPL, LGPL, AGPL, SSPL or BUSL.
2. **PostgreSQL only, used well.** PostgreSQL 18+ is the only database (DECISIONS A-19). Access it through Kysely; follow ARCHITECTURE §6. In particular:
   - ids are `uuid`, generated in the app as UUIDv7 (offline clients create final ids);
   - `timestamptz` for instants (`*_at`), `date` for days (`*_on`), `numeric(14,3)` for quantities, `jsonb` for structured data, `boolean` for flags;
   - enumerations are `text` + `CHECK`, never `CREATE TYPE … AS ENUM`;
   - always parameterized SQL (`sql` tag), never string concatenation;
   - business records are archived (`archived_at`), never hard-deleted;
   - timestamps written by code come from `ctx.now`; business rules stay in TypeScript, aggregation may use SQL;
   - no PostgreSQL extensions without a DECISIONS entry.
3. **Authorization on the server.** Every route calls `authorize()` and every list query filters by the user's sites. A UI that hides a button is not a security control.
4. **Audit and idempotency.** Business mutations write `audit_events` in the same transaction. Create/command endpoints accept `op_id`, and retries must not duplicate anything.
5. **Business rules are pure functions in `src/shared/domain/`.** They take no I/O and no `Date.now()`; time is passed in. They are shared by server and offline client and need 100% test coverage.
6. **Don't invent product behavior.** If the PRD/DECISIONS don't answer a question, add an `Open` item to DECISIONS.md and ask the user instead of guessing.
7. **Stay in scope.** Do only the current task. No drive-by refactors, renames or "improvements" in unrelated files.

## Code conventions

- TypeScript strict. Node 26 runs `.ts` directly (type stripping), so:
  - no `enum` or `namespace` (use `as const` objects + union types);
  - no constructor parameter properties and no decorators;
  - use `import type` for types and the `.ts` extension in relative imports.
- Server module = `routes.ts` (validate with shared zod schema → `authorize` → call service) + `service.ts` (Kysely + domain functions). There are no classes, DI, repositories or controllers.
- API: `/api/v1`, `snake_case` JSON, errors `{ error: { code, message, details } }` with codes from `src/shared/errors.ts`.
- UI strings go through `t('key')`. Dates and numbers use `Intl`, shown in the site's time zone.
- Prefer boring, explicit code. A 20-line function beats a generic abstraction used once.
- Format and lint with Biome. Don't hand-format.

## Commands

(Created in milestone M1. Keep this list accurate when scripts change.)

| Command | What it does |
|---|---|
| `npm run dev` | Server (watch) + Vite dev server on http://localhost:5173; needs `docker compose up -d postgres` |
| `npm run check` | Biome + `tsc --noEmit` + unit tests with coverage + integration tests on PostgreSQL. **Must pass before any task is done.** |
| `npm test` | Unit tests only (fast loop; colocated `src/**/*.test.ts`) |
| `npm run test:int` | Integration tests only (`tests/integration/`; needs `docker compose up -d postgres`) |
| `npm run test:e2e` | Playwright: builds the SPA, starts ManQI on a fresh `manqi_e2e` database (needs PostgreSQL; browsers once via `npx playwright install chromium webkit`) |
| `npm run test:restore` | Backup/restore check (`scripts/restore-check.ts`, PLT-02): seeds an instance, exports it as an automatic backup and as plain SQL, restores both into empty databases, compares row counts, sequences and file checksums, then smoke tests each restored instance (needs PostgreSQL and the PostgreSQL 18 client tools: `pg_dump`, `psql`, `pg_restore`) |
| `npm run test:load -- [--phase reference,ingest,burst,saturation] [--duration 600] [--warmup 120] [--keep] [--leave-running]` | Load test of the reference workload (`scripts/load.ts`, DECISIONS B-104): generates the invented reference data into `manqi_load` in its own containers (`compose.load.yaml`, ManQI 1 CPU / 1 GB, PostgreSQL 1 CPU / 3 GB), runs the phases and writes p50/p95/p99 against B-12 to `data/load/`. Needs Docker; about an hour with the defaults; `--keep` reuses the generated data |
| `npm run test:install -- [--native --admin-url postgres://…] [--source …] [--ref …] [--keep]` | Clean-install timing test (`scripts/install-check.ts`, PRD NFR-08, DECISIONS B-109): clones ManQI into an empty folder, installs it as `docs/OPERATIONS.md` says (Docker Compose with a build without cache in its own `manqi-install` project, or natively with `npm ci` on an empty npm cache and a database created through `--admin-url`), completes `/setup` in Chromium and times each step to the dashboard; fails at 10 minutes. Removes everything afterwards unless `--keep` |
| `npm run licenses [-- --check]` | License compliance (`scripts/licenses.ts`, DECISIONS B-17, B-111): checks the license of every package a release ships (production `node_modules`, and what Vite bundles into the SPA and service worker) against the allowed list, and writes `THIRD_PARTY_NOTICES` with their texts; `--check` (CI) fails if a license is not allowed or the file is out of date. **Run it and commit the file after any dependency change** |
| `npm run typecheck` | `tsc --noEmit` only |
| `npm run lint` / `npm run format` | Biome check / Biome check with fixes applied |
| `npm run simulate -- --url … --key mq_… --assets PUMP-03:pressure,temperature [--mqtt mqtt://…] [--interval 60] [--count 0]` | Sample sensor publisher (`scripts/simulate-sensors.ts`): readings with a daily wave, alternately over REST and MQTT; the assets and sensors must exist in ManQI |
| `npm run icons` | Redraw the PWA icons in `public/icons/` from `src/web/assets/brand/manqi.svg` (Playwright Chromium); commit the PNGs |
| `npm run build:web` | Build the SPA and the service worker (`sw.js`, `vite.sw.config.ts`) into `dist/web` (served by `npm start`) |
| `npm start` | Run the server (`node src/server/main.ts`, reads `.env` if present) |
| `npm run manqi -- <cmd>` | CLI: `migrate`, `create-admin`, `seed`, `backup` (M14) |
| `npm run seed` | Load the invented demo plant (2 sites, lookups, asset types, assets); only into an installation without assets (`manqi seed`) |
| `npm run seed -- --with-activity` | Demo plant plus demo users of every role (one shared password, printed once), work orders, requests, PM, parts, sensors and rules (DECISIONS B-113); only into an installation without work orders |
| `sudo bash deploy/install-ubuntu.sh [--ref latest\|<branch/tag>] [--public-url …] [--tls-cert manqi.p7b] [--no-demo] [--no-backup] [--data-dir /data]` | One-script install on an Ubuntu server: Docker, clone, `.env`, port check, containers, demo data; installs `manqi-upgrade` (B-113, OPERATIONS *Install on Ubuntu with one script*) |
| `sudo manqi-upgrade [--ref …]` | On a server installed with the script: backup, newest release (or the remembered `--ref`), rebuild, restart; logged in `install-history.log` |
| `sudo manqi-cert request` / `install FILE` / `status` | On a server installed with the script: HTTPS certificate from the organization's own CA (`deploy/manqi-cert.sh`, B-113 point 7): key and request, check and install the `.p7b`/`.pfx` with automatic rollback, expiry date (OPERATIONS *HTTPS with your own certificate authority*) |

Start the database once per session with `docker compose up -d postgres`. Docker setup guides: `docs/dev/docker-on-windows.md`, `docs/dev/docker-on-linux.md`. For manual single sign-on tests, a development-only Keycloak: `docker compose -f compose.keycloak.yaml up -d` (`docs/dev/oidc-keycloak.md`).

## Workflow for each task

1. Identify the task in IMPLEMENTATION_PLAN.md and the PRD IDs and decisions it references. Re-read them.
2. If anything is ambiguous or `Open`, ask before coding.
3. Write or extend tests first for domain rules and API behavior. Cover the happy path, validation error, permission denial, foreign-site denial and idempotent retry.
4. Implement the smallest change that passes.
5. Run `npm run check` (PostgreSQL must be running). If the database isn't available, say so explicitly in your summary instead of claiming the task is done.
6. Update docs in the same change: ARCHITECTURE/DECISIONS if a design detail was settled, `.env.example` for new config, OPERATIONS/guides for user-visible behavior.
7. Tick the task in IMPLEMENTATION_PLAN.md. Summarize what changed, what was tested, and anything that needs human review.

## Definition of done

- Acceptance criteria of the referenced PRD IDs are met and covered by tests.
- `npm run check` passes. Domain coverage is 100%. No skipped or weakened tests.
- Migrations follow ARCHITECTURE §6 and have run against PostgreSQL in the integration tests.
- Server-side authorization and site filtering are in place and tested with direct API calls.
- Audit events are written for business mutations.
- No new dependency outside the budget. No secrets or real personal data in code, tests or fixtures.
- Docs and the plan checkbox are updated.

## Changes that always need explicit human review

Flag these in your summary: authentication/sessions/permissions, offline sync, migrations, IoT rule evaluation, file upload handling, backups/restore, anything that deletes data.

## Commits

- Commit only when the user asks. Every commit is signed off (`git commit -s`) per the DCO policy in DECISIONS B-17.
- ManQI is an independent open-source project. Never put an organization's real data (asset lists, names, plant layouts, screenshots of real installations) in the repository; demo data is invented.

## Don't

- Don't edit a migration that may already have been applied. Add a new one.
- Don't use `Date.now()` / `new Date()` inside services or domain code. Use the injected `ctx.now`.
- Don't mock the database in integration tests.
- Don't log passwords, session ids, API keys or raw telemetry payloads.
- Don't commit `.env`, `data/`, or generated `dist/`.
