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
2. **Database portability.** The same build runs on SQLite, PostgreSQL or Microsoft SQL Server, selected by configuration. Data can be moved between them with a built-in tool.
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
    subgraph APP["manqi process (Node.js 24)"]
      HTTP[HTTP API + static SPA<br/>Fastify]
      SSE[Real-time events<br/>Server-Sent Events]
      MQ[MQTT broker<br/>Aedes, embedded]
      JOBS[Scheduler<br/>in-process ticks]
      FS[File store<br/>local directory]
    end
    DB[(SQLite file<br/>or PostgreSQL<br/>or SQL Server)]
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
| `manqi` process | One Node.js 24 LTS process serving the API, the built SPA, SSE, the embedded MQTT broker and the scheduler. |
| Database | SQLite (default, zero setup), PostgreSQL 18+ or SQL Server 2022+. |
| Data directory | `MANQI_DATA_DIR` holds uploaded files, the SQLite file (if used) and automatic SQLite backups. |
| TLS | Built-in HTTPS (certificate files in config) **or** an existing reverse proxy (IIS, nginx, Caddy, Traefik). |

Minimum install is **one process plus one directory** (SQLite). The PostgreSQL or SQL Server installation is the only optional second component.

## 3. Technology Stack and Dependency Budget

New runtime dependencies are not allowed without a DECISIONS.md entry. ManQI is MIT-licensed (DECISIONS B-17). Every library must therefore have a compatible license: MIT, ISC, BSD-2/3-Clause, 0BSD or Apache-2.0, or MPL-2.0 if used unmodified. GPL-family, SSPL, BUSL and other non-OSI licenses are not allowed.

### 3.1 Server runtime dependencies

| Package | Purpose |
|---|---|
| `fastify`, `@fastify/static`, `@fastify/cookie`, `@fastify/multipart`, `@fastify/rate-limit` | HTTP server, SPA hosting, session cookie, uploads, rate limits. |
| `zod` | Validation schemas shared by server and browser. |
| `kysely` | Type-safe SQL query builder, migrations, and the dialect switch. |
| `better-sqlite3` | SQLite driver. |
| `pg` | PostgreSQL driver. |
| `tedious`, `tarn` | SQL Server driver and the pool required by Kysely's MSSQL dialect. |
| `aedes` | Embedded MQTT broker. |
| `mqtt` | Client used when connecting to an external broker. |
| `web-push` | Web Push (VAPID) notifications. |
| `qrcode` | QR code generation (SVG/PNG) for asset labels. |
| `pdfmake` | Server-side PDF report generation. |
| `luxon` | Time-zone-aware calendar math (site time zones, PM recurrence, DST). |
| `openid-client` | OIDC single sign-on (P1; added only when that milestone starts). |

Not used, on purpose: an ORM, NestJS, Express, Socket.io, Redis, BullMQ, MinIO/S3 SDK, Passport, JWT libraries, `uuid`, CSV libraries, `dotenv` (Node 24 has `--env-file`), `tsx`/`ts-node` (Node 24 runs TypeScript directly by type stripping).

### 3.2 Browser dependencies

| Package | Purpose |
|---|---|
| `react`, `react-dom`, `react-router` | UI and client routing (SPA, library mode). |
| `@tanstack/react-query` | Server data fetching and caching for online screens. |
| `idb` | Small IndexedDB wrapper for the offline store and outbox. |
| `tailwindcss` + shadcn/ui components (copied into `src/web/components/ui`, with their standard deps `radix-ui`, `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`) | Styling and accessible primitives. |
| `recharts` | Trend charts (sensor history, KPI trends). |
| `barcode-detector` | `BarcodeDetector` ponyfill for in-app QR scanning on browsers without native support (iOS). |
| `luxon`, `zod` | Shared with server. |

No global state library: React state + TanStack Query + the offline store are enough.

### 3.3 Development tooling

TypeScript (strict), Vite (+ `@vitejs/plugin-react`, `vite-plugin-pwa` in `injectManifest` mode, `@tailwindcss/vite`), Vitest (+ coverage-v8, Testing Library, jsdom), Playwright (+ `@axe-core/playwright`), Biome (formatting and linting, replacing ESLint and Prettier).

