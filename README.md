# ManQI

ManQI is a self-hosted maintenance management system (CMMS): assets, work orders, preventive maintenance, spare parts, an offline-capable technician app (PWA), and sensor data over MQTT/REST with rules and alerts. It runs as one Node.js process with one PostgreSQL database.

> **Status: early development.** Milestone M1 (foundation) is complete: the server, database layer, app shell, tests, Docker and CI are in place, but there are no user-facing features yet. Don't use it in production. See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for what comes next.

## Requirements

- **Node.js 26** or newer: <https://nodejs.org>
- **Docker** with Compose, for the PostgreSQL 18 database during development. Step-by-step guides: [Windows](docs/dev/docker-on-windows.md), [Linux](docs/dev/docker-on-linux.md).
- **PostgreSQL 18 client tools** (`pg_dump`) on `PATH`, or `MANQI_PG_DUMP` set to it: backups use it, and so do the backup integration tests. Linux: `postgresql-client-18` from the PostgreSQL apt repository. Windows: the PostgreSQL 18 installer with only *Command Line Tools*, or the zip of binaries from EnterpriseDB unpacked anywhere with its `bin` folder on `PATH`.
- **Git**

## Run it locally (development)

```bash
git clone https://github.com/flashmood69/manqi.git
cd manqi
npm ci
```

Create your local settings from the template. It already contains working development values.

```bash
cp .env.example .env
```

On Windows PowerShell use `Copy-Item .env.example .env`.

Start the database, then the app:

```bash
docker compose up -d postgres
npm run dev
```

Open <http://localhost:5173>. `npm run dev` runs the server (restarted when you change code, port 3000) and the Vite dev server (port 5173, with hot reload), which forwards `/api` and `/health` to the server. The database schema is migrated automatically at start-up. Stop with `Ctrl+C`, and stop the database with `docker compose stop` when you are done.

Check that everything is up: <http://localhost:5173/health/ready> should report `"status":"ready"`.

## Run the tests

PostgreSQL must be running (`docker compose up -d postgres`).

| Command | What it runs |
|---|---|
| `npm test` | Unit tests (fast, no database needed) |
| `npm run test:int` | Integration tests against PostgreSQL. Each test file gets its own database, copied from a migrated template; nothing is left behind. |
| `npm run check` | Everything required before a change is done: Biome (lint and format), `tsc`, unit tests with coverage, integration tests |
| `npm run test:e2e` | Browser tests with Playwright on the real server (desktop and phone sizes) |
| `npm run test:restore` | Backup and restore check: exports a seeded instance, restores it into empty databases and compares everything (needs `pg_dump`, `psql` and `pg_restore`) |

Before the first `npm run test:e2e`, install Playwright's browsers once:

```bash
npx playwright install chromium webkit
```

On Windows, Playwright's WebKit build needs a system library that is usually missing, so the iPhone/Safari project only runs on Linux, macOS and in CI. Desktop and phone-size Chromium run everywhere.

## Run with Docker Compose (app + database)

```bash
docker compose up -d --build
```

Open <http://localhost:3000>. This builds the ManQI image and starts it together with PostgreSQL 18. Data is kept in Docker volumes across restarts.

| Task | Command |
|---|---|
| See what is running | `docker compose ps` |
| Follow the app log (JSON lines) | `docker compose logs -f manqi` |
| Open a SQL prompt | `docker compose exec postgres psql -U manqi` |
| Stop and remove the containers, keep the data | `docker compose down` |
| **Delete everything, including the data** | `docker compose down -v` |

Without a `.env` file, Compose uses development defaults. For anything beyond a try-out, set at least `POSTGRES_PASSWORD` (letters and digits) and `MANQI_PUBLIC_URL` (the address users open ManQI with) in `.env`. All settings are described in [.env.example](.env.example).

## First start: create the first administrator

On an empty database, ManQI prints a one-time setup token in its log (a warning starting with `First-run setup:`; with Compose, `docker compose logs manqi`). Open `/setup` on ManQI (with `npm run dev`: <http://localhost:5173/setup>), enter the token, your name, email and a password of at least 12 characters. You are then signed in as administrator. The token changes at every restart and stops working once the first account exists.

Alternatively, or to regain access when no administrator can sign in, create an administrator from the command line. It prints a temporary password that must be changed at first sign-in:

```bash
npm run manqi -- create-admin --email admin@example.com --name "Plant Admin"
```

With Compose: `docker compose exec manqi node src/server/cli.ts create-admin --email admin@example.com --name "Plant Admin"`.

## Other ways to run it

- **Without Docker for the app:** `npm run build:web`, then `npm start` serves the built app on port 3000 (PostgreSQL from `MANQI_DATABASE_URL`).
- **As a service:** a systemd unit ([deploy/manqi.service](deploy/manqi.service)) and a Windows service definition for WinSW ([deploy/manqi-winsw.xml](deploy/manqi-winsw.xml)); the full steps are in [docs/OPERATIONS.md](docs/OPERATIONS.md).
- **Command line:** `npm run manqi -- migrate` applies database migrations by hand (useful with `MANQI_AUTO_MIGRATE=false`).

## Documentation

| Document | Contents |
|---|---|
| [docs/PRD.md](docs/PRD.md) | Product requirements |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How ManQI is built: stack, database rules, API conventions, deployment, testing |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture and product decisions with their reasons |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | Milestones and tasks |
| [docs/guides/](docs/guides/) | For users: [technician quick start](docs/guides/technician-quick-start.md), [manager guide](docs/guides/manager-guide.md), [admin guide](docs/guides/admin-guide.md) |
| [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md) | What release 1 does not do yet, or does more slowly than its targets |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Running ManQI: install (Docker, Linux, Windows Server), HTTPS, backups and restore, full export, upgrades, troubleshooting, and the features that need IT (request portal, push, MQTT) |
| [CLAUDE.md](CLAUDE.md) | Working rules for contributors and coding agents |

## Contributing

Every commit must be signed off under the [Developer Certificate of Origin](https://developercertificate.org) (`git commit -s`), see [DECISIONS B-17](docs/DECISIONS.md). Code follows the rules in [CLAUDE.md](CLAUDE.md), and `npm run check` must pass. A full `CONTRIBUTING.md` will follow.

## License

[MIT](LICENSE). The third-party software a release contains, with its licenses, is listed in
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) (also in the Docker image and at
`/third-party-notices.txt` of a running ManQI).
