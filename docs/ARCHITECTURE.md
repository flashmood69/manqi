# ManQI Architecture

| Field | Value |
|---|---|
| Status | Approved for implementation (confirmed 2026-11-14) |
| Version | 1.0 |
| Last updated | 2026-11-14 |
| Governs | All code in this repository. Deviations require an entry in [DECISIONS.md](DECISIONS.md). |
| Related | [PRD.md](PRD.md) (what), [DECISIONS.md](DECISIONS.md) (why), [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) (order) |

## 1. Design Goals

ManQI will be maintained by a small team. Every design choice favors, in this order:

1. **Few moving parts.** One application process. One database. No cache server, queue, object store or separate worker.
2. **One database, used well.** PostgreSQL only (DECISIONS A-19). The code uses PostgreSQL features directly instead of a lowest common denominator, and there is exactly one engine to develop, test and operate.
3. **One language.** TypeScript everywhere: server, browser, shared domain rules, tests, migrations and tooling scripts.
4. **Boring, readable code.** Plain functions, explicit SQL through a query builder, no decorators, no dependency-injection container, no code generation.
5. **Correctness where it matters.** Authorization, audit, idempotency and offline synchronization are designed explicitly and tested hard.

Explicit non-goal: horizontal scaling. **ManQI runs as exactly one process per installation.** This single constraint is what allows the in-process scheduler, MQTT broker, real-time events and rate limiting without extra infrastructure. The target is small-to-mid organizations (see the reference workload in §14).

## 2. Runtime Components

```mermaid
flowchart LR
    subgraph Clients
      PWA[Browser / installed PWA]
      DEV[Sensors and gateways]
      EXT[Optional external MQTT broker]
    end
    subgraph APP["manqi process (Node.js 26)"]
      HTTP[HTTP API + static SPA<br/>Fastify]
      SSE[Real-time events<br/>Server-Sent Events]
      MQ[MQTT broker<br/>Aedes, embedded]
      JOBS[Scheduler<br/>in-process ticks]
      FS[File store<br/>local directory]
    end
    DB[(PostgreSQL 18+)]
    PWA -->|HTTPS JSON, files| HTTP
    PWA -->|SSE| SSE
    DEV -->|HTTPS ingest| HTTP
    DEV -->|MQTT| MQ
    EXT -.->|subscribe| APP
    APP --> DB
    FS --> DATA[(MANQI_DATA_DIR)]
```

| Component | What it is |
|---|---|
| `manqi` process | One Node.js 26 LTS process serving the API, the built SPA, SSE, the embedded MQTT broker and the scheduler. |
| Database | PostgreSQL 18+: the `postgres` container from `compose.yaml`, or an existing PostgreSQL server. |
| Data directory | `MANQI_DATA_DIR` holds uploaded files and the automatic daily database backups. |
| TLS | Built-in HTTPS (certificate files in config) **or** an existing reverse proxy (IIS, nginx, Caddy, Traefik). |

Minimum install is **one process, one PostgreSQL database and one directory**. With Docker, `docker compose up -d` starts the app and PostgreSQL together.

## 3. Technology Stack and Dependency Budget

New runtime dependencies are not allowed without a DECISIONS.md entry. ManQI is MIT-licensed (DECISIONS B-17). Every library must therefore have a compatible license: MIT, ISC, BSD-2/3-Clause, 0BSD, Apache-2.0 or BlueOak-1.0.0 (DECISIONS A-21), or MPL-2.0 if used unmodified. GPL-family, SSPL, BUSL and other non-OSI licenses are not allowed.

### 3.1 Server runtime dependencies

| Package | Purpose |
|---|---|
| `fastify`, `@fastify/static`, `@fastify/cookie`, `@fastify/multipart`, `@fastify/rate-limit` | HTTP server, SPA hosting, session cookie, uploads, rate limits. |
| `zod` | Validation schemas shared by server and browser. |
| `kysely` | Type-safe SQL query builder and migrations (PostgreSQL dialect). |
| `pg` | PostgreSQL driver and connection pool. |
| `aedes` | Embedded MQTT broker. |
| `mqtt` | Client used when connecting to an external broker. |
| `web-push` | Web Push (VAPID) notifications. |
| `qrcode` | QR code generation (SVG/PNG) for asset labels. |
| `pdfmake` | Server-side PDF report generation. |
| `luxon` | Time-zone-aware calendar math (site time zones, PM recurrence, DST). |
| `openid-client` | OIDC single sign-on (P1; added only when that milestone starts). |

Not used, on purpose: an ORM, NestJS, Express, Socket.io, Redis, BullMQ, MinIO/S3 SDK, Passport, JWT libraries, `uuid`, CSV libraries, `dotenv` (Node 26 has `--env-file`), `tsx`/`ts-node` (Node 26 runs TypeScript directly by type stripping), PostgreSQL extensions (core PostgreSQL only, so managed PostgreSQL services work too).

**System tool:** `pg_dump` from the PostgreSQL 18 client tools, used by the backup job (§6.4). The Docker image includes it; native installs get it with PostgreSQL.

### 3.2 Browser dependencies