### 3.4 TypeScript execution model

- Server code is executed directly by Node 24 (`node src/server/main.ts`) using built-in type stripping. **No server build step.**
- `tsconfig.json`: `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `noEmit`, `module: nodenext`. Consequences: no `enum`, no `namespace`, no constructor parameter properties, relative imports include the `.ts` extension, type-only imports use `import type`.
- The browser app is built by Vite into `dist/web`, which the server serves.
- `npm run typecheck` (`tsc --noEmit`) is the type gate for both.

## 4. Repository Layout

A single npm package. No monorepo tooling.

```text
manqi/
├── CLAUDE.md                  agent instructions
├── README.md                  install & run (written in M1)
├── package.json  tsconfig.json  biome.json  vite.config.ts  playwright.config.ts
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
│   │   ├── cli.ts             `manqi <command>`: migrate, create-admin, export, import, backup
│   │   ├── db/                dialect factory, schema types, portable column helpers,
│   │   │   └── migrations/    error mapping, pagination, chunked insert, migrations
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
    ├── integration/           Vitest + app.inject() against a real DB (all 3 dialects in CI)
    └── e2e/                   Playwright
```

## 5. Server Module Pattern

Each feature lives in `src/server/modules/<feature>/` with at most three files:

| File | Responsibility |
|---|---|
| `routes.ts` | Fastify route registration. Parses input with shared zod schemas, calls `authorize()`, calls the service, returns DTOs. No SQL. |
| `service.ts` | Use cases. Uses Kysely directly, opens transactions, calls pure functions in `src/shared/domain`, writes audit events, publishes real-time events. |
| `queries.ts` (optional) | Larger read queries (lists, reports) when `service.ts` grows past ~400 lines. |

Two layers only (routes → service). No repository classes, no controllers, no DI. Services are plain exported functions that receive a context: `{ db, user, now, events, files, log }`. Tests pass a real `db` and a fixed `now`.

Feature modules: `auth`, `users`, `sites`, `settings`, `lookups`, `assets`, `requests`, `workorders`, `pm`, `inventory`, `files`, `notifications`, `sync`, `iot` (sensors, ingest, rules, alerts), `reports`, `audit`, `admin` (export/import/backup status).

## 6. Database Portability

All database access goes through Kysely. The dialect is chosen at start-up from `MANQI_DB_CLIENT` (`sqlite` | `postgres` | `mssql`). **Every rule in this section exists because one of the three engines behaves differently.** CI runs the full integration suite on all three.

### 6.1 Type mapping (`src/server/db/columns.ts`)

Migrations never write raw type names. They use the helpers below, which emit the right type per dialect.

| Helper | Use for | SQLite | PostgreSQL | SQL Server | Value in JS |
|---|---|---|---|---|---|
| `col.id()` | Primary/foreign keys (UUIDv7 text) | `text` | `varchar(36)` | `varchar(36)` | `string` |
| `col.str(n)` | Short text, `n ≤ 200` if indexed | `text` | `varchar(n)` | `nvarchar(n)` | `string` |
| `col.text()` | Long text, never indexed | `text` | `text` | `nvarchar(max)` | `string` |
| `col.json()` | JSON documents (stored as text) | `text` | `text` | `nvarchar(max)` | `string` → parse with zod |
| `col.ts()` | Timestamps: UTC ISO-8601 `YYYY-MM-DDTHH:mm:ss.sssZ` | `text` | `char(24)` | `char(24)` | `string` |
| `col.date()` | Calendar dates `YYYY-MM-DD` | `text` | `char(10)` | `char(10)` | `string` |
| `col.int()` | Integers, counters, minutes, flags `0/1` | `integer` | `integer` | `int` | `number` |
| `col.num()` | Measurements and quantities | `real` | `double precision` | `float` | `number` |

Rules:

- **IDs** are UUIDv7 generated by the application (`src/shared/ids.ts`), never by the database. Offline clients can create records with final IDs. No `RETURNING`/`OUTPUT` is ever needed.
- **Timestamps** are fixed-width ISO strings in UTC. They sort and compare correctly as text on all engines, read the same in every driver, and are readable for administrators. **No date functions in SQL.** Date arithmetic happens in TypeScript (Luxon). Columns are named `*_at` (instants) or `*_on` (dates).
- **Booleans do not exist.** Prefer a nullable timestamp (`disabled_at`, `revoked_at`, `acknowledged_at`). If a flag is truly needed, use `col.int()` with values 0/1 and name it `is_*`.
- **Enumerations** are `col.str(30)` with values validated by zod. No DB enum types.
- **JSON** is stored as text and never queried in SQL. Anything needed in a `WHERE`, `ORDER BY` or `JOIN` is a real column.
- **Decimal types are not used.** Quantities and measurements are `col.num()` and rounded in the application (3 decimals for quantities).

### 6.2 Query rules

| Rule | Reason |
|---|---|
| Codes (asset code, part code, site code) are normalized to upper case, emails to lower case, **before** writing. | SQL Server default collation is case-insensitive; PostgreSQL and SQLite are case-sensitive. Normalizing makes uniqueness identical everywhere. |
| Free-text search uses a lower-cased `search_text` column, queried with `likeContains(term)` from `db/sql.ts` (escapes `%`, `_`, `\`). | Consistent case and wildcard behavior. |
| Lists use `paginate(query, { orderBy, limit, offset })` from `db/paginate.ts`. Every list has a deterministic `ORDER BY` ending in `id`. | SQL Server needs `ORDER BY` + `OFFSET … FETCH`; the others use `LIMIT/OFFSET`. |
| Multi-row inserts use `insertChunked()` (max 500 rows or 2,000 parameters per statement). | SQL Server allows at most 2,100 parameters per statement. |
| No upsert (`ON CONFLICT`, `MERGE`). Use insert + `isUniqueViolation(err)` from `db/errors.ts`, or update-then-insert inside a transaction. | Syntax differs on every engine. |
| No `ON DELETE CASCADE`. Business records are never hard-deleted (`archived_at` instead). Housekeeping deletes (sessions, raw telemetry) are explicit statements. | SQL Server rejects multiple cascade paths and self-referencing cascades. |
| Averages are computed as `SUM / COUNT` in TypeScript, or the column is `col.num()`. | SQL Server `AVG(int)` returns an integer. |
| Raw `sql` fragments are allowed only in `src/server/db/` and must use functions available in all three engines (`COUNT`, `SUM`, `MIN`, `MAX`, `COALESCE`, `LOWER`, `UPPER`). | Portability. |
| Concurrency: optimistic `version` column (`UPDATE … WHERE id = ? AND version = ?`, check affected rows) and relative updates (`SET on_hand = on_hand - ?`). No `SELECT … FOR UPDATE`. | Locking hints are not portable. |
| Human-readable numbers (`WO-000123`) come from a `counters` table incremented inside the same transaction. | No portable sequences. |
| Identifiers avoid reserved words (`user`, `order`, `key`, `value`, `group`, `type` → `user_id`, `sort_order`, `setting_key`, `setting_value`, `group_name`, `kind`). | Raw SQL safety; Kysely quotes, but humans and raw fragments do not. |

### 6.3 Engine-specific settings (applied in `db/connection.ts` only)

- **SQLite:** `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`. File at `MANQI_DATA_DIR/manqi.sqlite` by default.
- **PostgreSQL:** `pg` pool (max 10). `int8` (`COUNT(*)`) parsed to `number`.
- **SQL Server:** `tedious` with `encrypt` from URL, pool via `tarn` (max 10). `READ_COMMITTED_SNAPSHOT ON` is recommended in the install guide to avoid reader/writer blocking.

### 6.4 Migrations

- Kysely `Migrator`, files `src/server/db/migrations/NNNN_short_name.ts`, forward-only (no `down`). Recovery is by restoring a backup.
- A migration, once released, is never edited. Fixes are new migrations.
- Migrations run automatically at start-up (`MANQI_AUTO_MIGRATE=true`, the default). For SQLite, an automatic backup is taken first.
- `src/server/db/schema.ts` holds the hand-written Kysely `Database` interface. It must match the migrations; integration tests on all three engines catch mismatches.

### 6.5 Moving between engines

`manqi export --out <dir>` writes every table as JSON Lines plus a `manifest.json` (app version, migration level, row counts, SHA-256 per file) and copies the file store. `manqi import --in <dir>` loads it into an **empty, migrated** database of any engine, in dependency order, using `insertChunked`, then verifies row counts. This is both the backend-switch path (for example, SQLite pilot → SQL Server production) and the open-format full-instance export (PRD NFR-07).

## 7. Data Model

Conceptual tables for release 1. Every business table has `id`, `created_at`, `updated_at`. Site-owned tables have `site_id`. Mutable records edited by several users have `version`. The final column list is written in migration `0001` (M1–M3) and kept in `schema.ts`.

| Area | Tables |
|---|---|
| Organization & access | `sites` (code, name, IANA `time_zone`), `users` (email, name, `role`, password hash, `disabled_at`), `user_sites`, `sessions`, `api_keys` (name, prefix, hash, site scope, `revoked_at`, `last_used_at`), `settings` (`setting_key`, `setting_value` JSON) |
| Configuration | `lookups` (`category`, code, label, `sort_order`, `archived_at`) — one table for criticality levels, failure problem/cause/remedy codes, labor categories, units |
| Assets | `asset_types` (name, `field_defs` JSON), `assets` (site, `parent_id`, `kind` = location/equipment/component, type, code, name, status, criticality, `custom_fields` JSON, `search_text`, `version`, `archived_at`) |
| Work | `work_requests`, `work_orders`, `wo_checklist_items`, `wo_events` (append-only: status changes, notes, labor, photo links, part consumption references), `counters` |
| PM | `pm_templates` (name, checklist JSON, estimated minutes), `pm_schedules` (asset, template, trigger, interval, anchor, `next_due_on`, meter fields, lead days, priority, assignee, `archived_at`) |
| Inventory | `parts` (code, name, unit, `search_text`), `part_stock` (part × site: `on_hand`, `reorder_point`, `low_since`), `asset_parts`, `stock_movements` (append-only ledger: receive/adjust/consume/return, `wo_id`, `op_id`) |
| IoT | `sensors` (asset, `sensor_key`, unit, kind = gauge/counter, `last_value`, `last_at`), `readings` (sensor, `at`, value; primary key sensor+at), `reading_rollups` (sensor, period h/d, bucket, min, max, sum, count), `rules`, `alerts` |
| Platform | `files` (owner, path, mime, size, sha256), `notifications`, `push_subscriptions`, `audit_events`, `sync_ops` (processed offline op ids), `job_state` |

Asset hierarchy is a single self-referencing `assets` tree (`kind` distinguishes locations such as building/floor from equipment and components). Site is the root scope, not an asset.

## 8. HTTP API Conventions

- Base path `/api/v1`. JSON in and out. Field names `snake_case` (they match columns and the export format).
- Request and response bodies are defined once as zod schemas in `src/shared/schemas` and used by both sides.
- Errors: HTTP status + `{ "error": { "code": "WO_INVALID_TRANSITION", "message": "…", "details": {…} } }`. Codes are stable `UPPER_SNAKE` strings listed in `src/shared/errors.ts`.
- Lists: `?limit=50&offset=0&sort=-created_at&q=…` → `{ "items": [], "total": 123 }`.
- Optimistic concurrency: mutating requests on versioned records send `version`. A mismatch returns `409 VERSION_CONFLICT` with the current record.
- Idempotency: create/command endpoints accept an `op_id` (UUID). Repeats return the original result. Offline sync relies on this.
- Time: all instants in and out are UTC ISO strings. The browser renders them in the site time zone.

## 9. Security

- **Authentication:** email + password. Passwords hashed with Node `crypto.scrypt` (N=2^15, r=8, p=1, 16-byte salt). Opaque random session id in an `HttpOnly; Secure; SameSite=Lax` cookie. Only the session id's SHA-256 is stored. 14-day sliding expiry. Long sessions are deliberate: technicians must stay signed in offline.
- **CSRF:** SameSite cookie, plus mutating requests must be `application/json` (or multipart to upload endpoints) and carry a matching `Origin`.
- **Authorization:** one function `authorize(user, action, resource?)` built on the permission matrix in `src/shared/domain/permissions.ts`. Every route calls it, and every service query that lists records filters by `user_sites` (Admin is global). Site isolation is tested with direct API calls.
- **Bootstrap:** on an empty database, the server prints a one-time setup token to the log. `/setup` requires it to create the first admin. Alternative: `manqi create-admin`.
- **Password reset:** an admin sets a temporary password, and the user must change it at next login. No email server is required.
- **API keys (devices):** `mq_<prefix>_<secret>`; only the SHA-256 is stored, shown once at creation, scoped to sites, revocable, `last_used_at` tracked. They are also used as MQTT passwords.
- **Uploads:** max 10 MB, allow-list (JPEG, PNG, WebP, PDF) verified by magic bytes, stored under a generated name and served only through an authorized route with `Content-Disposition` and `X-Content-Type-Options: nosniff`.
- **Headers:** strict CSP (`default-src 'self'`), HSTS when TLS is on, `Referrer-Policy: same-origin`.
- **Rate limits:** login, public request portal, ingest (per key).
- **Logs** never contain passwords, session ids, API keys or full telemetry payloads.

## 10. Offline Synchronization (technician scope only)

Only the technician module works offline. Manager and admin screens are online-only (TanStack Query).

**Offline work package.** `GET /api/v1/sync/pull` returns a complete snapshot for the signed-in technician:

- assigned work orders that are not completed (plus checklist and recent events);
- the linked assets with their parent path and last 5 work orders;
- the parts catalog and stock for the user's sites;
- lookups;
- the user's profile and permissions.

The snapshot is replaced as a whole in IndexedDB. Technician screens always read from IndexedDB, online or not. A pull happens at app start, on reconnect, every 5 minutes while online, and when an SSE event touches the user's work.

**Commands, not row edits.** Every offline change is a command appended to the IndexedDB outbox: `{ op_id, type, wo_id, payload, created_at }`. Types: `start`, `hold`, `resume`, `add_note`, `log_labor`, `set_checklist_result`, `consume_part`, `attach_photo`, `complete`, `create_request`. The local snapshot is updated optimistically so the UI reflects the change at once.

**Push.** `POST /api/v1/sync/push` sends pending ops in order. Photos are uploaded first: `PUT /api/v1/files/{client_file_id}` is idempotent. The server processes each op in its own transaction and answers per op:

| Result | Meaning | Client action |
|---|---|---|
| `applied` | Done. | Remove from outbox. |
| `duplicate` | `op_id` already in `sync_ops`. | Remove from outbox. |
| `rejected` | Not allowed now, e.g. WO was cancelled, transition invalid, permission revoked. Includes the server's current WO. | Keep the op in a visible "Needs attention" list with its data (text and photos), so the technician can copy it or discard it explicitly. |

**Why there are no silent conflicts.** Notes, labor, photos, checklist results and part consumption are append-only and always merge. State transitions are validated against the server state at push time. Technicians cannot edit descriptive WO fields offline, so nothing is ever overwritten by last-writer-wins.

**Device hygiene.** Logout, or a different user signing in, wipes IndexedDB. If unsynced ops exist, the user must first confirm discarding them. Photos are resized client-side to ≤1600 px JPEG before queuing. A warning appears when the outbox exceeds 200 MB or ops are older than 24 h.

## 11. IoT

**Ingestion contract** (normative details in `docs/contracts/iot.md`, written in M12):

- REST: `POST /api/v1/ingest`, header `Authorization: Bearer <api key>`.
  Body: `{ "asset": "PUMP-03", "at": "2026-11-14T10:00:00Z", "readings": { "pressure": 4.2 } }` or an array of such objects (max 500 readings, 256 KB). `at` is optional (server time if absent).
- MQTT: topic `<prefix>/<ASSET-CODE>/<sensor_key>` with a numeric payload or `{ "v": 4.2, "at": "…" }`; or topic `<prefix>/<ASSET-CODE>` with the REST JSON object. Default prefix `manqi`.
- Embedded broker (default): Aedes on `MANQI_MQTT_PORT` (1883; TLS 8883 when certificates are configured). Clients authenticate with username = API key prefix and password = API key. Publishing is allowed only under `<prefix>/` for assets in the key's sites.
- External broker: ManQI connects as a client with its own credentials and subscribes to `<prefix>/#`. Broker-side authentication is the operator's responsibility.
- Validation: sensors must already be configured on the asset (unknown keys are rejected and reported per key). Values must be finite numbers. `at` must not be more than 5 minutes in the future or older than the raw-retention window. Duplicate `(sensor, at)` is ignored (idempotent). Out-of-order readings are stored but do not drive rules.
- Intended rate: ManQI is a maintenance system, not a historian. Design target is ≤ 1 reading per sensor per minute on average. Gateways should down-sample.

