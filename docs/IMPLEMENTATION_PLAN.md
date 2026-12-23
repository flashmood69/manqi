# ManQI Implementation Plan

| Field | Value |
|---|---|
| Version | 1.0 |
| Last updated | 2026-11-14 |
| Inputs | [PRD.md](PRD.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md) |
| Executed by | A coding agent (Claude Code, guided by `/CLAUDE.md`) with a small human team reviewing and accepting |

## 1. How This Plan Is Used

- Work proceeds **milestone by milestone, in order**. A milestone starts only when the previous one is accepted.
- Each milestone lists **tasks** (checkboxes). One task ≈ one agent session ≈ one reviewable commit or pull request. The agent ticks the box in this file in the same commit that completes the task.
- Each milestone ends with **Done when** (automated evidence) and a **Human checkpoint** (what a person must look at and accept).
- If a task needs a decision that is not in DECISIONS.md, the agent stops, adds an `Open` entry there, and asks. It never invents product behavior.
- Scope changes are made by editing PRD/DECISIONS first, then this plan, then code.

## 2. Human Team (minimum)

| Role | Load | Responsibility |
|---|---|---|
| Product owner (maintenance domain) | ~0.3 FTE | Confirms Proposed decisions, accepts each milestone demo, runs UAT with pilot users. |
| Developer / reviewer (1–2 people) | ~0.5–1 FTE total | Runs the agent, reviews every diff, owns security, migrations and releases. Must personally review auth, sync, migrations and IoT rule code. |
| Pilot users (technician, planner, IT admin) | occasional | Validate terminology and field workflows at M10, M11 and M16. |

The agent writes code, tests and docs. Humans decide, review, accept and release.

## 3. Global Quality Gates (every task)

`npm run check` must pass before a task is complete. It runs Biome, `tsc --noEmit`, the unit tests with coverage thresholds, and the integration tests against PostgreSQL (`docker compose up -d postgres` must be running). CI additionally runs Playwright e2e. Details and the full Definition of Done are in `CLAUDE.md`.

---

## M0 — Decision review (human only)

**Goal:** confirm the baseline so the agent can build without guessing.

- [x] Product owner reads DECISIONS.md Part B; changes any Proposed default they disagree with. (All accepted 2026-11-14.)
- [x] Developer reads ARCHITECTURE.md; confirms stack, single-process constraint and dependency budget. (Confirmed 2026-11-14.)
- [x] Create the git repository, CI system access (GitHub Actions or equivalent) and a test machine able to run Docker (for the PostgreSQL container). (Done 2026-11-14: private GitHub repository, GitHub Actions for CI, Docker Desktop on the developer PC.) Setup guides: [Windows](dev/docker-on-windows.md), [Linux](dev/docker-on-linux.md).

**Done when:** no `Open` decision blocks M1–M4.

---

## M1 — Foundation and database layer

**PRD:** PLT-01, PLT-03, PLT-06, NFR-15, NFR-16. **Goal:** an empty but complete skeleton running on PostgreSQL, with CI, tests and Docker in place.

- [x] Project scaffold per ARCHITECTURE §4: `package.json` (`"license": "MIT"`, `"engines": { "node": ">=26" }`) scripts (`dev`, `check`, `test`, `test:int`, `test:e2e`, `build:web`, `start`, `manqi`), strict `tsconfig.json` (§3.4), `biome.json`, `.env.example`, `.gitignore`.
- [x] `config.ts`: parse and validate all env vars of ARCHITECTURE §14 with zod; clear startup error messages.
- [x] `db/connection.ts`: Kysely PostgreSQL dialect with a `pg` pool and the type parsers of ARCHITECTURE §6.1 (`int8`, `numeric` → number; `date` → string); `db/errors.ts` (`isUniqueViolation`, `isForeignKeyViolation`, `isCheckViolation` by SQLSTATE); `db/sql.ts` (`likeContains`). Integration tests for each helper.
- [x] Migration runner + migration `0001_platform` (`settings`, `job_state`, `audit_events`, `files`); `manqi migrate` CLI command; auto-migrate at start-up (the pre-migration backup is added in M14).
- [x] `app.ts` Fastify factory: JSON error handler with stable error codes, request logging with redaction, security headers, `/health` and `/health/ready`.
- [x] Shared basics: `ids.ts` (UUIDv7 + tests), `errors.ts`, `i18n` `t()` helper with `en.json`, `csv.ts` (RFC 4180 parse/stringify + tests).
- [x] Web skeleton: Vite + React + router + Tailwind + shadcn setup, app shell layout (sidebar on desktop, bottom nav on phone), served by Fastify from `dist/web`; dev mode with Vite proxy.
- [x] Scheduler skeleton (`jobs/scheduler.ts`) with `job_state` and one demo job; injectable clock.
- [x] Test harness: `tests/helpers/testApp.ts` creates an app on a fresh PostgreSQL database per test file, cloned from a migrated template database (ARCHITECTURE §15); test database URL from `MANQI_TEST_DATABASE_URL` (default: the local compose `postgres`); factories file; Playwright config.
- [x] Dockerfile (node:26-slim with `postgresql-client-18` from the PGDG apt repository for `pg_dump`, non-root, `/data` volume), `compose.yaml` with `manqi` and `postgres` services (`docker compose up -d postgres` starts only the database; port published on `127.0.0.1` only; development credentials and host port `5432` overridable from `.env`; commands must match [dev/docker-on-windows.md](dev/docker-on-windows.md) Step 9 and [dev/docker-on-linux.md](dev/docker-on-linux.md) Step 7; document `:Z` for SELinux bind mounts; PostgreSQL image `postgres:18`, whose data volume mounts at `/var/lib/postgresql` — not `…/data` as in versions ≤ 17), `deploy/manqi.service` (systemd), `deploy/manqi-winsw.xml`.
- [x] CI workflow: install → `npm run check` → `postgres:18` service container → e2e → secret scan (gitleaks) → `npm audit --omit=dev`.
- [x] `README.md`: run locally, run tests, run with Docker Compose.