| Package | Purpose |
|---|---|
| `react`, `react-dom`, `react-router` | UI and client routing (SPA, library mode). |
| `@tanstack/react-query` | Server data fetching and caching for online screens. |
| `idb` | Small IndexedDB wrapper for the offline store and outbox. |
| `tailwindcss` + shadcn/ui components (copied into `src/web/components/ui`, with their standard deps `radix-ui`, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`) | Styling and accessible primitives. |
| `recharts` | Trend charts (sensor history, KPI trends). |
| `barcode-detector` | `BarcodeDetector` ponyfill for in-app QR scanning on browsers without native support (iOS); its WebAssembly decoder is served from `/assets/` (DECISIONS B-78). |
| `luxon`, `zod` | Shared with server. |

No global state library: React state + TanStack Query + the offline store are enough.

### 3.3 Development tooling

TypeScript (strict), Vite (+ `@vitejs/plugin-react`, `@tailwindcss/vite`; no `vite-plugin-pwa`, DECISIONS B-69: the service worker is built by a second Vite build, `vite.sw.config.ts`, which also compiles the app-shell cache list into it, B-76), Vitest (+ coverage-v8, Testing Library, jsdom), Playwright (+ `@axe-core/playwright`, with `axe-core` pinned, DECISIONS B-80), `fake-indexeddb` (IndexedDB for the offline store's unit tests under Vitest, DECISIONS B-82), Biome (formatting and linting, replacing ESLint and Prettier).

### 3.4 TypeScript execution model

- Server code is executed directly by Node 26 (`node src/server/main.ts`) using built-in type stripping. **No server build step.**
- `tsconfig.json`: `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`, `module: nodenext`. Consequences: no `enum`, no `namespace`, no constructor parameter properties, relative imports include the `.ts` extension, type-only imports use `import type`.
- The browser app is built by Vite (`index.html` at the repository root, code in `src/web/`) into `dist/web`, which the server serves (`src/server/http/web.ts`): hashed files under `/assets/` with a one-year immutable cache, `index.html` with `no-cache`, and `index.html` for every other GET that accepts HTML outside `/api` and `/health`, so client-side routes survive a reload. If `dist/web` is missing, page requests get a 404 that says to run `npm run build:web`.
- Development: `npm run dev` (`scripts/dev.ts`) loads `.env`, runs the server with `node --watch` and the Vite dev server on port 5173, which forwards `/api` and `/health` to `MANQI_PORT`.
- `npm run typecheck` (`tsc --noEmit`) is the type gate for both.

## 4. Repository Layout

A single npm package. No monorepo tooling.

```text
manqi/
├── CLAUDE.md                  agent instructions
├── README.md                  install & run (written in M1)
├── package.json  tsconfig.json  biome.json  vite.config.ts  playwright.config.ts
├── index.html  components.json   Vite entry page, shadcn/ui settings
├── scripts/                   dev runner (`npm run dev`), PWA icons (`npm run icons`), other tooling
├── public/                    copied as-is into dist/web: manifest.webmanifest, icons/ (generated, committed)
├── Dockerfile  compose.yaml  .env.example
├── deploy/                    systemd unit, Windows service (WinSW) config, reverse-proxy examples
├── docs/                      PRD, ARCHITECTURE, DECISIONS, IMPLEMENTATION_PLAN, contracts
├── src/
│   ├── shared/                imported by BOTH server and browser; no Node or DOM APIs
│   │   ├── domain/            pure business rules (state machine, permissions, PM recurrence,
│   │   │                      rule evaluation, KPI math, completion validation) — 100% coverage
│   │   ├── schemas/           zod schemas = API request/response contracts
│   │   ├── ids.ts             UUIDv7 generator
│   │   ├── csv.ts             RFC 4180 parse/stringify
│   │   └── i18n/              t() helper + en.json
│   ├── server/
│   │   ├── main.ts            starts everything
│   │   ├── config.ts          env parsing (zod) → typed config
│   │   ├── app.ts             builds the Fastify instance (used by main and by tests)
│   │   ├── cli.ts             `manqi <command>`: migrate, create-admin, backup
│   │   ├── db/                pool + type parsers, Kysely schema types, small SQL helpers,
│   │   │   └── migrations/    error mapping, migrations
│   │   ├── http/              auth hook, error handler, route helpers, SSE hub
│   │   ├── jobs/              scheduler + job definitions
│   │   ├── mqtt/              embedded broker / external client adapter
│   │   ├── files/             file store (local directory)
│   │   └── modules/           one folder per feature (see §5)
│   └── web/
│       ├── main.tsx  router.tsx  sw.ts (service worker)
│       ├── assets/brand/      ManQI logo masters (manqi.svg, manqi.png): app logo, favicon, PWA icons
│       ├── components/ui/     shadcn components
│       ├── lib/               api client, auth context, formatting
│       ├── offline/           IndexedDB store, outbox, sync engine
│       └── features/          one folder per feature, mirroring server modules
└── tests/
    ├── integration/           Vitest + app.inject() against a real PostgreSQL
    └── e2e/                   Playwright
```

## 5. Server Module Pattern

Each feature lives in `src/server/modules/<feature>/` with at most three files:

| File | Responsibility |
|---|---|
| `routes.ts` | Fastify route registration. Parses input with shared zod schemas, calls `authorize()`, calls the service, returns DTOs. No SQL. |
| `service.ts` | Use cases. Uses Kysely directly, opens transactions, calls pure functions in `src/shared/domain`, writes audit events (which also publish the real-time events, §13). |
| `queries.ts` (optional) | Larger read queries (lists, reports) when `service.ts` grows past ~400 lines. |

Two layers only (routes → service). No repository classes, no controllers, no DI. Services are plain exported functions that receive a context such as `{ db, user, now, files }`. Tests pass a real `db` and a fixed `now`.

Shared server helpers: `authorize(request, action, resource?)` (`src/server/http/authorize.ts`; 401 signed out, 403 not allowed) and `siteScope(user)` (null for admins, else the user's site ids, for list queries); `audit(trx, { now, actor }, event)` (`src/server/audit.ts`) writes one `audit_events` row in the caller's transaction, with `changedFields(before, after)` giving the `{ field: { from, to } }` details of `*.update` events. Archive and restore are `POST /<things>/:id/archive` and `/restore`; repeating one changes nothing and writes no second audit event.

Feature modules: `auth`, `users`, `sites`, `settings`, `lookups`, `assets`, `requests`, `workorders`, `pm`, `inventory`, `files`, `notifications`, `sync`, `iot` (sensors, ingest, rules, alerts), `reports`, `audit`, `admin` (system info, backup status).

## 6. Database (PostgreSQL)

ManQI supports exactly one database engine: **PostgreSQL 18+** (DECISIONS A-19, B-14). All access goes through Kysely with its PostgreSQL dialect and the `pg` pool. Use PostgreSQL's features directly. The conventions below keep the schema consistent and the code testable; they are not portability workarounds.

### 6.1 Column conventions

| Use for | PostgreSQL type | Value in TypeScript | Notes |
|---|---|---|---|
| Primary and foreign keys | `uuid` | `string` | **UUIDv7 generated by the application** (`newId()` in `src/shared/ids.ts`, RFC 9562 with a 12-bit counter, so ids from one process are strictly increasing even within a millisecond), so offline clients can create records with their final id. Server-only tables may use `DEFAULT uuidv7()` (built into PostgreSQL 18). |
| Text of any length | `text` | `string` | No `varchar(n)`. Length limits live in zod schemas, plus a `CHECK` where the database must enforce them. |
| Codes and emails | `text` + unique index | `string` | Normalized before writing: codes upper-case, emails lower-case. |
| Instants | `timestamptz`, named `*_at` | `Date` in server code, UTC ISO string in the API | |
| Calendar dates | `date`, named `*_on` | `string` `YYYY-MM-DD` | Parsed as a string, never as a `Date`, to avoid time-zone shifts. |
| Flags | `boolean`, named `is_*` | `boolean` | Prefer a nullable `*_at` timestamp when *when* matters (`disabled_at`, `revoked_at`, `acknowledged_at`). |
| Enumerations | `text` + `CHECK (col IN (…))` | string union from `src/shared` | No `CREATE TYPE … AS ENUM`: changing an enum type is awkward, while a `CHECK` is replaced in one migration. |
| Quantities | `numeric(14,3)` | `number` | Exact arithmetic for stock. |
| Measurements | `double precision` | `number` | Sensor values, rollups. |
| Integers | `integer`; `bigint` only for counters that can exceed 2³¹ | `number` | |
| Structured data | `jsonb` | parsed object, validated with zod on write | May be queried with JSON operators when useful. Anything filtered or sorted often becomes a real column. |

`db/connection.ts` sets the `pg` type parsers on ManQI's pool (not globally): `int8` → number, `numeric` → number, `date` → string. An `int8` value outside JavaScript's safe integer range (±2⁵³−1) makes the query fail instead of silently losing precision. Array types (`int8[]`, `numeric[]`, `date[]`) keep the `pg` defaults; avoid selecting them, or convert them explicitly.

`db/errors.ts` recognizes constraint violations by SQLSTATE (`isUniqueViolation` 23505, `isForeignKeyViolation` 23503, `isCheckViolation` 23514), optionally for one named constraint, so services can turn them into API errors.

### 6.2 Query rules

| Rule | Reason |
|---|---|
| Timestamps written by application code come from the injected `ctx.now`, not from SQL `now()`. Column defaults like `DEFAULT now()` are only a safety net. | Deterministic tests and one notion of "now" per request. |
| Values are always parameters. The Kysely `sql` tag is fine anywhere in services; string concatenation of SQL is never allowed. | SQL injection. |
| `RETURNING` and `INSERT … ON CONFLICT` are welcome. Idempotency uses unique constraints with `ON CONFLICT DO NOTHING` (e.g. on `op_id`). | Simple, atomic idempotency. |
| Every list has a deterministic `ORDER BY` ending in `id`, plus `LIMIT/OFFSET`. | Stable paging. |
| Free-text search: `ILIKE` with `likeContains(term)` from `db/sql.ts`, which escapes `%`, `_` and `\`. Indexes for search (e.g. `pg_trgm`) only if measurements require them, with a DECISIONS entry. | Correct wildcards; no extension by default. |
| Business records are never hard-deleted (`archived_at` instead). `ON DELETE CASCADE` only for rows that are owned by their parent and may be deleted with it (sessions, push subscriptions). | History and audit stay intact. |
| Concurrency: an optimistic `version` column on user-edited records (`UPDATE … WHERE id = $1 AND version = $2`; 0 rows → `409 VERSION_CONFLICT`). Relative updates for stock (`SET on_hand = on_hand - $1`). `SELECT … FOR UPDATE` is allowed inside short transactions when a read-then-write cannot be expressed as one statement. | No lost updates. |
| Human-readable numbers (`WO-000123`) come from a PostgreSQL **sequence**. Gaps after rolled-back transactions are acceptable. | Simplest correct numbering. |
| Report and rollup queries may use SQL date functions (`date_trunc`, `AT TIME ZONE <site tz>`). **Business rules** (state machine, PM recurrence, rule evaluation, completion checks) stay in TypeScript in `src/shared/domain`. | Aggregation belongs in SQL; rules must be shared with the offline client and fully unit-tested. |
| Avoid reserved words as identifiers (`user`, `order`, `group` → `user_id`, `sort_order`, `group_name`). | Readable raw SQL without quoting. |

### 6.3 Connection

`MANQI_DATABASE_URL` (`postgres://user:password@host:5432/manqi`, with `?sslmode=require` for remote servers). The `pg` pool has max 10 connections. ManQI needs one database and a role that owns it. No superuser rights or extensions are required, so managed PostgreSQL services (Azure, AWS, Google Cloud) are expected to work. They are untested and therefore best effort (B-14).

### 6.4 Migrations, backups and export

- **Migrations:** Kysely `Migrator`, files `src/server/db/migrations/NNNN_short_name.ts`. Use the schema builder, and the `sql` tag for PostgreSQL-specific DDL (`CHECK`, partial indexes, sequences). Forward-only (no `down`); recovery is restoring a backup. A released migration is never edited; fixes are new migrations. Every migration is registered in `migrations/index.ts` (an explicit list, checked by a unit test against the folder). All pending migrations run in one transaction; Kysely's `kysely_migration_lock` table prevents two processes from migrating at once. Migrations run automatically at start-up (`MANQI_AUTO_MIGRATE=true`, the default) right after a pre-migration backup (M14), or with `manqi migrate`. With `MANQI_AUTO_MIGRATE=false`, start-up stops if migrations are pending and asks for `manqi migrate`.
- **Types:** `src/server/db/schema.ts` holds the hand-written Kysely `Database` interface, kept in sync with the migrations. Integration tests against a real PostgreSQL catch mismatches.
- **Automatic backups:** the `backup.daily` job (§12) and `manqi backup` run `pg_dump --format=custom` into `MANQI_DATA_DIR/backups`, keeping the last `backup.keep` (default 7). `pg_dump` must be the same major version as the server, or newer. The path is configurable (`MANQI_PG_DUMP`). If it is missing, `/health/ready` and the admin page report it. Restore uses `pg_restore` (documented in `docs/OPERATIONS.md`, M14). Copy `MANQI_DATA_DIR` (files + backups) off-host.
- **Open-format export:** every list and report exports CSV and JSON (B-10). A full instance is exported with `pg_dump --format=plain` (SQL text) plus the files directory.

## 7. Data Model

Conceptual tables for release 1. Every business table has `id`, `created_at`, `updated_at`. Site-owned tables have `site_id`. Mutable records edited by several users have `version`. The final column list is written in the migrations (`0001_platform`, `0002_identity`, …) and kept in `schema.ts`.

| Area | Tables |
|---|---|
| Organization & access | `sites` (code, name, IANA `time_zone`, portal settings `is_portal_enabled`, `is_portal_without_qr`, `portal_pin_hash` (scrypt; migration `0007_site_portal`, DECISIONS B-45), `archived_at`), `users` (email, name, `role` = admin/manager/technician/requester, password hash, `is_password_temporary`, `disabled_at`), `user_sites`, `sessions` (SHA-256 `token_hash`, `last_seen_at`, `expires_at`; deleted on logout/expiry, cascade with their user), `api_keys` (name, 8-character `[a-z0-9]` prefix, SHA-256 `key_hash`, `created_by`, `revoked_at`, `last_used_at`), `api_key_sites` (site scope, DECISIONS A-23), `settings` (`setting_key`, `setting_value` JSON) |
| Configuration | `lookups` (`category` = criticality/failure_problem/failure_cause/failure_remedy/labor_category/unit/work_category, code unique per category even when archived, label, `sort_order`, `archived_at`) — one global table, no `site_id` (DECISIONS A-24) |
| Assets | `asset_types` (global; `code` unique per B-31, name, `field_defs` JSON array, `default_work_category_id` → a `work_category` lookup, `version`, `archived_at`), `assets` (site, `parent_id` in the same site — composite foreign key `(parent_id, site_id)`, `kind` = location/equipment/component, `type_id`, `code` unique in the installation per B-31, name, `status` = operational/degraded/down/decommissioned, `criticality_id` → a `criticality` lookup, `custom_fields` JSON object, `search_text`, `version`, `archived_at`) — migration `0005_assets` |
| Work | `work_requests` (site, `number` from sequence `work_request_number_seq` shown as `RQ-000123`, `asset_id` in the same site — composite foreign key `(asset_id, site_id)`, `category_id` → a `work_category` lookup, description, `source` = portal/app, `requested_by` (app only), `reporter_name`/`reporter_contact` (portal), `status_token_hash` (portal only: SHA-256 of the status-link token), `status` = new/converted/rejected, `decided_by`/`decided_at`, `reject_reason`, `version`), `request_routes` (site × work category × user, primary key of all three, DECISIONS B-30), `work_orders` (site, `number` from sequence `work_order_number_seq` shown as `WO-000123`, `asset_id` in the same site, `category_id`, `request_id` unique, `kind` = corrective/preventive, `title`, `description`, `priority` = critical/high/medium/low (default medium), `status` per B-02, `hold_reason` = parts/access/other set exactly when `on_hold`, B-03 planning fields `assignee_id`, `planned_start_on`, `due_on`, `estimated_minutes`, `created_by` (null for system-generated work), `failure_problem_id`/`failure_cause_id`/`failure_remedy_id` (lookups of those categories; corrective work only, set when completing; migration `0010_failure_codes`, DECISIONS B-52), `parent_wo_id` (follow-up of a closed WO of the same site — composite foreign key `(parent_wo_id, site_id)`; migration `0011_parent_wo`, DECISIONS B-53), `version`), `wo_checklist_items` (`wo_id`, `sort_order`, label, `is_required`), `wo_events` (append-only: `event_type` = status_change/note/photo/labor/checklist_result, `from_status`, `to_status`, `hold_reason`, `body` = reason or note text, `file_id` (photos only, unique: a file is attached once; migration `0008_wo_photos`, DECISIONS B-49), `minutes` 1–1440 and optional `labor_category_id` (labor), `checklist_item_id` of the same WO, `result` = ok/not_ok/n_a/value and `value` (checklist results; a step's current result is its latest; migration `0009_labor_checklist_results`, DECISIONS B-50), `user_id`, `occurred_at`, `op_id`; parts consumed or returned are not `wo_events`: they are `stock_movements` rows with the WO's `wo_id`, which the timeline reads, DECISIONS B-61) — migration `0006_work` (DECISIONS B-38). Who completed and verified a WO, and when, are not columns: they are its latest `wo_events` changes to `completed` and `verified` (B-41, B-53), which reports also read (B-18 MTTR needs the in-progress and on-hold times from the timeline anyway). PM work carries `pm_schedule_id`, `pm_template_id` and `due_key` (see PM below). An asset's maintenance history (`GET /assets/:id/history`, DECISIONS B-54) is one `UNION ALL` read over its work orders, their milestone `wo_events` and its `asset.status`/lifecycle audit events; migration `0012_wo_asset_idx` indexes `work_orders.asset_id` for it. |
| PM | `pm_templates` (global like asset types: `name` unique, archived included, and the title of generated work; `description`; `checklist` JSON array of `{ label, is_required }` steps copied into `wo_checklist_items`; `estimated_minutes`; `version`, `archived_at`), `pm_schedules` (site, `asset_id` in the same site — composite foreign key `(asset_id, site_id)`, `template_id`, `trigger_type` = calendar (meter columns and type in M13), `recurrence` = fixed/floating, `interval_count` > 0, `interval_unit` = days/weeks/months, `anchor_on`, `next_due_on`, `lead_days`, `priority`, `assignee_id`, `version`, `archived_at`). Schedules are edited through `/api/v1/pm-schedules`, which never takes `next_due_on` from clients (B-59). Generated work orders carry `pm_schedule_id` (same site — composite foreign key), `pm_template_id` and `due_key` (the due date `YYYY-MM-DD` for calendar PM), all three or none and only on preventive work, unique `(pm_schedule_id, due_key)` — migration `0013_pm` (DECISIONS B-55) |
| Inventory | `parts` (global like asset types: `code` unique in the installation, archived included, in the asset-code format; `name`; `unit_id` → a `unit` lookup; `search_text`; `version`, `archived_at`), `part_stock` (one row per part × site, B-15: `on_hand` and `reorder_point` `numeric(14,3)`, a null reorder point = no threshold, `low_since` = start of the current low-stock crossing, `notified_low_since` = the crossing the low-stock job last handled (migration `0015_low_stock`, DECISIONS B-64), `version`; no lower bound on `on_hand`, `inventory.allow_negative` decides), `asset_parts` (asset × part link, deleted when unlinked; a WO's informational required parts are its asset's links, B-03), `stock_movements` (append-only ledger: `movement_type` = receive/adjust/consume/return, signed `quantity` — negative only for consume, any non-zero for adjust — `reason` exactly for adjust, `wo_id` of the same site exactly for consume and return, `user_id`, `occurred_at`, unique `op_id`; foreign key `(part_id, site_id)` → `part_stock`) — migration `0014_inventory` (DECISIONS B-61). Every movement inserts its ledger row and applies the same `quantity` to `on_hand` with a relative update in one transaction, so `on_hand` = sum of the part's ledger in that site; the same transaction keeps `low_since` (DECISIONS B-63). |
| IoT | `sensors` (site, `asset_id` in the same site — composite foreign key `(asset_id, site_id)`, `sensor_key` lower-case `[a-z0-9][a-z0-9_-]{0,31}` unique per asset with archived rows included, `unit` free text 1–16 characters, `kind` = gauge/counter, `last_value` + `last_at` = newest in-order reading (both or neither), `rollup_from` = rollups stale from this instant (migration `0020_rollup_pending`, DECISIONS B-92), `op_id`, `version`, `archived_at`), `readings` (`sensor_id`, `at`, `value` finite `double precision`; primary key `(sensor_id, at)`, no other columns; BRIN index on `at` for the rollup and retention jobs), `reading_rollups` (`sensor_id`, `period` = hour/day, `bucket_at` = bucket start, `min`, `max`, `sum`, `count` > 0; primary key `(sensor_id, period, bucket_at)`) — migration `0019_telemetry` (DECISIONS B-88); `rules` (site, `sensor_id` in the same site — composite foreign key `(sensor_id, site_id)`, fixed at creation, `name` 1–200 characters, `operator` = `>`/`>=`/`<`/`<=`, finite `threshold`, `duration_s` 0–604,800, `hysteresis` ≥ 0, `action` = alert/alert_wo, `wo_priority` exactly for alert_wo, optional `pm_template_id` only with alert_wo, `is_active`, evaluation state `state` = normal/pending/firing, `pending_since` exactly when pending, `evaluated_at` = last evaluated reading, `op_id`, `version`, `archived_at`), `alerts` (site, `rule_id` in the same site, `fired_at` + `value` of the reading that entered firing, `cleared_at`, `acknowledged_at` + `acknowledged_by` both or neither, `wo_id` in the same site; at most one uncleared alert per rule), `work_orders.alert_id` (unique, same site; the alert that created a rule-generated WO, which has no creator and no PM schedule) — migration `0021_rules` (DECISIONS B-94) |
| Platform | `files` (owner, path, mime, size, sha256), `notifications` (recipient `user_id`, `site_id`, `kind` = wo_assigned/wo_critical/alert_fired/request_submitted/request_recategorized/low_stock/sync_rejected, `entity_type` = work_order/work_request/part/alert + `entity_id` = the record it opens, `params` JSON object = the values of its message, `created_at`, `read_at`, `pushed_at` = handled by the push sender; migrations `0016_notifications`, `0017_push`, DECISIONS B-67, B-68), `push_subscriptions` (`user_id`, `session_id` deleted with its session, unique `endpoint`, `p256dh`, `auth`), `push_mutes` (user × muted kind), `audit_events`, `sync_ops` (one row per processed offline op: `op_id` primary key, `user_id`, `op_type`, `wo_id` (null exactly for `create_request`), `result` = applied/rejected, `error` jsonb exactly when rejected, `client_created_at`, `processed_at`; migration `0018_sync_ops`, DECISIONS B-81), `job_state` |

Asset hierarchy is a single self-referencing `assets` tree (`kind` distinguishes locations such as building/floor from equipment and components). Site is the root scope, not an asset.

## 8. HTTP API Conventions

- Base path `/api/v1`. JSON in and out. Field names `snake_case` (they match columns and the export format).
- Request and response bodies are defined once as zod schemas in `src/shared/schemas` and used by both sides.
- Errors: HTTP status + `{ "error": { "code": "WO_INVALID_TRANSITION", "message": "…", "details": {…} } }`. Codes are stable `UPPER_SNAKE` strings listed in `src/shared/errors.ts`. Each code has one HTTP status (`ERROR_STATUS`). Services throw `AppError(code, message, details?)`; the error handler (`src/server/http/errors.ts`) also maps zod errors to `400 VALIDATION_FAILED` (`details.issues`: `path`, `message`), Fastify's client errors to `BAD_REQUEST`, `PAYLOAD_TOO_LARGE` or `UNSUPPORTED_MEDIA_TYPE`, unknown routes to `404 NOT_FOUND`, and anything else to `500 INTERNAL_ERROR` with a generic message (the error itself is only logged).
- Lists: `?limit=50&offset=0&sort=-created_at&q=…` → `{ "items": [], "total": 123 }`.
- Optimistic concurrency: mutating requests on versioned records send `version`. A mismatch returns `409 VERSION_CONFLICT` with the current record.
- Idempotency: create/command endpoints accept an `op_id` (UUID). Repeats return the original result. Offline sync relies on this. Records created from admin screens store it in a nullable unique `op_id` column (migration `0003_op_ids`: `sites`, `lookups`, `users`) and insert with `ON CONFLICT (op_id) DO NOTHING`, then read the existing row.
- Time: all instants in and out are UTC ISO strings. The browser renders them in the site time zone.

## 9. Security

- **Authentication:** email + password. Passwords hashed with Node `crypto.scrypt` (N=2^15, r=8, p=1, 16-byte salt, 64-byte key), stored as `scrypt$N$r$p$<salt base64>$<key base64>` so the parameters can be raised later; verification reads them from the hash (bounded: N ≤ 2^17, r and p ≤ 16) and compares in constant time. An unknown email is checked against a dummy hash, and unknown email, wrong password and disabled account all answer `401 INVALID_CREDENTIALS` with one message. Opaque random session id (32 bytes, base64url) in the `manqi_session` cookie: `HttpOnly; SameSite=Lax; Path=/`, `Max-Age` 14 days, and `Secure` whenever `MANQI_PUBLIC_URL` is `https` (plain-http `localhost` development cannot store Secure cookies in every browser; production is HTTPS, §14). Only the session id's SHA-256 is stored. 14-day sliding expiry: the expiry moves (and the cookie is re-sent) when the session was last refreshed more than 5 minutes ago. Logout deletes the row; a session is rejected once expired, deleted, or when its user is disabled. Long sessions are deliberate: technicians must stay signed in offline. **Opening without a connection (DECISIONS B-86):** when `GET /auth/me` gets no answer at all (a network error, not an HTTP error) and the device holds a work package of a user who may work offline (`sync.use`), pulled within the last 14 days (the longest a session lasts), the app opens as that stored user in offline mode: the technician screens work from the store, online screens show their load errors, no live events are opened; when the browser is back online `/auth/me` is asked again (same user: online mode; `401`: the sign-in page, the device's data kept for that user). A sign-out without a connection wipes the device at once and remembers (`localStorage` `manqi.logout_pending`) to end the server session at the next start or before the next sign-in. Endpoints: `POST /api/v1/auth/login`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` (`src/server/modules/auth`, hook in `src/server/http/auth.ts`, which also sets `request.now` from the injected clock).
- **CSRF:** SameSite cookie, plus mutating `/api` requests (POST, PUT, PATCH, DELETE) must carry an `Origin` equal to the request's own `Host` (which also covers the Vite dev proxy) or to the origin of `MANQI_PUBLIC_URL`; otherwise `403 FORBIDDEN`. A request without `Origin` is accepted only if it carries no session cookie (devices and scripts). Bodies must be `application/json`, except the raw file body of `PUT /api/v1/files/:id`, whose parser exists only for that route (DECISIONS B-47): Fastify's `text/plain` parser is removed, so such requests get `415`.
- **Browser sign-in:** `/login` and `/setup` are outside the app shell. Every other route is wrapped in `RequireSession` (`src/web/session.tsx`), which asks `GET /api/v1/auth/me` and redirects signed-out users to `/login?next=<path>`; `useSession()` gives the shell the user and `signOut()` (`POST /api/v1/auth/logout`, then `/login`). After sign-in the page goes to `next` only when `safeNext()` (`src/web/lib/redirect.ts`) accepts it as a same-site path (not `//host`, `/host`, control characters, a full URL or `/login`), otherwise to `/`: no open redirect. `/login` forwards to `/setup` while setup is needed, and an already signed-in user straight on. This only routes the UI; the server checks every request. The browser runs zod `jitless` (`src/web/zod-config.ts`, imported first by `main.tsx`): otherwise zod probes `new Function` when a schema is created, which the CSP refuses.
- **Authorization:** one function `authorize(user, action, resource?)` built on the permission matrix in `src/shared/domain/permissions.ts`. Every route calls it, and every service query that lists records filters by `user_sites` (Admin is global). Site isolation is tested with direct API calls. The matrix is data (`PERMISSIONS`: one entry per action such as `assets.manage` or `work_orders.execute`, each global or per site, with a rule per non-admin role: never / allow / own / assigned / corrective). `can(user, action, resource?, settings?)` is pure: Admin is always allowed; for a site action with a resource, `resource.site_id` must be one of the user's sites (null or missing is denied); without a resource it answers whether the role may act on *some* records (for menus and list routes, whose queries filter by site). The two matrix settings are `wo.technician_create_corrective` (default on) and `wo.technician_execute_any` (default off). Five actions are not rows of PRD §13 but exist so that every route calls `authorize()`: `sites.view` (every role; the list is limited to the user's sites), `lookups.view` (every role; global vocabulary for pickers), `events.subscribe` (every role; the real-time stream, §13), `notifications.view_own` (every role; their own notifications, §13) and `sync.use` (Admins, Managers, Technicians; offline sync, §10). The browser hides navigation entries with `visibleSections()` (`src/web/navigation.ts`), e.g. Admin only for roles that can manage something. API keys are not users; device authorization is checked by the ingest code (§11).
- **CSV import (PLT-04, B-10, B-26):** `src/server/import/framework.ts` runs any importer: an importer declares its columns, a zod row schema, a natural key, a `lock` of the tables it touches, `plan` (database checks; create / update / unchanged per row) and `apply`. The browser reads the file and sends `{ csv, dry_run }` as JSON (route body limit 6 MB, at most 5,000 rows); no multipart. Both the dry run and the import plan inside one transaction after the lock; with any error, the import answers `422 IMPORT_INVALID` with `details.report` and writes nothing; otherwise it writes every row and its audit event (`via: import`) in that transaction. Report: `{ dry_run, applied, rows, errors: [{ row, column, message }], plan: { create, update, unchanged } }`. Importers: `POST /api/v1/sites/import` (code, name, time_zone), `POST /api/v1/parts/import` (code, name, unit) and `POST /api/v1/parts/stock/import` (site, part, reorder_point, on_hand; a different count becomes an `adjust` movement, DECISIONS B-65), `POST /api/v1/sensors/import` (asset, sensor_key, unit, kind; DECISIONS B-89), and `POST /api/v1/users/import` (email, name, role, sites as codes separated by `|`; the answer adds `passwords` of new users once, `Cache-Control: no-store`).
- **Exports (B-10, B-74):** list and report routes take `?format=csv` or `?format=json` and answer a download of the whole filtered, permission-scoped list or report (at most 10,000 rows; `sendExport()` in `src/server/http/export.ts`). JSON is `{ meta, items }` (reports may add `summary`); `meta` holds the title, period, filters (site as its code), generation time and user. Report CSVs start with `#` context rows and a blank row; list CSVs keep the header on line 1, and the Sites, Users, Assets and Parts CSV columns are exactly their import columns. Requesters export nothing. **PDF (B-16, B-75):** `?format=pdf` on the work-order list, PM compliance, MTTR, workload and asset history, and `GET /work-orders/:id/report.pdf`; pdfmake documents built in `src/server/pdf/` (at most 2,000 rows, a header with `MANQI_INSTALLATION_NAME` and the export context); pdfmake reads only its bundled fonts and never a URL, photos are read from the file store and embedded as data.
- **Audit log:** `GET /api/v1/audit-events` (`audit.view`; `src/server/modules/audit`) filters by `entity_type` + `entity_id`, `actor_id`, `action`, `site_id` and `[from, to)` (UTC instants), newest first (`occurred_at desc, id desc`), with `actor_name` (user or API key) and `site_code` joined in; `?format=csv` returns the same list as a CSV download (B-10, at most 10,000 rows). Managers are limited to events of their sites (B-24). There is no endpoint that changes audit events.
- **Bootstrap:** on an empty database, the server prints a one-time setup token to the log. `/setup` requires it to create the first admin. Alternative: `manqi create-admin`. Details (`src/server/modules/setup`): when start-up finds no users (after migrations), it generates a 24-character token (18 random bytes, base64url), keeps it in memory only (a restart issues a new one) and logs one warn line: `First-run setup: open <MANQI_PUBLIC_URL>/setup and enter the setup token <token>` — the one secret ManQI logs on purpose, worthless once a user exists. `GET /api/v1/setup` → `{ needed }` (false as soon as any user exists, e.g. one made with `manqi create-admin` while the server runs); `POST /api/v1/setup` (`op_id`, `setup_token`, `name`, `email`, `password`) compares the token in constant time (wrong → `403 FORBIDDEN`), then in one transaction takes `LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`, checks that no user exists (else `409 SETUP_COMPLETE`), creates the admin and its `user.create` audit event (actor `system`, `via: setup`), closes setup and signs the admin in (`201 { user }` + session cookie). A retry with the same `op_id` and token returns the same admin. `manqi create-admin --email <email> --name <name>` works with or without existing users (recovery when no admin can sign in): it generates a 20-character temporary password, prints it once, sets `is_password_temporary` and audits `via: cli`; an existing email is refused (`EMAIL_TAKEN`). New passwords need 12–1024 characters and have no composition rules (NIST SP 800-63B; `passwordSchema` in `src/shared/schemas/auth.ts`).
- **Password reset:** an admin sets a temporary password, and the user must change it at next login. No email server is required. Details (DECISIONS B-21, B-22; `src/server/modules/users`): Admin-only `GET/POST /api/v1/users`, `GET/PATCH /api/v1/users/:id` (`version`), `POST /api/v1/users/:id/disable`, `/enable`, `/temporary-password`. Creating a user and setting a temporary password both take a password typed by the admin (the form can generate 16 characters in the browser, `src/web/lib/password.ts`) and set `is_password_temporary`; setting one or disabling the account ends all of that user's sessions in the same transaction. Admins have no `user_sites` rows; sites must exist and not be archived. `checkAccountChange()` (`src/shared/domain/users.ts`) refuses an admin disabling themselves or changing their own role (`409 CANNOT_CHANGE_SELF`) and any change that leaves no enabled admin (`409 LAST_ADMIN`); the enabled admins are locked (`FOR UPDATE`) so two admins disabling each other at once cannot both succeed. While `is_password_temporary` is set, the authentication hook answers every API call except `GET /auth/me`, `POST /auth/logout` and `POST /auth/password` with `403 PASSWORD_CHANGE_REQUIRED`, and the browser shows `/change-password`. `POST /api/v1/auth/password` (`current_password`, `new_password`, 12+ characters and different) answers `400 WRONG_PASSWORD` for a wrong current password, clears the flag and ends the user's other sessions. Audit actions: `user.create`, `user.update` (changed fields incl. `site_ids`), `user.disable`, `user.enable`, `user.password_reset`, `user.password_change`; never a password or hash.
- **API keys (devices):** `mq_<prefix>_<secret>`; only the SHA-256 is stored, shown once at creation, scoped to sites, revocable, `last_used_at` tracked. They are also used as MQTT passwords. Details (`src/server/modules/api-keys`, DECISIONS A-23, B-25): the prefix is 8 random `[a-z0-9]` (redrawn on collision), the secret 32 random bytes in base64url (43 characters). Admin-only `GET /api/v1/api-keys` (`?include_revoked=true`), `POST /api/v1/api-keys` (`op_id`, `name`, `site_ids` ≥ 1 active site; `201 { api_key, secret }`, `Cache-Control: no-store`), `POST /api/v1/api-keys/:id/revoke` (final, idempotent); audit `api_key.create` / `api_key.revoke` with name and prefix only. `authenticateApiKey(ctx, key)` checks the format, finds the key by prefix, compares SHA-256 in constant time, refuses revoked keys and keys without an active site, returns `{ id, name, prefix, site_ids }` and writes `last_used_at` at most once a minute; REST ingest and MQTT (M12) call it. The Admin API keys page shows each key's ingest report (B-90). Migration `0004_api_key_op_id` adds `api_keys.op_id`.
- **Request portal (DECISIONS B-05, B-27, B-28):** every unauthenticated reporter path is under `/request`, `/a/*`, `/r/*`, `/api/v1/public/*` and `/assets/*`, so a reverse proxy can publish only these. QR labels carry `?k=` = first 16 characters of base64url(HMAC-SHA256(`qr.secret`, asset id)), checked in constant time; `qr.secret` is generated at first start and stored in `settings`. QR labels and status links use `MANQI_PORTAL_URL`, whose origin the CSRF check accepts for `/api/v1/public/*` only. Behind a proxy, `MANQI_TRUST_PROXY` makes the rate limits see the reporter's address. The portal API (`src/server/modules/portal`, DECISIONS B-45) answers without a session and returns only sites by name, work categories by label, assets by code and name (after the site and its PIN) and a report's public status; reports are rate limited to 5 per hour per address, lookups to 60–120 per hour. A status link carries a token derived from the report's `op_id` with `qr.secret` (so a retry gets the same link); only its SHA-256 is stored. `tests/integration/access.test.ts` checks that only `/api/v1/public/*` and the sign-in routes answer without a session.
- **Uploads:** max 10 MB, allow-list (JPEG, PNG, WebP, PDF) verified by magic bytes, stored under a generated name and served only through an authorized route with `Content-Disposition` and `X-Content-Type-Options: nosniff`. Details (DECISIONS B-47; `src/server/files/store.ts`, `src/server/modules/files`, `detectFileType()` in `src/shared/files.ts`): `PUT /api/v1/files/:id` takes the raw file with its own `Content-Type` and a client-chosen UUID; the session is checked before the body is read; the magic bytes must match the declared type (`415`); the file goes to `MANQI_DATA_DIR/files/YYYY/MM/<server uuid>` via a temporary file and rename, then its row and a `file.upload` audit event are written in one transaction. A retry with the same content returns the stored file (`200`, nothing recorded); other content or another user under the same id is `409 FILE_ID_TAKEN`. `GET /api/v1/files/:id` serves the file to its uploader while unattached, then to whoever may view its owner (`work_order` → `work_orders.view`), with `Content-Security-Policy: default-src 'none'; sandbox`; everyone else gets `404`.
- **Headers:** strict CSP (`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'`; inline styles only because Radix overlays need them, DECISIONS A-22; `'wasm-unsafe-eval'` only so the QR scanner's WebAssembly decoder can compile, no `eval` or inline script, DECISIONS B-78; the Vite build sets `assetsInlineLimit: 0` so no `data:` URIs are emitted), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` on every response (`src/server/http/security.ts`); HSTS (`max-age=31536000`) only when ManQI terminates TLS itself. `img-src blob:` shows photo previews from memory before upload (DECISIONS B-79). Later tasks that need more widen the CSP explicitly.
- **Rate limits:** login, public request portal, ingest (per key). `@fastify/rate-limit` (in-memory, single process A-02), opt-in per route. Login: 10 attempts per 15 minutes per client IP + email address, then `429 RATE_LIMITED`; per IP alone would lock out a shift behind one NAT. ManQI does not trust `X-Forwarded-For` until `MANQI_TRUST_PROXY` exists (M4, DECISIONS B-27); until then, behind a reverse proxy the IP part is the proxy's address and the email part still limits guessing per account.
- **Logs** never contain passwords, session ids, API keys or full telemetry payloads.

## 10. Offline Synchronization (technician scope only)

Only the technician module works offline. Manager and admin screens are online-only (TanStack Query).

**Offline work package.** `GET /api/v1/sync/pull` returns a complete snapshot for the signed-in technician:

- assigned work orders that are not completed (plus checklist and recent events);
- the linked assets with their parent path and last 5 work orders;
- the parts catalog and stock for the user's sites;
- lookups;
- the user's profile and permissions.

The snapshot is replaced as a whole in IndexedDB. Technician screens (*My work* `/my-work` and the execute screen `/my-work/:id`, `src/web/features/technician/`, DECISIONS B-77) always read from IndexedDB, online or not (from M11; in M10 they use the online API). A pull happens at app start, on reconnect, every 5 minutes while online, and when an SSE event touches the user's work.

**Commands, not row edits.** Every offline change is a command appended to the IndexedDB outbox: `{ op_id, type, wo_id, payload, created_at }`. Types: `start`, `hold`, `resume`, `add_note`, `log_labor`, `set_checklist_result`, `consume_part`, `attach_photo`, `complete`, `create_request`. The local snapshot is updated optimistically so the UI reflects the change at once.

**Push.** `POST /api/v1/sync/push` sends pending ops in order. Photos are uploaded first: `PUT /api/v1/files/{client_file_id}` is idempotent. The server processes each op in its own transaction and answers per op:

| Result | Meaning | Client action |
|---|---|---|
| `applied` | Done. | Remove from outbox. |
| `duplicate` | `op_id` already in `sync_ops`. | Remove from outbox. |
| `rejected` | Not allowed now, e.g. WO was cancelled, transition invalid, permission revoked. Includes the server's current WO. | Keep the op in a visible "Needs attention" list with its data (text and photos), so the technician can copy it or discard it explicitly. |

**Why there are no silent conflicts.** Notes, labor, photos, checklist results and part consumption are append-only and always merge. State transitions are validated against the server state at push time. Technicians cannot edit descriptive WO fields offline, so nothing is ever overwritten by last-writer-wins.

**Server details (DECISIONS B-81, `src/server/modules/sync`).** `GET /sync/pull` and `POST /sync/push` need `sync.use` (Admins, Managers, Technicians; Requesters `403`). The pull is built from the online read functions (work-order list, checklist, timeline, WO part movements, asset detail with `ancestors`, asset parts, parts, lookups, sites), so it never shows more than the online screens; it carries at most 500 work orders, the timeline of each in full, and the default settings the shared rules need (`Cache-Control: no-store`). A push takes 1–100 ops and the `user_id` whose changes they are (`src/shared/schemas/sync.ts`; another user's session is refused with `403 FORBIDDEN`, `details.reason = user_changed`, and nothing is recorded, B-86; a malformed envelope is `400` for the whole push and nothing is processed). An op's `payload` is the body of the online route without `op_id`, parsed with that route's schema, and the op calls that route's service function (`transitionWorkOrder`, `addNote`, `logLabor`, `setChecklistResult` with `item_id` in the payload, `recordWoPartMovement` as `consume`, `attachPhoto`, `createRequest`): no business logic is duplicated. Timeline entries and movements of an op get `occurred_at` = the device's `created_at`, clamped by `offlineOccurredAt()` (`src/shared/domain/sync.ts`) to no later than the server's time and no earlier than the WO's latest timeline entry. Each processed op is a `sync_ops` row: an `applied` op pushed again answers `duplicate`; a 4xx error of the service (or an invalid payload, paths prefixed `payload.`) is stored as `rejected` with its error, answered again unchanged without re-running, and notifies the user once in-app (`sync_rejected`, about the WO when they can still see it; B-11). A rejected op carries the server's current WO (`null` when none or no longer visible). An `op_id` stored for another user is rejected without being stored. Any other failure stops the push: the results end before that op, and the rest stay in the outbox. Services are idempotent by `op_id`, so an op done online first, or a crash between the service's commit and the `sync_ops` row, applies once.

**Offline store (DECISIONS B-82, `src/web/offline/`).** One IndexedDB database `manqi` (`idb`): a store per snapshot table (`work_orders`, `checklist_items`, `events`, `part_movements` (by `wo_id`), `assets`, `asset_parts` (key asset + part), `parts`, `lookups`), `meta` (user, sites, settings, server time, `pulled_at` and the work orders' order), `outbox` (auto-increment `seq` = queue order, unique index on `op.op_id`; each entry keeps its op, the photo's file id, its size, `queued_at` and, once the server refused it, `rejected` with the error and the server's work order) and `photos` (blobs by file id). `replaceSnapshot()` clears and writes the snapshot tables and `meta` in one transaction and never touches `outbox` or `photos`; a package stored for another user reads as none. `enqueueOp()` stores an op and its photo in one transaction (the same `op_id` is queued once); `removeOps()` removes ops with their photos; `outboxSummary()` gives the pending and rejected counts, bytes, age and the 200 MB / 24 h warnings (pure rules in `outbox-rules.ts`, 100% covered). `useWorkPackage()` is the only data source of *My work* and the execute screen: it reads the stored snapshot and replays the pending ops over it (`overlay()`), with TanStack Query `networkMode: 'always'`; the part search runs over the stored catalog (`searchParts()`). A work order not in the package opens the full page; nothing stored for the user shows "not on this device yet"; after completing, the execute screen keeps showing who completed it, because finished work leaves the package.

**Sync engine and optimistic apply (DECISIONS B-83, `src/web/offline/engine.ts`, `overlay.ts`, `queue.ts`).** The execute screen saves every change — start, hold, resume, complete, note, labor, checklist result, part use, photo — with `queueOp()`: it runs the shared rules (`checkTransition()`, `checkCompletion()`, the negative-stock rule, permissions) on the overlaid package through `applyOp()`, refuses with the server's error code (shown as online, not queued) or adds the op to the outbox, then asks the engine to sync. Queuing is serialized. The stored snapshot stays the server's: reads replay the pending (not rejected) ops in queue order (`overlay()`, pure, 100% covered), so a pull never loses an unsynced change; local entries carry the op id and time and are listed in `pending_ids` (photos shown from the device, "Waiting to sync"). A photo is resized, then stored with its `attach_photo` op in one transaction. The engine runs for users with `sync.use` (started in `RequireSession`, stopped with it); one cycle at a time: push, then pull. Push: pending ops in queue order, up to 100 per request; a photo is uploaded (`PUT /files/:id`) right before its op; an upload that may work later stops the batch there (earlier ops are pushed), one refused for good (4xx except 401/408/429, or missing on the device) marks its op rejected; `applied`/`duplicate` leave the outbox, `rejected` are marked. Triggers: start, a queued op, `online`, every 5 minutes, `work_order.changed` and `resync` events, and every settled mutation. A failed cycle (no network, 5xx, a push stopped part-way) retries after 5 s doubling to 5 minutes, reset by success or `online`; `401` stops the engine. Returning parts, the full work-order page and creating work requests stay online (B-06, B-84). *My work* and the execute screen wait for the first cycle before saying nothing is stored.

**Sync screens (DECISIONS B-85, `src/web/features/sync/`).** For users with `sync.use`, a sync indicator sits next to the notification bell (`SyncIndicator`, state from the pure `indicatorState()`): changes needing attention (count, red), offline, syncing, changes waiting (count), or everything saved; the warning style when the outbox is over 200 MB or has an op older than 24 h. It opens `/sync` (`SyncPage`): online or offline, the waiting count, the next retry, the last successful sync (`last_synced_at`), *Sync now* (`syncNow()`: resets the wait and runs a cycle), the warnings (`OutboxWarning`, also on *My work*), and *Needs attention*: each refused op with its work order, what it was in words (`opSummary()`, pure), when it was made, why it was refused (`rejectionReason()` by error code, else the server's message) and the work order's status now; *Copy* (clipboard text; a hint when the browser refuses), *Save photo* (download from the device) and *Discard* (after a confirmation, `discardOp()` removes the op and its photo from the device; the server is not told). Others are sent from `/sync` to `/`.

**Device hygiene.** Logout, or a different user signing in, wipes IndexedDB. If unsynced ops exist, the user must first confirm discarding them. Details (DECISIONS B-86, `src/web/session.tsx`, `src/web/offline/device.ts`, `device-rules.ts`): *Sign out* with changes waiting or needing attention opens a confirmation (counts, *Sync now*, *Cancel*, *Remove and sign out*); signing out deletes the whole `manqi` database (`wipeDevice()`; other tabs close their connection when asked). When a session starts, `deviceDecision()` compares the store's user with the new one: their own or empty → kept; another user's without unsent changes → wiped silently; another user's unsent changes → a blocking screen (*Remove them and continue*, or *Sign out*, which keeps them for their owner). The engine sends the outbox only when it belongs to the session's user (`mayPushFor()`), and every push names that user, which the server checks. Photos are resized client-side to ≤1600 px JPEG before queuing. A warning appears when the outbox exceeds 200 MB or ops are older than 24 h.

## 11. IoT

**Ingestion contract** (normative details, response format and rejection codes in [contracts/iot.md](contracts/iot.md), DECISIONS B-87; settings `iot.raw_retention_days` and `iot.ingest_rate_per_s`):

- REST: `POST /api/v1/ingest`, header `Authorization: Bearer <api key>`.
  Body: `{ "asset": "PUMP-03", "at": "2026-11-14T10:00:00Z", "readings": { "pressure": 4.2 } }` or an array of such objects (max 500 readings, 256 KB). `at` is optional (server time if absent).
- MQTT: topic `<prefix>/<ASSET-CODE>/<sensor_key>` with a numeric payload or `{ "v": 4.2, "at": "…" }`; or topic `<prefix>/<ASSET-CODE>` with the REST JSON object. Default prefix `manqi`.
- Embedded broker (default): Aedes on `MANQI_MQTT_PORT` (1883), or with TLS only on `MANQI_MQTTS_PORT` (8883) when certificates are configured (DECISIONS B-91; `src/server/mqtt/broker.ts`). Clients authenticate with username = API key prefix and password = API key. Publishing is allowed only under `<prefix>/` for assets in the key's sites.
- External broker: ManQI connects as a client with its own credentials and subscribes to `<prefix>/#`. Broker-side authentication is the operator's responsibility.
- Validation: sensors must already be configured on the asset (unknown keys are rejected and reported per key). Values must be finite numbers. `at` must not be more than 5 minutes in the future or older than the raw-retention window. Duplicate `(sensor, at)` is ignored (idempotent). Out-of-order readings are stored but do not drive rules.
- Intended rate: ManQI is a maintenance system, not a historian. Design target is ≤ 1 reading per sensor per minute on average. Gateways should down-sample.

**REST ingestion** (DECISIONS B-90): `POST /api/v1/ingest` (`src/server/modules/ingest/routes.ts`) checks, before the body is read, a session cookie (`403`), the API key (`authenticateApiKey`, `401`) and the key's rate (`429`, `Retry-After: 1`); then the body (256 KB, `ingestBodySchema`). `ingest()` (`src/server/ingest/ingest.ts`, shared with MQTT) checks each reading with the pure rules of `src/shared/domain/ingest.ts`, inserts all of them in one `INSERT … SELECT FROM unnest(…) ON CONFLICT DO NOTHING` and moves each sensor's `last_value`/`last_at` to its newest in-order reading, in one transaction (rows sorted by sensor and time, so concurrent calls lock in one order). The rate limiter (one-second windows per key) and the error report per key (`GET /api/v1/api-keys/:id/ingest-report`, Admins; last 50 rejections and counters) live in memory in `src/server/ingest/runtime.ts`, one per process (A-02), shared with MQTT. Settings `iot.raw_retention_days` and `iot.ingest_rate_per_s` use `DEFAULT_IOT_SETTINGS` until settings are read from the database.

**MQTT ingestion** (DECISIONS B-91, `src/server/mqtt/`): topics and payloads are parsed by the pure `parseTopic()`/`parsePayload()` (`src/shared/domain/mqtt.ts`) and handed to the same `ingest()` as REST by `handleMessage()`, which also applies the key's rate and writes refusals to the error report (channel `mqtt`, with the topic). The embedded broker (`broker.ts`, Aedes) signs clients in with the key prefix and the whole key, re-checks the key for every message, stores each message before acknowledging it, refuses subscriptions, ignores the retain flag and closes connections whose packets exceed 256 KB (`packet-size.ts`). The external client (`external.ts`, `mqtt`) connects as `manqi` with a persistent session, subscribes to `<prefix>/#` (QoS 1) and stores each message before it is acknowledged. `main.ts` starts the chosen mode after the HTTP server listens and stops it on shutdown.

**Sensor configuration** (DECISIONS B-89, `src/server/modules/sensors`): `GET/POST /api/v1/assets/:id/sensors`, `GET /api/v1/sensors` (all sensors of the user's sites; `?format=csv|json` has the import columns), `PATCH /api/v1/sensors/:id` (`version`; unit and kind, refused with `409 SENSOR_HAS_READINGS` once readings or rollups exist), `POST /api/v1/sensors/:id/archive|restore`, `POST /api/v1/sensors/import`, and `GET /api/v1/sensors/:id/readings?range=24h|7d|90d` (DECISIONS B-93: raw readings grouped per minute with `date_bin`, the hourly rollups of the last 168 UTC hours, or the daily rollups of the last 90 UTC days, as `{ at, min, max, avg, count }` points; `seriesWindow()` in `src/shared/domain/telemetry.ts`). The asset page's *Sensors* panel charts them with recharts, loaded lazily (`SeriesChart.tsx`), with a text summary under each chart, refreshed every minute. `sensors.view` (staff of the site) and `sensors.manage` (its Admins and Managers). The key never changes; an archived asset takes no new sensors (`409 ASSET_ARCHIVED`). Changes write `sensor.*` audit events and `sensor.changed` live events.

**Retention:** raw `readings` are accepted for `iot.raw_retention_days` (default 90) and kept 2 days longer (`retentionCutoff()`), so a late reading always finds its whole hour and day stored. The `telemetry.rollup` job computes hourly and daily rows (min, max, sum, count; UTC hours and UTC days, days built from the hours) into `reading_rollups`, which are kept forever (DECISIONS B-92).

**Rules** (pure evaluation in `src/shared/domain/rules.ts`: `stepRule()` per reading, `evaluateRule()` per batch; tables `rules`, `alerts`, DECISIONS B-94):

- Definition: sensor, operator (`>`, `>=`, `<`, `<=`), threshold, `duration_s` (0 = immediate), `hysteresis` (default 0), action (alert only, or alert + work order with priority and optional PM template), active flag.
- States: `normal → pending → firing → normal`. Each new in-order reading moves the state. `pending` starts at the first reading meeting the condition. It becomes `firing` at the first reading where the condition still holds and `at − pending_since ≥ duration_s`. Any reading not meeting the condition returns to `normal` (from `firing`, only once the value is beyond threshold ± hysteresis). Readings at or before the rule's `evaluated_at` are out of order and ignored; a batch is evaluated in time order. Boundaries and edge cases: DECISIONS B-95.
- Entering `firing` creates one alert. If configured, it also creates a work order, unless an open work order from the same rule already exists. In that case, an event is added to that work order instead. Returning to `normal` sets `cleared_at` on the alert. Acknowledgement is a separate user action.
- Evaluation runs inside the ingest transaction (`src/server/rules/evaluate.ts`, DECISIONS B-96): the in-order readings of a call drive the active rules of their sensors, locked in id order; alerts, rule-generated work orders (with `alert_id`) and their audit events commit with the readings. A repeat firing while the rule's WO is open links the new alert to it (`alerts.wo_id`); `GET /api/v1/work-orders/:id/alerts` lists a WO's alerts as its provenance.
- Alert log (DECISIONS B-98, `src/server/modules/alerts`): `GET /api/v1/alerts` (views unacknowledged / active / all, export) and `POST /api/v1/alerts/:id/acknowledge`, for staff of the site; acknowledging only records who has seen an alert. A firing notifies the site's managers and the assignee of the open rule WO it joined (`alert_fired`, B-11). Alert changes send `alert.changed` live events; the dashboard shows unacknowledged and active alerts.
- Configuration (DECISIONS B-97, `src/server/modules/rules`): `GET /api/v1/assets/:id/rules`, `POST /api/v1/sensors/:id/rules`, `PATCH /api/v1/rules/:id`, `POST /api/v1/rules/:id/archive|restore`, with `sensors.view`/`sensors.manage`; managed under each sensor on the asset page (`SensorRules.tsx`). A changed condition, deactivating or archiving a rule, or archiving its sensor, resets the rule to `normal` and clears its open alert (`src/server/rules/reset.ts`), keeping `evaluated_at`. Changes write `rule.*` audit events and `rule.changed` live events.
- Condition-based PM (PRD PM-01) is a rule whose action uses a PM template.
- Meter-based PM uses `counter` sensors (see §12).

## 12. Background Jobs

`src/server/jobs/scheduler.ts` ticks every 30 s and runs each registered job (`src/server/jobs/index.ts`) whose interval has elapsed since its last start, one after another (`job_state` stores the last run). Jobs are idempotent and safe to re-run after a crash.

- A job is `{ name, intervalMs, run({ db, now, log }) }`. `now` comes from the scheduler's injected clock (the real clock only in `main.ts`), so tests drive jobs with a fake one.
- Before running, a job is claimed with one atomic `INSERT … ON CONFLICT DO UPDATE … WHERE last_started_at <= now − interval` that also sets `last_status = 'running'`. A job therefore never runs twice, even when ticks overlap or a second process is started by mistake. A job left `running` by a crash runs again when next due.
- Afterwards `last_finished_at` and `last_status` (`succeeded` or `failed`, with `last_error` shortened to 2,000 characters) are written; the full error is logged. A failing job does not stop the others, and an error outside a job (e.g. database down) is logged and retried on the next tick.
- The scheduler starts after the HTTP server listens and stops first on shutdown, waiting for a running tick.
- M1 registered a demo job, `system.heartbeat`; M6 removed it when `pm.generate` became the first real job.

| Job | Interval | Notes |
|---|---|---|
| `pm.generate` | 1 min | Calendar and meter PM (`src/server/jobs/pm-generate.ts`, rules in `shared/domain/pm.ts`, DECISIONS B-57, B-58). One transaction per schedule with the schedule row locked; idempotent via unique `(pm_schedule_id, due_key)` on `work_orders` (`ON CONFLICT DO NOTHING`). At most one open WO per schedule. A failing schedule is logged by id and does not stop the others; the run then ends `failed`. |
| `telemetry.rollup` | 5 min | For each sensor with `rollup_from` set (lowered by ingestion to its earliest new reading, so late backlogs count too), one transaction with the sensor locked recomputes its UTC hours from the raw readings and its UTC days from those hours (`INSERT … SELECT … GROUP BY date_trunc(…, 'UTC') ON CONFLICT DO UPDATE`), then clears the mark (`src/server/jobs/telemetry.ts`, DECISIONS B-92). A failing sensor stays pending and does not stop the others. |
| `telemetry.retention` | daily | Deletes raw readings older than the retention window + 2 days, 10,000 rows per statement via the BRIN index on `at`, until none are left; readings a pending rollup still needs are kept. Rollups are kept forever. |
| `inventory.low_stock` | 15 min | Handles each crossing below the reorder point once (`src/server/jobs/low-stock.ts`, DECISIONS B-64): one `UPDATE … RETURNING` sets `notified_low_since = low_since` where they differ (`low_since` is kept by movements and reorder-point changes, B-63); archived parts and sites are skipped. Each crossing notifies the site's managers in the same transaction (DECISIONS B-70). |
| `notifications.push` | 30 s | Pushes notifications the real-time hub's wake-up missed (`src/server/push/sender.ts`, DECISIONS B-68); claims each notification once (`pushed_at`, `FOR UPDATE SKIP LOCKED`). |
| `sessions.cleanup` | daily | Expired sessions and old `sync_ops` (> 30 days). |
| `backup.daily` | daily (time configurable, default 02:00 server time) | `pg_dump --format=custom` to `MANQI_DATA_DIR/backups`, keeps the last `backup.keep` (default 7). Can be disabled (`backup.enabled`) when the operator backs up PostgreSQL by other means. |

## 13. Real-time and Notifications

- **SSE:** `GET /api/v1/events` (authenticated, `events.subscribe`). Events are small invalidation messages, e.g. `{ "type": "work_order.changed", "id": "…", "site_id": "…" }`, sent only to users who may view the record (its site and the view permission of its type). Clients refetch. The database remains the source of truth. A reconnecting client simply refetches, so nothing can be "missed". Details (DECISIONS B-66): `audit()` (`src/server/audit.ts`) sends `pg_notify('manqi_changes', {entity, id, site_id})` in the same statement as the audit row, so an event exists for every audited change and is delivered only when its transaction commits; the hub (`src/server/http/live-events.ts`) listens on its own connection (`manqi-events`), reconnects with backoff and then sends `resync`; the route (`src/server/modules/events/routes.ts`) sends `retry: 5000`, a comment every 25 s, re-checks its session every 60 s without moving the expiry (ending the stream after logout, expiry or disabling, adopting changed sites) and is ended in `preClose` on shutdown. The browser (`useLiveEvents()` in `src/web/lib/live-events.ts`, mounted inside `RequireSession`) invalidates the TanStack Query key prefixes of each event type (`INVALIDATES`) after collecting events for 300 ms, and every query after `resync` or a reconnect. Reverse proxies must not buffer the stream (OPERATIONS.md).
- **Notifications:** stored in `notifications` (in-app bell, always works). Details (DECISIONS B-67, `src/server/modules/notifications`): services call `notify(trx, now, { user_ids, kind, site_id, entity_type, entity_id, params })` in their transaction (one row per distinct recipient); the browser renders `t('notification.<kind>', params)`. `GET /api/v1/notifications` (`?unread=true`, paging; newest first; `{ items, total, unread }`), `POST /api/v1/notifications/:id/read` and `POST /api/v1/notifications/read-all` (those created up to the request; `{ marked }`) act on the caller's own notifications of their current sites only (others: `404`), are repeatable without `op_id` and write no audit event (personal read state). New and read notifications send a NOTIFY naming the recipient; the hub sends `notification.changed` to that user's streams only, without the user id. The bell (`NotificationBell`, next to the logo in the sidebar and the phone header) shows the unread count and opens `/notifications`; opening an entry marks it read and goes to its work order, request or part. They are also sent as Web Push when the user has subscribed. VAPID keys are generated at first start and stored in `settings`. Push details (DECISIONS B-68): `MANQI_PUSH_CONTACT` (else an https `MANQI_PUBLIC_URL`; neither: push off); `GET /api/v1/push`, `PUT /api/v1/push/subscription`, `POST /api/v1/push/unsubscribe`, `PUT /api/v1/push/mutes` (own data, no audit); subscriptions belong to their session (cascade) and only endpoints of known push services are accepted (`isPushEndpoint()`, no server-side request forgery); the sender (`src/server/push/sender.ts`) is woken by the hub when a notification commits and by the `notifications.push` job, claims each notification once and skips read, muted and hour-old ones; a `404`/`410` deletes the subscription. The service worker (`src/web/sw.ts` → `/sw.js`, registered at every start) shows the push and opens its page on click, and caches the app shell (DECISIONS B-76: built files only, never `/api`; page loads network first with the cached `index.html` as fallback; one cache per release, older ones deleted); *Push on this device* on `/notifications` turns push on or off and mutes event types. Who gets what is DECISIONS B-70 (`src/shared/domain/notifications.ts`; written in the transaction of the change, never to the actor; "site managers" are the site's enabled Managers, not Admins). Events: work assigned to you; work escalated to Critical; alert fired (site managers); low stock (site managers); request submitted (users routed for its site and category, else site managers, DECISIONS B-30). On iOS, Web Push requires the PWA to be installed on the home screen (iOS 16.4+). This limitation is documented, and the in-app list is the fallback. Email is not in release 1.

## 14. Deployment

One artifact, two ways to run it:

| Mode | How |
|---|---|
| Docker | `compose.yaml` with two services: `manqi` (volume for `/data`) and `postgres` (`postgres:18`, volume mounted at `/var/lib/postgresql`, port published on `127.0.0.1` only). `docker compose up -d` gives a working instance. Developers start only the database with `docker compose up -d postgres`. The `Dockerfile` builds the SPA in a build stage; the runtime image is `node:26-slim` plus `postgresql-client-18` from the PGDG apt repository (for `pg_dump`), runs as the unprivileged `node` user, and has a `/health` container health check. |
| Native (Linux) | PostgreSQL 18 (distribution or PGDG packages) + Node 26 + `npm ci --omit=dev` + `npm run build:web`. Run `node src/server/main.ts` under the provided **systemd** unit (`deploy/manqi.service`: user `manqi`, settings in `/etc/manqi/manqi.env`, only `/var/lib/manqi` writable). |
| Native (Windows Server) | PostgreSQL 18 (official Windows installer, on the same machine or an existing server) + Node 26. Run as a Windows service with the provided **WinSW** XML (`deploy/manqi-winsw.xml`). IIS may be used as the TLS reverse proxy (response buffering off for `/api/v1/events`). |

Configuration is environment variables only (`.env.example` documents all of them). Everything else is in the `settings` table and editable by admins. `src/server/config.ts` validates them at start-up: empty values count as unset; the TLS certificate and key must be set together; `MANQI_MQTT_URL` (`mqtt://`, `mqtts://`, `ws://` or `wss://`) is required in `external` mode; any problem stops start-up with one message listing all of them.

| Variable | Default | Meaning |
|---|---|---|
| `MANQI_DATABASE_URL` | — (required) | `postgres://user:password@host:5432/manqi` (add `?sslmode=require` for remote servers) |
| `MANQI_DATA_DIR` | `./data` | Uploaded files and database backups |
| `MANQI_PG_DUMP` | `pg_dump` (from `PATH`) | Path to `pg_dump` used by backups |
| `MANQI_PORT` | `3000` | HTTP(S) port |
| `MANQI_PUBLIC_URL` | `http://localhost:<MANQI_PORT>`, with a start-up warning (DECISIONS A-20) | Base URL used in QR codes, push messages, OIDC. Set it on every real installation. |
| `MANQI_PORTAL_URL` | `MANQI_PUBLIC_URL` | Base URL printed in QR labels and requester status links, when the request portal is published at another address (DECISIONS B-27). Added in M4. |
| `MANQI_TRUST_PROXY` | — (trust none) | Comma-separated IP addresses/CIDRs of reverse proxies whose `X-Forwarded-For` is trusted (Fastify `trustProxy`), so rate limits see the client address (DECISIONS B-27). Added in M4. |
| `MANQI_INSTALLATION_NAME` | `ManQI` | The installation's name in the header of PDF reports (DECISIONS B-16, B-75); 1–80 characters. Added in M9. |
| `MANQI_TLS_CERT_FILE`, `MANQI_TLS_KEY_FILE` | — | Enable built-in HTTPS (and MQTT over TLS) |
| `MANQI_MQTT_MODE` | `embedded` | `embedded` \| `external` \| `off` |
| `MANQI_MQTT_PORT` | `1883` | Embedded broker port (plain MQTT; not opened when TLS is configured) |
| `MANQI_MQTTS_PORT` | `8883` | Embedded broker port with TLS, used instead of `MANQI_MQTT_PORT` when `MANQI_TLS_CERT_FILE`/`MANQI_TLS_KEY_FILE` are set (DECISIONS B-91) |
| `MANQI_MQTT_URL`, `MANQI_MQTT_USERNAME`, `MANQI_MQTT_PASSWORD` | — | External broker connection |
| `MANQI_MQTT_TOPIC_PREFIX` | `manqi` | Topic root |
| `MANQI_AUTO_MIGRATE` | `true` | Run migrations at start-up. When `false`, start-up refuses to continue while migrations are pending. |
| `MANQI_LOG_LEVEL` | `info` | Pino log level |

Development and test only (also in `.env.example`): `MANQI_TEST_DATABASE_URL` (server where integration tests create their databases; default the local compose `postgres`), and `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `MANQI_POSTGRES_HOST_PORT`, `MANQI_HOST_PORT`, `MANQI_MQTT_HOST_PORT`, which configure the compose services and are not read by the app. In Docker the app's `MANQI_DATABASE_URL` is built from the `POSTGRES_*` values in `compose.yaml`.

HTTPS is required in production. Service workers, camera access and Web Push need a secure context (localhost is exempt for development).

**Health:** `GET /health` (liveness) and `GET /health/ready` (database ping, MQTT state, free space in data dir, scheduler last tick). Both are public, so readiness answers only `{ "status": "ready" | "not_ready", "checks": { "<name>": { "status": "ok" | "error", … } } }` with HTTP 200 or 503; failure details go to the log. The database check times out after 2 s. Free space (`data_dir.free_bytes`) is reported only: low space never makes the instance "not ready", only a missing or unreadable data directory does. Likewise `scheduler.last_tick_at` is reported only, because a long job (e.g. the nightly backup) delays ticks; the scheduler check fails only if it has never ticked, i.e. it is not running. `mqtt` is ok while the embedded broker listens or the external client is connected, and always ok with `MANQI_MQTT_MODE=off` (DECISIONS B-91). Each check is added by the task that builds its part (database, data directory and scheduler in M1; MQTT in M12). Health requests are logged only at `warn` and above.

**Logs** are JSON lines on stdout (Pino, through Fastify), one line per request start and completion. Credentials are redacted (`authorization`, `cookie`, `set-cookie` headers and `password`, `secret`, `token`, `api_key` fields). Only an invalid configuration, detected before the logger exists, is reported as plain text on stderr. The server listens on `0.0.0.0:MANQI_PORT` and shuts down cleanly on SIGINT/SIGTERM.

**Reference workload (sizing baseline, to be validated in M16):** 5 sites, 100 users (25 concurrent), 20,000 assets, 200,000 work orders, 300 sensors at 1 reading/min, with ManQI and PostgreSQL on one host of 2 vCPU / 4 GB RAM / 40 GB disk.

**Backups:** automatic daily `pg_dump` (§6.4, §12) into `MANQI_DATA_DIR/backups`. Operators copy `MANQI_DATA_DIR` (files + backups) off-host. Installations on an existing PostgreSQL server may use that server's own backup regime instead, plus a copy of `MANQI_DATA_DIR/files`.

## 15. Testing Strategy

| Level | Tool | Scope | Gate |
|---|---|---|---|
| Unit | Vitest | `src/shared/**` (domain rules, schemas, csv, ids) and the offline store and sync engine `src/web/offline/**` (fake-indexeddb, DECISIONS B-82) | **100% lines/branches/functions/statements** for `src/shared/domain/**` and `src/web/offline/**` |
| Integration | Vitest + `app.inject()` | Every route: happy path, validation error, permission denial, cross-site denial, idempotent repeat | Runs against a real PostgreSQL 18: locally `docker compose up -d postgres`, in CI a `postgres:18` service container. Must pass. |
| Contract | Vitest, real HTTP and MQTT clients | `docs/contracts/iot.md` (`tests/integration/iot-contract.test.ts`): the contract's own JSON and MQTT examples are read from the document and sent to ManQI, and every rejection code is sent through REST and MQTT, which must answer with the same code. Changing an example without changing ManQI (or the reverse) fails the run. | Must pass |
| Component | Vitest + Testing Library | Non-trivial UI logic (offline outbox, forms) | Changed logic covered |
| End-to-end | Playwright on PostgreSQL: desktop Chromium, Chromium at phone size (Pixel 7) and WebKit at phone size (iPhone 15) | Critical journeys per milestone, offline mode via `context.setOffline`, axe accessibility scan on key screens (WCAG 2.2 AA, `tests/e2e/a11y.ts`), phone-size layout checks and the MOB-07 timed run (`tests/e2e/mobile.spec.ts`, DECISIONS B-80) | Must pass in CI |

Test database isolation: the Vitest global setup (`tests/helpers/globalSetup.ts`) migrates a template database once per run (`manqi_test_template`), and stops the run with a clear message if PostgreSQL is not reachable. Each test file then gets its own copy with `CREATE DATABASE … TEMPLATE manqi_test_template`, which takes milliseconds, and drops it afterwards. Tests in different files never share data. The test server is `MANQI_TEST_DATABASE_URL` (default: the local compose `postgres`).

Helpers in `tests/helpers/`: `createTestApp()` (the app from `buildApp()` on a migrated copy with a temporary data directory; `close()` removes both; `liveEvents` shortens the event stream's timers; tests of the stream itself listen on a real port, `tests/integration/live-events.test.ts`), `createMigratedDatabase()`, and `createFreshDatabase()` (an empty database, for testing migrations and start-up).

End-to-end sign-in: a Playwright `setup` project (`tests/e2e/auth.setup.ts`) upserts the e2e accounts (`tests/e2e/users.ts`, invented) directly in `manqi_e2e`, signs in through the API and saves the cookie to `tests/e2e/.auth/admin.json` (git-ignored); every browser project depends on it and starts signed in. Sign-in tests start signed out and use one account per project, so parallel projects never share a login rate-limit bucket.

End-to-end runs: `npm run test:e2e` builds the SPA and starts the real server (`scripts/e2e-server.ts`) on port 3210 against a `manqi_e2e` database that is recreated on every run. Browsers are installed once with `npx playwright install chromium webkit`. Playwright's WebKit build for Windows needs system libraries that are not normally present, so the WebKit project runs only on Linux, macOS and in CI.

CI (`.github/workflows/ci.yml`, GitHub Actions, on pushes to `main` and on pull requests): job `check` runs inside the official Playwright image (`mcr.microsoft.com/playwright:v<version>-noble`, which already holds the browsers and their system libraries, so nothing is downloaded through apt; a step fails when its version differs from `@playwright/test`, so both are upgraded together) and runs `npm ci` and `npm run check` against a `postgres:18` service container (credentials as in `.env.example`, reached as `postgres:5432` through `MANQI_TEST_DATABASE_URL`), then `npm run test:e2e` in all three projects (WebKit included); the Playwright report is uploaded when it fails. Job `security` scans the whole git history for secrets with gitleaks (official container image, findings redacted) and runs `npm audit --omit=dev --audit-level=high`.

**Offline scenarios** (M11, `tests/e2e/offline.spec.ts`, `tests/e2e/device.spec.ts`, with `context.setOffline`): work completed while offline reaches the server once, in order; a work order cancelled while the technician is offline makes the queued change rejected and visible under *Needs attention*; a push whose answer is lost is sent again and answered `duplicate`, recorded once; unsent work (a note and a photo) survives reloading the app without a connection (service worker allowed) and syncs once; the app opens from the device when reloaded offline; sign-out with an unsent change wipes the device after a confirmation; another technician on the same browser never sends the first one's changes. Each checks the server's timeline (or the outbox, for rejected and kept changes), so no scenario loses a note or a photo. Most contexts block the service worker, because `page.route()` does not see a worker-controlled page's requests in WebKit (`tests/e2e/fieldwork.ts`); the reload scenarios allow it.

**Access net** (`tests/integration/access.test.ts`): `ACCESS` lists every `/api` route with the roles allowed to call it (or `public`). The test collects the app's real routes (`createTestApp({ onRoute })`) and fails if the two lists differ, so **every new route must be added to `ACCESS`**. Routes that answer with a never-ending stream (`STREAMS`: the event stream) are called with `payloadAsStream` and closed once the status is known. It then calls each route signed out, as every role, with revoked / expired / disabled-user / unknown sessions and with a temporary password, checks that site-scoped lists and exports never show another site, and that every mutating route writes exactly one audit event — by the caller, at the request time, about the record it changed (which must exist) and with that record's site (`recordSite()`; null for site-less records such as users, lookups and unattached files). A final assertion fails when a mutating route in `ACCESS` has no such check, unless `AUDITED_ELSEWHERE` names the test file that covers it (setup, the public portal) or says why it changes nothing (the portal asset search).

Rules: integration tests never mock the database. Time is injected (`ctx.now`), never read from `Date.now()` inside services or domain code. Test data is built with small factory functions in `tests/factories.ts` (one per table, valid defaults, `overrides` for what the test cares about).