**Retention:** raw `readings` kept `iot.raw_retention_days` (default 90). The `telemetry.rollup` job computes hourly and daily rows (min, max, sum, count) into `reading_rollups`, which are kept forever.

**Rules** (pure evaluation in `src/shared/domain/rules.ts`):

- Definition: sensor, operator (`>`, `>=`, `<`, `<=`), threshold, `duration_s` (0 = immediate), `hysteresis` (default 0), action (alert only, or alert + work order with priority and optional PM template), active flag.
- States: `normal → pending → firing → normal`. Each new in-order reading moves the state. `pending` starts at the first reading meeting the condition. It becomes `firing` at the first reading where the condition still holds and `at − pending_since ≥ duration_s`. Any reading not meeting the condition returns to `normal` (from `firing`, only once the value is beyond threshold ± hysteresis).
- Entering `firing` creates one alert. If configured, it also creates a work order, unless an open work order from the same rule already exists. In that case, an event is added to that work order instead. Returning to `normal` sets `cleared_at` on the alert. Acknowledgement is a separate user action.
- Condition-based PM (PRD PM-01) is a rule whose action uses a PM template.
- Meter-based PM uses `counter` sensors (see §12).

## 12. Background Jobs

`src/server/jobs/scheduler.ts` ticks every 30 s and runs each registered job whose interval has elapsed (`job_state` stores the last run). Jobs are idempotent and safe to re-run after a crash.