**Done when:** CI is green; `docker compose up -d` serves the app shell and `/health/ready` reports OK; a deliberately failing test fails CI.
**Human checkpoint:** a developer clones on a clean machine and runs app + tests in < 30 minutes following README only.

---

## M2 — Identity, sites, roles, audit

**PRD:** IAM-01–04, IAM-06, WO-10 (foundation). **Decisions:** A-11, B-19.

- [x] Migration: `sites`, `users`, `user_sites`, `sessions`, `api_keys`, `lookups`. (`0002_identity`; also `api_key_sites`, DECISIONS A-23/A-24.)
- [x] `shared/domain/permissions.ts`: the PRD §13 matrix as data + `can(user, action, resource)`; 100% tested, including site scoping.
- [x] Password hashing (scrypt) and session service; login/logout/me endpoints; session cookie; CSRF/Origin check; login rate limit.
- [x] First-run setup: one-time setup token printed at start on empty DB; `/setup` page; `manqi create-admin` CLI.
- [x] Sign-in page; redirect to it when signed out; sign-out in the app shell. (Added 2026-11-15: no earlier task covered the browser login.)
- [x] Sites admin (code, name, time zone). Lookups admin (criticality, failure problem/cause/remedy, labor categories). (Moved before users admin 2026-11-15: users are assigned to sites, which must exist first. Also builds `authorize()`, the `audit()` helper and migration `0003_op_ids`.)
- [x] Users admin: create, edit, disable/enable, assign role and sites, set temporary password (force change at next login). (DECISIONS B-21, B-22; self-service password change endpoint and page; `users.op_id` for idempotent create.)
- [x] `audit()` helper writing `audit_events` inside the caller's transaction (helper done with sites admin); audit log viewer (filter by entity, actor, date) for Admin/Manager per matrix.
- [x] API key management (create shows secret once; revoke; last used). (DECISIONS B-25; `authenticateApiKey()` ready for M12.)
- [x] CSV import framework (dry-run report, atomic apply) — first used for users and sites. Also adds CSV/JSON export to the Sites, Lookups and Users lists (B-10; the audit log already exports CSV).
- [x] Integration tests: every route × role × foreign-site denial; revoked/expired session rejected. (`tests/integration/access.test.ts`: route table that must list every route.)

**Done when:** permission and site-isolation tests pass; audit events appear for every admin change.
**Human checkpoint:** developer reviews auth code line by line.

---

## M3 — Asset registry and QR

**PRD:** AST-01–06, PLT-04 (assets), WO-11 (categories), WO-12 (labels). **Decisions:** B-20, B-28, B-29, B-30, A-04.

- [x] Migration: `asset_types`, `assets`; `work_category` added to the `lookups` category `CHECK` (new migration, B-30) and to the lookups admin screen.
- [x] Asset types with field definitions (text, number, date, select; required flag) and an optional default work category (B-30); zod validation of `custom_fields` from definitions (shared, 100% tested).
- [x] Asset CRUD + archive; hierarchy rules (parent in same site, no cycles, `kind` ordering) in `shared/domain/assets.ts` (100%).
- [x] Status changes (Operational/Degraded/Down/Decommissioned) with audit; criticality from lookups.
- [x] Asset tree view + searchable list + detail page (history panel placeholder until M5).
- [x] QR: signed label URL (`?k=` HMAC token, `qr.secret` generated at first start, B-28; pure token helper 100% tested); `/a/:code` resolver route (auth-aware: asset page / requester form / no access, B-20, B-29; the unauthenticated form itself comes in M4); QR SVG per asset; printable A4 label sheet PDF.
- [x] CSV import/export for assets (parent by code, `cf.*` columns); seed script with a realistic demo plant (`npm run seed`).

