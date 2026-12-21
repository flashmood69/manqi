# ManQI release notes

## 1.0.0-rc.2 — 2026-12-21 (release candidate)

The second release candidate of ManQI 1.0.0, tagged `v1.0.0-rc.2`, for user acceptance testing
with pilot users. It contains everything described under [1.0.0](#100--draft-not-released)
below and in [1.0.0-rc.1](#100-rc1--2026-12-21-release-candidate). Use it on test and pilot
servers; the final 1.0.0 follows the go/no-go decision (IMPLEMENTATION_PLAN M16), with any
fixes found in testing.

**New since rc.1**
- **A separate data disk** (`--data-dir`, DECISIONS B-113 point 6): `--data-dir /data` keeps the
  database, uploaded files and backups on a second disk mounted on `/data`, while the program
  stays on the system disk. The installer refuses a folder that is not a separately mounted
  disk listed in `/etc/fstab`, and Docker then waits for that disk at boot: if it is missing,
  ManQI does not start rather than starting with an empty database. On an installed server the
  data is moved there ([A separate data disk](OPERATIONS.md#a-separate-data-disk)).
- **Old images removed:** after each install or upgrade the installer removes the ManQI image
  the rebuild replaced, so the system disk does not fill up over many upgrades.

**Installing the release candidate**

On an Ubuntu server, with HTTPS (a certificate from your own certificate authority, see
[HTTPS](OPERATIONS.md#https)) and the data on a second disk:

```bash
curl -fsSLO https://raw.githubusercontent.com/flashmood69/manqi/main/deploy/install-ubuntu.sh
sudo bash install-ubuntu.sh --no-demo --data-dir /data --port 443 \
  --public-url https://manqi.example.com \
  --tls-cert /root/manqi-cert/fullchain.pem --tls-key /root/manqi-cert/manqi.key
```

Leave out the options you do not need: `--data-dir` without a second disk, `--tls-cert`,
`--tls-key` and `--port 443` without a certificate (then ManQI answers over HTTP on port 3000).
Leave out `--no-demo` on a test server to get the demo accounts (their password is printed and
saved in `/opt/manqi/demo-credentials.txt`). Elsewhere, check out the tag and follow
[OPERATIONS.md](OPERATIONS.md): `git clone https://github.com/flashmood69/manqi.git`, then
`git checkout v1.0.0-rc.2`.

**Upgrading from rc.1:** `sudo manqi-upgrade`. To move the data to a second disk afterwards,
run it a second time with the option: `sudo manqi-upgrade --data-dir /data`. Both steps are
needed because the upgrade starts with the installer of the version already installed, and
rc.1's installer does not know `--data-dir` yet.

**Moving to 1.0.0** when it is released: `sudo manqi-upgrade` on a server installed with the
script (the newest release then wins over the candidate), otherwise `git checkout v1.0.0` and
the steps of [Upgrading](OPERATIONS.md#upgrading). Data entered on the candidate is kept.

**Please check during testing**, and report what you find as a GitHub issue:
- the technician app in the field: offline work, sync, camera, push and installing the app,
  on the phones you use (HTTPS needed);
- each role's daily work with your own sites, assets and vocabulary;
- screen readers and zoom;
- the Windows Server service install on a clean machine, if you install natively on Windows.

Known limitations are listed [below](#known-limitations).

## 1.0.0-rc.1 — 2026-12-21 (release candidate)

The first release candidate, tagged `v1.0.0-rc.1`. Superseded by rc.2 above; upgrade with
`sudo manqi-upgrade`.

**New since the 1.0.0 draft**
- **Install and upgrade on Ubuntu with one script** (DECISIONS B-113): `deploy/install-ubuntu.sh`
  installs Docker, ManQI and PostgreSQL on Ubuntu 22.04 or newer, checks the ports, and starts
  everything. It installs the newest release tag. Later versions come with
  `sudo manqi-upgrade`, which backs up the database first and records each upgrade in
  `install-history.log`.
- **Demo data for every role**: `manqi seed --with-activity` (and the installer, unless
  `--no-demo`) adds the invented demo plant with one account per role and site, and work to
  explore: work orders in every status, requests, PM, spare parts with low stock, and sensors
  with readings and a rule that has fired.
- **Repository public, contributions paused** until release 1 has been tested in practice. Bug
  reports as GitHub issues are welcome (DECISIONS B-112).

## 1.0.0 — draft, not released

> **Draft.** This release is not tagged yet. The release candidate `v1.0.0-rc.2` above is being
> tested with pilot users; 1.0.0 follows the go/no-go decision (IMPLEMENTATION_PLAN M16). The
> date, the tag and any fixes from testing are added then.

The first release of ManQI: a self-hosted maintenance management system (CMMS) for small and
medium plants. It runs as one Node.js process with one PostgreSQL database, in Docker or as a
Linux or Windows service, and is free software under the MIT License.

### What it does

**Assets**
- A hierarchy per site: buildings, areas, lines, equipment and components.
- Asset types with their own custom fields, criticality, and the status Operational, Degraded,
  Down or Decommissioned.
- A maintenance history per asset: its work orders, preventive maintenance and status changes.
- QR labels, printed from ManQI, that open the asset on a phone, or the problem report for
  people without an account.
- Spare parts linked to the assets they fit.

**Requests and work orders**
- A request portal for staff without an account, reached from a label or a link; it can be
  published on its own, without the rest of ManQI.
- Requests routed by site and category to the right people.
- Work orders with priority (Critical, High, Medium, Low), assignment, planned start, due date
  and estimate; a backlog and a week view.
- The lifecycle Open, In progress, On hold (*Pending parts* when waiting for parts), Completed,
  Verified and Cancelled, with reasons where they matter.
- Checklists, notes, photos, labor, parts used, and problem, cause and remedy codes; a PDF
  report of each work order.

**Preventive maintenance**
- Schedules by calendar interval, by meter reading (from a counter sensor or a reading entered
  by hand), or by condition (a sensor rule with a PM template).
- Work orders generated when a schedule is due, once, even after a restart.
- Templates with checklists, a forecast of the coming work, and PM compliance with its due,
  on-time and late work shown.

**Technician app**
- Installable from the browser on Android and iPhone, no app store.
- *My work* stays on the phone: start, hold, complete, notes, labor, checklist, parts and photos
  all work without a connection and sync later, without overwriting what changed on the server.
- QR scanning with the camera, photo capture, and push notifications for new assignments and
  escalations.

**Spare parts**
- A catalog with stock per site, reorder points, receipts, adjustments, consumption and returns,
  each with its movement history.
- A low-stock list and a notification when a part falls to its reorder point.

**Sensors and alerts**
- Readings over MQTT (a built-in broker, or an existing one such as Mosquitto, HiveMQ or EMQX)
  and over a REST API with API keys.
- Rules on thresholds, with an optional duration, that raise alerts and can open work orders.
- Readings charts per asset; raw readings kept 90 days by default, hourly and daily summaries
  kept for trends.

**Dashboard and reports**
- A live dashboard of open and overdue work, overdue PM and asset health.
- Reports on MTTR, PM compliance and technician workload, with CSV and PDF export.
- Every list and report exports to CSV and JSON; the work-order list and the MTTR, PM
  compliance and workload reports also to PDF.

**Users and administration**
- The roles Admin, Manager, Technician and Requester, each user limited to their sites;
  enforced by the server, not only hidden in the screens.
- Local accounts, and optional single sign-on with one OpenID Connect provider (for example
  Microsoft Entra ID, Google or Keycloak).
- *Technician permissions*: whether technicians may create corrective work orders, and whether
  they may work on any work order of their sites.
- An audit log of every business and security change.
- CSV import of sites, users, assets, parts and stock, and sensors, with a dry run.
- Daily automatic backups (7 kept by default), a full export in open formats, and health
  endpoints for monitoring.

The screens are in English. Times are shown in each site's time zone.

### Requirements

| | |
|---|---|
| Database | PostgreSQL 18 or newer, no extensions or superuser rights needed |
| Server | Linux x64 or arm64 (Docker or native), or Windows Server 2019 or newer (native). Raspberry Pi 4 or 5 with 4 GB works for a smaller plant, best effort |
| Native installs | Node.js 26 or newer, and the PostgreSQL client tools (`pg_dump`) of the server's version or newer |
| Size | 2 vCPU, 4 GB RAM and 40 GB disk for 5 sites, 100 users and 300 sensors, ManQI and PostgreSQL together |
| Browsers | The latest two versions of Chrome, Edge, Firefox and Safari; Safari on iOS 16.4 or newer and Chrome on Android for the technician app |
| Network | HTTPS for phones (camera, installed app and push) |

### Installing

There is no earlier version, so there is nothing to upgrade. Install from the repository at the
release tag:

```bash
git clone https://github.com/flashmood69/manqi.git
cd manqi
git checkout v1.0.0
```

On an Ubuntu server, one script installs everything instead, and later versions come with
`sudo manqi-upgrade` ([Install on Ubuntu with one
script](OPERATIONS.md#install-on-ubuntu-with-one-script)):

```bash
curl -fsSLO https://raw.githubusercontent.com/flashmood69/manqi/main/deploy/install-ubuntu.sh
sudo bash install-ubuntu.sh --no-demo --public-url https://manqi.example.com
```

Otherwise follow [docs/OPERATIONS.md](OPERATIONS.md) for Docker Compose, Linux or Windows Server,
HTTPS, backups and the features that need IT (request portal, push, MQTT). The Docker image is
built on your machine from that folder; no image is published.

The user guides are in [docs/guides/](guides/): a technician quick start, a manager guide and an
admin guide.

### Known limitations

The full list, with workarounds, is in [docs/KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). In short:

- Reporting a problem needs a connection; the rest of the technician's work does not.
- A wrong labor entry cannot be corrected.
- Seven work and stock rules are fixed at their defaults; only the two technician permissions
  can be changed.
- The phone keeps only the work assigned to its user, together with the whole parts catalog.
- Searching work orders in all statuses at 200,000 work orders is slightly slower than the
  target (about 0.3 to 0.5 s).
- Not in this release: bills of materials beyond linking parts to assets, part reservations,
  several storerooms per site, purchasing, email notifications, other languages, Modbus and
  OPC-UA (planned as bridges to MQTT, not native protocols).

### How it was tested

- Automated tests on every change: unit tests (business rules fully covered), integration tests
  on PostgreSQL 18, browser tests on desktop and phone sizes, and a backup-and-restore check
  that restores both backup formats into empty databases.
- **Load** (DECISIONS B-105): the reference workload of 5 sites, 25 concurrent users, 20,000
  assets, 200,000 work orders and 300 sensors, on ManQI and PostgreSQL limited to 1 CPU each.
  Every target was met except the all-status search above; 50 readings a second were stored
  without loss, and bursts of 500 over REST.
- **Security** (B-107): a code review against the security rules, a dependency audit with no
  open findings, an image scan with every fixable high finding fixed, and 49 attacks by hand on
  sign-in, sites, roles, uploads, sync and sensors, all refused.
- **Accessibility** (B-108): automated WCAG 2.2 AA checks on every main screen and dialog, and a
  keyboard-only pass.
- **Installation** (B-109): from an empty folder to the dashboard in under a minute with Docker
  Compose and natively, not counting downloads of the base images and prerequisites.
- **Ubuntu install and upgrade** (B-113): the script on a fresh Ubuntu 24.04 (in WSL), from no
  Docker to the dashboard with the demo, then upgrades to a new tag, a re-run with nothing new,
  following `main`, and back to the newest release; taken ports and re-runs from a local copy
  were checked as well.
- **Licenses** (B-111): every one of the 328 packages a release ships is under an allowed
  license; their texts are in [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES), also in the image
  and at `/third-party-notices.txt`.

Still to be checked with people during UAT: the technician app in the field, screen readers and
zoom, and the Windows Server service install on a clean machine.

### License

ManQI is released under the [MIT License](../LICENSE). Contributions are paused until
release 1 has been tested in practice; bug reports as issues are welcome
([CONTRIBUTING.md](../CONTRIBUTING.md)). Report security problems privately as
[SECURITY.md](../SECURITY.md) describes.