| Job | Interval | Notes |
|---|---|---|
| `pm.generate` | 1 min | Calendar and meter PM. Idempotent via unique `(pm_schedule_id, due_key)` on `work_orders`. At most one open WO per schedule. |
| `telemetry.rollup` | 5 min | Recomputes the current and previous hour/day buckets. |
| `telemetry.retention` | daily | Deletes raw readings older than the retention window, in chunks. |
| `inventory.low_stock` | 15 min | Notifies once per crossing below the reorder point (`low_since`). |
| `sessions.cleanup` | daily | Expired sessions and old `sync_ops` (> 30 days). |
| `backup.sqlite` | daily | SQLite only: online backup to `MANQI_DATA_DIR/backups`, keeps the last 7. |

## 13. Real-time and Notifications

- **SSE:** `GET /api/v1/events` (authenticated). Events are small invalidation messages, e.g. `{ "type": "wo.changed", "id": "…", "site_id": "…" }`, filtered by the user's sites. Clients refetch. The database remains the source of truth. A reconnecting client simply refetches, so nothing can be "missed".
- **Notifications:** stored in `notifications` (in-app bell, always works). They are also sent as Web Push when the user has subscribed. VAPID keys are generated at first start and stored in `settings`. Events: work assigned to you; work escalated to Critical; alert fired (site managers); low stock (site managers); request submitted (site managers). On iOS, Web Push requires the PWA to be installed on the home screen (iOS 16.4+). This limitation is documented, and the in-app list is the fallback. Email is not in release 1.