**Done when:** e2e: create site → import assets CSV → scan URL opens asset; cross-site access denied. (Covered by `tests/e2e/assets.spec.ts`.)
**Human checkpoint:** product owner checks hierarchy and field model against a real plant extract.

---

## M4 — Work requests and work-order core

**PRD:** WO-01–04, WO-06, WO-11, WO-12, PM-05 (lists/calendar). **Decisions:** B-02, B-03, B-05, B-27, B-28, B-29, B-30, B-38, B-39, B-40, B-41, B-42, B-43, B-44, B-45, B-46.

- [x] Migration: `work_requests`, `work_orders` (both with `category_id`), `request_routes`, `wo_checklist_items`, `wo_events`. (`0006_work`; also `work_request_number_seq`; record details in DECISIONS B-38.)
- [x] `shared/domain/workorder.ts`: state machine exactly as B-02 (transitions, roles, required reasons); 100% tested. (Named transitions, `checkTransition()`, `availableTransitions()`; open points settled in B-39.)
- [x] WO numbering via the `work_order_number_seq` sequence; create/edit (versioned), assign, prioritize, plan fields, cancel; `op_id` idempotency. (`POST/GET/PATCH /work-orders`, DECISIONS B-40; cancel is the `cancel` transition of the next task's endpoint, so it has one API.)
- [x] Transition endpoint (`POST /work-orders/:id/transition`) recording `wo_events`. (DECISIONS B-41; API test of every transition × status × role in `tests/integration/work-order-transitions.test.ts`.)
- [x] Checklist items (add/reorder/required) and notes. (DECISIONS B-42; also `GET /work-orders/:id/checklist` and `/events` for the timeline.)
- [x] Work requests: in-app submission (all roles) with category (required when categories exist, preselected from the asset type), review queue ("Routed to me" / all of my sites), recategorize, convert to WO (category inherited), reject with reason (B-30). (DECISIONS B-43; the "Routed to me" switch needs `routeRequest()` and comes with the routing task below.)
- [x] Request routing: users per site × category (Managers/Admins of the site), edit screen, audit; pure `routeRequest()` in `shared/domain/requests.ts` incl. fallback to site managers (100%). Notifications are wired in M8. (DECISIONS B-44: `/admin/routing`, new matrix action `requests.routing`, and the review queue's "Routed to me" switch.)
- [x] Public request portal (B-05, B-27, B-28): all routes under the fixed portal paths; per-site enable; signed-label check and `requests.public_without_qr` + optional PIN; honeypot, rate limit; reference number and status link; `MANQI_PORTAL_URL` CSRF origin (the variable exists since M3, B-36) and `MANQI_TRUST_PROXY` in `config.ts` and `.env.example`; "Staff: open in ManQI" link; test that no non-portal route answers without a session. (DECISIONS B-45: migration `0007_site_portal`, `src/server/modules/portal`, public pages `/request`, `/a/:code`, `/r/:token`; photo with the M5 file store.)
- [x] Draft the portal-publishing section of `docs/OPERATIONS.md` (three setups of B-27, proxy allow-list for IIS, nginx, Caddy); M14 completes the guide. (Also: `/a/:code` shows the public form when a portal-only proxy blocks `/api/v1/auth/me`.)
- [x] Views: backlog list with filters, "my work", weekly calendar per site, WO detail with timeline of events. (DECISIONS B-46; the M4 e2e is `tests/e2e/requests.spec.ts`.)

**Done when:** e2e: scan signed label → public request with category → routed manager converts → assigns → technician sees it in "my work"; API test of every allowed/denied transition × role; unsigned or forged label refused when `requests.public_without_qr` is off. (Covered by `tests/e2e/requests.spec.ts` and `tests/integration/work-order-transitions.test.ts`.)
**Human checkpoint:** product owner walks the lifecycle with the B-02 table.

---

## M5 — Execution, evidence, completion, verification

**PRD:** WO-04, WO-05, WO-07–10, AST-05. **Decisions:** B-04.

- [x] File store (local dir) + `files` endpoints: idempotent `PUT /files/:id` (client id), authorized download, magic-byte checks, size limit. (DECISIONS B-47: raw file body, no multipart; new matrix actions `files.upload`/`files.view`; cleanup of never-attached files is Open as B-48.)
- [x] Photos on WO (gallery on detail); client-side resize to ≤1600 px. (DECISIONS B-49: migration `0008_wo_photos`, `POST /work-orders/:id/photos`, `src/web/lib/image.ts`.)
- [x] Labor entries (minutes, category), checklist results (ok/not ok/n.a./value). (DECISIONS B-50: migration `0009_labor_checklist_results`, `POST /work-orders/:id/labor`, `POST /work-orders/:id/checklist/:item_id/result`; correcting labor is Open as B-51.)
- [x] Completion validation (`shared/domain/completion.ts`, B-04 settings) — 100%; failure codes for corrective WOs. (DECISIONS B-52: migration `0010_failure_codes`; codes travel with the `complete` transition, `409 WO_COMPLETION_INCOMPLETE`; Complete dialog.)
- [x] Complete, verify (verifier ≠ completer setting), reopen with reason, follow-up WO (`parent_wo_id`). (DECISIONS B-53: migration `0011_parent_wo`; follow-ups through `POST /work-orders` with `parent_wo_id`; completion and verification facts from `wo_events`; the loop is tested in `tests/integration/work-order-close-out.test.ts`.)
- [x] Asset history: chronological WOs, events and status changes on the asset page. (DECISIONS B-54: `GET /assets/:id/history`, `src/server/modules/assets/history.ts`, migration `0012_wo_asset_idx`.)
- [x] Audit coverage review for all WO and asset mutations. (2026-11-16: every write to `work_orders`, `wo_events`, `wo_checklist_items`, `assets` and attached `files` audits in the same transaction, no-ops and retries write nothing; no defect found. The access net now checks actor, record, site and time of every event, covers the three routes it missed — recategorize, asset import, file upload — and fails for any new mutating route without an audit check.)

**Done when:** e2e: execute → complete with photo, labor, codes → verify → appears in asset history; retries do not duplicate entries. (Covered by `tests/e2e/execution.spec.ts`, which also checks the photo is resized in the browser to 1600 px.)
**Human checkpoint:** a technician tries a completion on a laptop/phone browser (connected).

---

## M6 — Preventive maintenance (calendar)

**PRD:** PM-01 (calendar), PM-02–04.

- [x] Migration: `pm_templates`, `pm_schedules`; unique `(pm_schedule_id, due_key)` on `work_orders`.
- [x] Templates with checklist, estimated minutes. (DECISIONS B-56: `/api/v1/pm-templates`, global actions `pm_templates.manage`/`.view`, `/pm/templates` screen.)
- [x] `shared/domain/pm.ts`: next-due calculation for fixed and floating calendar intervals (days/weeks/months, site time zone, DST, month-end) and lead days; "one open WO per schedule" rule; 100% tested including DST and missed runs. (DECISIONS B-57.)
- [x] `pm.generate` job: idempotent WO generation copying checklist; assignee/priority from schedule. (DECISIONS B-58; `tests/integration/pm-generate.test.ts` covers the double run and DST time travel.)
- [x] PM schedule UI (per asset and global list with next due); forecast of next 90 days. (DECISIONS B-59: `/api/v1/pm-schedules`, `/api/v1/pm-forecast`, `/pm` and the asset page panel.)
- [x] PM compliance view per B-18 (period, site filter, due/completed/late/cancelled populations). (DECISIONS B-60: `shared/domain/kpi.ts` starts with the PM compliance rule; `/api/v1/pm-compliance`; `/pm?view=compliance`.)

**Done when:** integration test runs the job twice for the same instant → one WO; time-travel tests across DST pass. (Covered by `tests/integration/pm-generate.test.ts`; `tests/e2e/pm.spec.ts` adds the browser path: template and schedule → one generated WO → completed → next month in the forecast → on time in the compliance view.)
**Human checkpoint:** planner validates generated work for a sample of real PM plans.

---

## M7 — Parts and inventory

**PRD:** INV-01–04. **Decisions:** B-15.

- [x] Migration: `parts`, `part_stock`, `asset_parts`, `stock_movements`.
- [x] Parts catalog + search, asset links, stock per site, reorder point.
- [x] Movements: receive, adjust (reason), consume and return from WO (idempotent by `op_id`; relative update of `on_hand` in the same transaction as the ledger row); negative-stock rule. (DECISIONS B-63: `POST /parts/:id/movements`, `POST /work-orders/:id/parts`; archived parts are used up but not received; `low_since` kept by every change; parallel consumption tested in `tests/integration/stock-movements.test.ts`.)
- [x] `inventory.low_stock` job with once-per-crossing semantics; low-stock list. (DECISIONS B-64: migration `0015_low_stock` adds `notified_low_since`; `GET /parts/low-stock` and the `/parts/low-stock` page. The notification itself is wired in M8.)
- [x] CSV import/export of parts and stock. (DECISIONS B-65: `POST /parts/import`, `POST /parts/stock/import` — counts become `adjust` movements with the reason "CSV import"; exports of the catalog, `GET /parts/stock` and the low-stock list.)

**Done when:** concurrent consumption test (parallel requests) keeps `on_hand` = sum of ledger.
**Human checkpoint:** storekeeper/planner checks a consume/return round trip.

---

## M8 — Notifications and real-time

**PRD:** MOB-06, INV-04 (notification). **Decisions:** A-10, B-11.

- [x] SSE hub (`/api/v1/events`) with site filtering; client hook that invalidates TanStack Query caches. (DECISIONS B-66: events come from `audit()` via `pg_notify`, delivered on commit; filtered by site and the record's view permission; `useLiveEvents()` batches invalidations and resyncs after reconnects; e2e `tests/e2e/live-events.spec.ts`.)
- [x] `notifications` table + in-app bell/list + mark read. (DECISIONS B-67: migration `0016_notifications`; `notify()` for the next task; own notifications of the user's current sites; read state not audited; live bell via `notification.changed` to the recipient only.)
- [x] Web Push: VAPID key generation at first start, subscribe/unsubscribe, service-worker push handler, per-event mute. (DECISIONS B-68: migration `0017_push`; subscriptions tied to the session; only known push-service endpoints; sent at most once, woken by the hub plus the `notifications.push` job; service worker built without `vite-plugin-pwa`, Open B-69 before M10; `MANQI_PUSH_CONTACT`.)
- [x] Wire events of B-11 (assignment, Critical, request submitted to routed users per B-30, request recategorized, low stock: one notification per crossing the `inventory.low_stock` job returns, B-64). (DECISIONS B-70: rules in `shared/domain/notifications.ts`; never to the actor; site managers = enabled Managers; recategorize tells the newly responsible only; e2e `tests/e2e/live-events.spec.ts` covers "Done when".)

**Done when:** e2e: manager assigns → technician session receives SSE update and an in-app notification.
**Human checkpoint:** push tested on one Android and one iOS (installed PWA) device.

---

## M9 — Dashboard, reports, exports

**PRD:** RPT-01–06, B-16, B-18.

- [x] `shared/domain/kpi.ts`: PM compliance, MTTR (with on-hold exclusion), backlog, workload, planned share — 100% tested against hand-calculated fixtures. (DECISIONS B-71; B-51 decided as c.)
- [x] Operations dashboard (open WOs by priority, overdue PM, asset status, recent alerts placeholder) with site filter. (DECISIONS B-72: `GET /api/v1/dashboard`, `/`.)
- [x] Report pages: PM compliance trend, MTTR by asset/location, technician workload, backlog aging, asset history. (DECISIONS B-73: `/api/v1/reports/*`, `/reports`.)
- [x] CSV and JSON export for every list and report (permission-filtered, with period/filter header in CSV comment row or metadata). (DECISIONS B-74.)
- [x] PDF generation (pdfmake) for the reports in B-16. (DECISIONS B-75: `?format=pdf`, `/work-orders/:id/report.pdf`, `MANQI_INSTALLATION_NAME`.)

**Done when:** fixture-based reconciliation tests pass; a 2,000-row PDF renders in < 10 s.
**Human checkpoint:** product owner reconciles one month of pilot-like data by hand.

---

## M10 — Technician PWA (connected)

**PRD:** MOB-01, MOB-04–07.

- [x] PWA manifest, icons (generated from `src/web/assets/brand/manqi.svg`), service worker (`injectManifest`) caching the app shell; install prompt guidance. (DECISIONS B-69 decided as (b): hand-built worker, no `vite-plugin-pwa`; B-76: `npm run icons`, `public/`, `src/web/sw-cache.ts`, `src/web/install/`.)
- [x] Technician mode UI: "my work" list, WO execute screen (big buttons, one-handed, minimal typing), checklist, quick notes, labor quick-picks, parts picker. (DECISIONS B-77: `/my-work/:id`, `src/web/features/technician/`; e2e `tests/e2e/technician.spec.ts`.)
- [x] In-app QR scan (`BarcodeDetector` + ponyfill) with manual code entry fallback; camera-denied handling. (DECISIONS B-78: `/scan`, `src/web/features/scan/`, `barcode-detector` 3.2.3, CSP `'wasm-unsafe-eval'`; e2e `tests/e2e/scan.spec.ts` films a label with Chromium's fake camera.)
- [x] Photo capture via `<input type="file" accept="image/*" capture>` with resize and upload progress/failure states. (DECISIONS B-79: *Take photo* / *Choose photos*, one row per photo with progress, Retry with the same ids, CSP `img-src blob:`; e2e in `tests/e2e/technician.spec.ts`.)
- [x] Playwright mobile-viewport tests; axe checks on technician screens. (DECISIONS B-80: `tests/e2e/mobile.spec.ts`, `tests/e2e/a11y.ts`; timed run, system time only, 16 taps, nothing typed: Pixel 7 Chromium 1 s, iPhone 15 WebKit 3 s (CI report `mob-07-timing`).)

**Done when:** e2e passes in WebKit mobile viewport; a timed run of the representative completion is recorded.
**Human checkpoint:** usability session with 2–3 technicians, target < 60 s completion (MOB-07).

---

## M11 — Offline operation and sync

**PRD:** MOB-02, MOB-03, NFR-02, NFR-03. **Decisions:** A-13, B-06. **Read ARCHITECTURE §10 fully before starting.**

- [x] Migration: `sync_ops`. Server: `GET /sync/pull` (work package) and `POST /sync/push` (ordered ops, per-op result `applied|duplicate|rejected`). (DECISIONS B-81: migration `0018_sync_ops`, `src/server/modules/sync`, matrix action `sync.use`; device time for `occurred_at` via `offlineOccurredAt()`; rejections stored and answered again, one `sync_rejected` notification; `tests/integration/sync.test.ts`.)
- [x] Server command handlers reuse the same service functions as the online API (no duplicate business logic). (Done with the task above, B-81 point 1: each op calls its online route's service with that route's schema.)
- [x] Client offline store (`idb`): snapshot tables, outbox, photo blobs; technician screens read only from it. (DECISIONS B-82: `src/web/offline/`, `idb` 8.0.4, test-only `fake-indexeddb` 6.2.7; `useWorkPackage()` pulls then reads the store; saving stays online until the sync engine task, each save pulls again.)
- [x] Sync engine: pull triggers (start, reconnect, 5 min, SSE), push with retry/backoff, photo-first ordering, optimistic local apply. (DECISIONS B-83: `engine.ts`, `overlay.ts` replayed over the snapshot, `queueOp()` checks the shared rules first; execute-screen photos through the outbox; first offline e2e `tests/e2e/offline.spec.ts`. Offline work requests are Open as B-84.)
- [x] UI: online/offline indicator, pending count, "Needs attention" list for rejected ops (copy/discard), outbox size/age warnings. (DECISIONS B-85: `SyncIndicator`, `/sync`, `OutboxWarning`; B-48 decided: nothing is removed in release 1; e2e: work cancelled while offline → needs attention → discard.)
- [x] Logout/user-switch wipe with unsynced-ops confirmation. (DECISIONS B-86: sign-out confirmation and `wipeDevice()`; device check when a session starts; pushes name their user and the server refuses another session's; the app opens from the device without a connection (14-day limit); e2e `tests/e2e/device.spec.ts`.)
- [x] Tests: unit tests for outbox ordering/retry (100% for `offline/` logic); e2e with `context.setOffline` covering complete-while-offline, app reload while offline, duplicate push, WO cancelled by manager while technician offline (→ rejected and visible). (The whole `src/web/offline/**` is held to 100% in `vite.config.ts`; e2e in `tests/e2e/offline.spec.ts` and `device.spec.ts`, ARCHITECTURE §15 "Offline scenarios". WebKit (iPhone 15) runs them in CI only: Playwright's WebKit does not run on Windows.)

**Done when:** all offline e2e scenarios pass; no scenario loses a note or photo. (Locally on desktop and Pixel 7 Chromium, 2026-11-18; WebKit in CI. Each scenario checks the server's timeline or the outbox. B-84, offline work requests, is still Open.)
**Human checkpoint:** field test in a real low-connectivity area; developer reviews sync code line by line.

---

## M12 — IoT ingestion and telemetry

**PRD:** IOT-01–03, IOT-06–08. **Decisions:** A-09, B-07.

- [x] Write `docs/contracts/iot.md` (normative REST + MQTT contract with examples and error codes) **before** code.
- [x] Migration: `sensors`, `readings`, `reading_rollups`.
- [x] Sensor configuration on assets (key, unit, kind gauge/counter); CSV import.
- [x] REST ingest with API-key auth, validation, per-key rate limit, per-key error report, duplicate-ignore.
- [x] MQTT: embedded Aedes (auth by API key, topic ACL by site) and external-broker client mode; both feed the same ingest function.
- [x] `telemetry.rollup` and `telemetry.retention` jobs (chunked deletes).
- [x] Asset sensor panel: latest values, 24 h/7 d/90 d charts (raw or rollups by range).
- [x] Contract tests for valid/invalid REST and MQTT messages; integration test with a real MQTT client against the embedded broker.

**Done when:** a sample publisher script (`scripts/simulate-sensors.ts`) streams to both REST and MQTT; readings and rollups are correct. (2026-11-20: `tests/integration/simulate-sensors.test.ts` runs it against a listening app and the embedded broker and checks the readings and their hourly and daily rollups; the contract's examples are tested from the document, `tests/integration/iot-contract.test.ts`.)
**Human checkpoint:** IT admin connects one real gateway or an external broker (Mosquitto/EMQX).

---

## M13 — Rules, alerts, meter and condition PM

**PRD:** IOT-04–06, PM-01 (meter, condition). **Decisions:** B-08.

- [x] Migration: `rules`, `alerts`; rule state columns.
- [x] `shared/domain/rules.ts`: state machine of ARCHITECTURE §11 (duration, hysteresis, out-of-order ignore) — 100% tested with table-driven cases.
- [x] Evaluation on ingest (same transaction as reading insert); alert creation; WO creation with dedupe (one open WO per rule); provenance links (rule, reading, alert on WO).
- [x] Rule configuration (IOT-04): rules API (create, edit, activate/deactivate, archive/restore; Admins and Managers of the site) and admin screen; settle what editing or deactivating a rule does to its state and open alert.
- [x] Alert log UI with acknowledge; dashboard alert widget; notifications per B-11.
- [x] Meter-based PM from counter sensors (and manual meter reading entry); condition-based PM via rule action with template.

**Done when:** e2e: publish readings → rule fires once → alert + one WO → more readings do not duplicate → value clears → acknowledge.
**Human checkpoint:** domain lead validates rules on a realistic vibration/temperature scenario.

---

## M14 — Backups and operations

**PRD:** PLT-02, PLT-05, NFR-07, NFR-14. **Decisions:** A-19, B-10, B-100.

- [x] `backup.daily` job + `manqi backup` command (`pg_dump --format=custom`, retention, `pg_dump` version check); `MANQI_BACKUP_DIR`; free-space pre-flight check and temporary file (B-100 points 2–4); pre-migration backup at start-up; `backup` check in `/health/ready` (reported only); `backup_failed` notification to Admins (B-100). (DECISIONS B-101: pre-migration backup only for a database with applied migrations, stops start-up when it fails, none while backups are off; first backup at the first tick. `src/server/modules/backup/service.ts`, `src/server/jobs/backup.ts`, rules in `src/shared/domain/backup.ts`, migration `0023_backup_notifications`; `tests/integration/backup.test.ts`; CI installs `postgresql-client-18`.)
- [x] CI job: seed database → `pg_dump` → restore into an empty database → smoke tests and row-count/file-checksum comparison (PLT-02). (`scripts/restore-check.ts`, `npm run test:restore`, a step of the CI `check` job: both the plain SQL full export and an automatic backup in custom format are restored and compared, so it also covers PLT-05's restore from an automatic backup.)
- [x] Admin page: version, migration level, PostgreSQL version, data-dir usage, last backup, job status, MQTT status; *Backups* section with the four backup settings, *Back up now*, backup directory and free space, kept backups (B-100 points 1, 5, 7). (DECISIONS B-102: *System* page at `/admin/system`; `GET /system/status`, `GET /backups`, `PUT /backups/settings`, `POST /backups/run` with `409 BACKUP_RUNNING`; times in the server's time zone; `tests/integration/system-page.test.ts`, `src/web/admin/SystemPage.test.tsx`.)
- [x] Operations guide `docs/OPERATIONS.md`: install (Docker Compose, Linux, Windows with the PostgreSQL installer), TLS options, upgrade, backup/restore with `pg_restore`, full export, using an existing PostgreSQL server, troubleshooting. (Installs from a `git clone` of a release tag until M16 publishes releases; native builds are `npm ci`, `npm run build:web`, `npm prune --omit=dev`, fixed in `deploy/`; `compose.yaml` now passes `MANQI_TRUST_PROXY`, `MANQI_PUSH_CONTACT`, `MANQI_INSTALLATION_NAME` and `MANQI_BACKUP_DIR`. The documented restore and export commands were run by hand against PostgreSQL 18, native and Docker, with identical row counts.)

**Done when:** the backup/restore CI job is green; a restore from an automatic backup is demonstrated.
**Human checkpoint:** IT admin performs a native Windows install (PostgreSQL installer + ManQI service) using only OPERATIONS.md.

---

## M15 — OIDC single sign-on (P1, optional)

**PRD:** IAM-05. **Decisions:** A-12. Skip without impact if the product owner defers it.

- [x] Add `openid-client` (decision A-12 already approves it); admin config for one provider; login button; match by email; optional auto-provision with default role; local admin login always kept. (Rules: DECISIONS B-103; migration `0024_oidc`.)
- [x] Tests against a mock OIDC provider; manual test with Entra ID or Keycloak. (Mock-provider tests: `tests/integration/sso.test.ts`. Manual run 2026-12-19 with Keycloak 26.0 (`compose.keycloak.yaml`, `docs/dev/oidc-keycloak.md`), all 12 steps: 11 as written; step 9 showed that a provider going down while its discovery is cached leads to the browser's error page, so B-103 point 9 and the docs were clarified. Entra ID not tested.)

---

## M16 — Hardening, UAT and release

**PRD:** §16.5 acceptance gate; NFR-01–17.

- [x] Performance: load script (`scripts/load.ts` with autocannon or k6) on the reference workload; compare with B-12; fix hot spots (indexes, `EXPLAIN ANALYZE`) on PostgreSQL with the reference-workload hardware. (Done 2026-12-19: `npm run test:load`, built without autocannon or k6, method DECISIONS B-104; results B-105: every B-12 target measured is met after batching the offline work package's reads, except work-order search in all statuses, improved to p95 323 ms and accepted as a known limitation for the release notes, B-106.)
- [x] Security: review against ARCHITECTURE §9; dependency audit; container scan; manual test of auth, uploads, sync, ingest abuse; fix all high/critical. (Done 2026-12-20: DECISIONS B-107; the image's fixable highs removed by `apt-get upgrade` and dropping npm from the runtime image, no open high or critical.)
- [x] Accessibility: axe on all main screens + manual keyboard pass (B-13). (Done 2026-12-20: DECISIONS B-108; 30 screens, 12 dialogs and 3 signed-out pages pass axe, a scripted keyboard pass; fixed tab contrast, filter-tab panels and focus return after dialogs. A screen-reader and zoom pass by a person moves to UAT.)
- [x] Clean-install timing test (< 10 min to dashboard) on Docker and on Windows native. (Done 2026-12-20: `npm run test:install`, DECISIONS B-109: Docker Compose 50 s, Windows native 19 s from clone to dashboard, prerequisites installed; the Windows Server service install by a person on a clean VM remains for the release.)
- [x] User guides: technician quick start, manager guide, admin guide (short, task-oriented, in `docs/guides/`). (Done 2026-12-20: every quoted UI label checked against `en.json`, the claims against the code; found that the admin-changeable settings of PRD §13 had no screen: *Admin → Technician permissions* added, DECISIONS B-110.)
- [x] UI languages, plumbing (NFR-17, B-114): migration for `users.locale`, own-account language setting, language in `/auth/me`, picker on signed-out pages, dictionary loaded before render, `<html lang>`, all date and number formats from the locale; dictionary tests (keys, placeholders, plural forms). Tests include starting offline in the chosen language. (Done 2026-12-23, CI green on `a5f149f`: DECISIONS B-114, `src/web/lib/language.ts`, `tests/e2e/language.spec.ts`.)
- [ ] UI languages, Italian (NFR-17, B-114): the complete dictionary, reviewed by a person who knows the maintenance terms; e2e and axe on the main screens in that language, with no clipped text or sideways scrolling at phone size. Update the guides, KNOWN_LIMITATIONS and RELEASE_NOTES (what is still English in 1.0). (2026-12-23: `it.json` drafted by the agent, complete; every main screen passes axe and fits in Italian at desktop and phone size; docs updated. **Open: the review of the terms by a person.**)
- [ ] UI languages, German, Spanish, French and Brazilian Portuguese (NFR-17, B-114 point 11): complete dictionaries, each reviewed by a person who knows the maintenance terms, or taken out of the pickers before 1.0. (2026-12-23: the four files drafted by the agent, complete; the main screens fit in every language at desktop and phone size. **Open: the reviews.**)
- [ ] UAT with pilot users across PRD §16.3 scenarios; fix release blockers.
- [x] License compliance (B-17): verify every production dependency's license against the allowed list; generate `THIRD_PARTY_NOTICES` for the Docker image and SPA bundle. (Done 2026-12-20: `npm run licenses`, checked in CI; 328 packages, none disallowed; the notices ship in the image and at `/third-party-notices.txt`, DECISIONS B-111.)
- [ ] Community files and repository settings per B-17 (`README.md` final version, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`; private vulnerability reporting, Discussions, branch protection, DCO check). Do this earlier if the repository is made public before M16. (2026-12-20: files and the DCO check done. 2026-12-21: conduct contact set; going public early with contributions paused, the repository settings are set at the switch, DECISIONS B-112. 2026-12-23: contributions suspended with no date for reopening.)
- [ ] Release: version tag, release notes, known limitations. (Known limitations drafted 2026-12-20 in `docs/KNOWN_LIMITATIONS.md`, release notes for 1.0.0 drafted in `docs/RELEASE_NOTES.md`; update both after UAT, then set `package.json` to 1.0.0, date the notes and tag `v1.0.0`.)

**Done when:** every item of PRD §16.5 has evidence (link to CI run, report or signed UAT sheet).
**Human checkpoint:** go/no-go meeting (product owner + developer + pilot IT admin).

---

## M17 — More UI languages

**PRD:** NFR-17. **Decisions:** A-18, B-114. Starts after 1.0; the plumbing and the languages of B-114 are M16 tasks, before UAT. **Goal:** nothing ManQI says to a user is English only.

- [ ] Server-made text: PDFs (move the hardcoded text of `src/server/pdf/` and the report titles to `t()` keys) and Web Push in the reader's language, with the translator passed as an argument; test two users with different languages.
- [ ] Errors: code and params for validation issues, CSV import errors and sync rejections, translated in the browser; `message` stays English.
- [ ] Docs: guides, OPERATIONS and KNOWN_LIMITATIONS; how to add a language, in `CONTRIBUTING.md`.

**Done when:** a user with the new language sees no English text from ManQI on the main screens, in PDFs, push messages or errors, and an English user sees no change.
**Human checkpoint:** a technician and a planner who speak the language use it on their own devices and confirm the terms; the developer reviews the migration and the offline start.

---

## 4. Defect Handling (all milestones)

| Severity | Examples | Rule |
|---|---|---|
| S1 | Data loss, cross-site data exposure, duplicate WOs/stock movements, lost offline evidence | Stop feature work; fix first; regression test mandatory. |
| S2 | Core workflow blocked, wrong KPI, sync/PM/IoT failure | Fix before milestone acceptance. |
| S3/S4 | Workaround exists / cosmetic | Track in issue list; schedule. |

Every fix starts with a failing test that reproduces the defect.