## 14. Deployment

One artifact, two ways to run it:

| Mode | How |
|---|---|
| Docker | `compose.yaml` with the `manqi` service and a volume for `/data`. Optional profiles `postgres` and `mssql` add a database container. `docker compose up -d` gives a working instance on SQLite. |
| Native (Linux) | Node 24 + `npm ci --omit=dev` + `npm run build:web`, run `node src/server/main.ts` under the provided **systemd** unit. |
| Native (Windows Server) | Same, run as a Windows service with the provided **WinSW** XML. Works next to an existing SQL Server instance. IIS may be used as the TLS reverse proxy (response buffering off for `/api/v1/events`). |

Configuration is environment variables only (`.env.example` documents all of them). Everything else is in the `settings` table and editable by admins.

| Variable | Default | Meaning |
|---|---|---|
| `MANQI_DB_CLIENT` | `sqlite` | `sqlite` \| `postgres` \| `mssql` |
| `MANQI_DB_URL` | `${MANQI_DATA_DIR}/manqi.sqlite` | File path, `postgres://…`, or `mssql://user:pass@host:1433/db?encrypt=true` |
| `MANQI_DATA_DIR` | `./data` | Files, SQLite database, backups |
| `MANQI_PORT` | `3000` | HTTP(S) port |
| `MANQI_PUBLIC_URL` | — (required in production) | Base URL used in QR codes, push messages, OIDC |
| `MANQI_TLS_CERT_FILE`, `MANQI_TLS_KEY_FILE` | — | Enable built-in HTTPS (and MQTT over TLS) |
| `MANQI_MQTT_MODE` | `embedded` | `embedded` \| `external` \| `off` |
| `MANQI_MQTT_PORT` | `1883` | Embedded broker port |
| `MANQI_MQTT_URL`, `MANQI_MQTT_USERNAME`, `MANQI_MQTT_PASSWORD` | — | External broker connection |
| `MANQI_MQTT_TOPIC_PREFIX` | `manqi` | Topic root |
| `MANQI_AUTO_MIGRATE` | `true` | Run migrations at start-up |
| `MANQI_LOG_LEVEL` | `info` | Pino log level |

HTTPS is required in production. Service workers, camera access and Web Push need a secure context (localhost is exempt for development).

**Health:** `GET /health` (liveness) and `GET /health/ready` (database ping, MQTT state, free space in data dir, scheduler last tick). Logs are JSON lines on stdout.

**Reference workload (sizing baseline, to be validated in M15):** 5 sites, 100 users (25 concurrent), 20,000 assets, 200,000 work orders, 300 sensors at 1 reading/min, 2 vCPU / 2 GB RAM / 40 GB disk, SQLite. Larger installations should use PostgreSQL or SQL Server.

**Backups:** SQLite installations get automatic daily backups (§12) and should copy `MANQI_DATA_DIR` off-host. PostgreSQL and SQL Server installations use their native backup tools plus a copy of `MANQI_DATA_DIR/files`. `manqi export` is always available as an engine-independent backup.

## 15. Testing Strategy

| Level | Tool | Scope | Gate |
|---|---|---|---|
| Unit | Vitest | `src/shared/**` (domain rules, schemas, csv, ids) | **100% lines/branches/functions/statements** for `src/shared/domain/**` |
| Integration | Vitest + `app.inject()` | Every route: happy path, validation error, permission denial, cross-site denial, idempotent repeat | Runs on SQLite locally. CI matrix runs it on SQLite, PostgreSQL and SQL Server (Docker service containers). All three must pass. |
| Component | Vitest + Testing Library | Non-trivial UI logic (offline outbox, forms) | Changed logic covered |
| End-to-end | Playwright (Chromium + WebKit mobile viewport) on SQLite | Critical journeys per milestone, offline mode via `context.setOffline`, axe accessibility scan on key screens | Must pass in CI |

Rules: integration tests never mock the database. Time is injected (`ctx.now`), never read from `Date.now()` inside services or domain code. Test data is built with small factory functions in `tests/factories.ts`.
