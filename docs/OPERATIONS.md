# ManQI Operations Guide

How to install, secure, back up, restore and upgrade ManQI, and what to do when something goes
wrong. Developers start with `README.md`; this guide is for whoever runs ManQI for a plant.
What to do inside the app is in the user guides: [admin](guides/admin-guide.md),
[manager](guides/manager-guide.md) and [technician](guides/technician-quick-start.md).

| Section | For |
|---|---|
| [Before you start](#before-you-start) | Requirements and the four things to decide first |
| [Install on Ubuntu with one script](#install-on-ubuntu-with-one-script) | An Ubuntu server: install in one step, upgrade with `sudo manqi-upgrade`; optional demo data for testing |
| [Install with Docker Compose](#install-with-docker-compose) | A Linux or Windows host with Docker |
| [Install on Linux](#install-on-linux) | A native systemd service |
| [Install on Windows Server](#install-on-windows-server) | A native Windows service, with the PostgreSQL installer |
| [First sign-in](#first-sign-in) | Every installation |
| [HTTPS](#https) | Every real installation |
| [Using an existing PostgreSQL server](#using-an-existing-postgresql-server) | Installations where IT runs PostgreSQL |
| [Backups](#backups) | What ManQI backs up, and what you must copy elsewhere |
| [Restoring a backup](#restoring-a-backup) | After a failed upgrade, a lost database or a move |
| [Full export](#full-export) | Leaving ManQI, or moving it with open formats |
| [Upgrading](#upgrading) | Every new version |
| [Troubleshooting](#troubleshooting) | Start-up errors, health checks, lost access |
| [Single sign-on](#single-sign-on-oidc) | Signing in through Microsoft Entra ID, Keycloak, Google or another OpenID Connect provider (optional) |
| [Publishing the request portal](#publishing-the-request-portal), [real-time updates](#real-time-updates-behind-a-reverse-proxy), [push](#push-notifications), [installing the app](#installing-the-app), [MQTT](#connecting-sensors-over-mqtt), [PDF reports](#pdf-reports) | Features that need something from IT |

Every setting is an environment variable, described in [.env.example](../.env.example) and in
ARCHITECTURE §14. Everything else is set by admins in the app.

## Before you start

**Requirements**

| | |
|---|---|
| PostgreSQL | 18 or newer; no extensions or superuser rights for ManQI itself (DECISIONS A-19) |
| Node.js | 26 or newer (native installs only; the Docker image has its own) |
| `pg_dump` | The PostgreSQL client tools of the server's major version or newer, on the ManQI machine (the Docker image and the PostgreSQL packages include them) |
| Machine | For 5 sites, 100 users and 300 sensors: 2 vCPU, 4 GB RAM, 40 GB disk for ManQI and PostgreSQL together. Measured in M16 (DECISIONS B-105): after five years of such use the database is about 6.5 GB, 90 days of readings included; keep room for the backups too |
| Network | Phones and PCs reach ManQI over HTTPS; sensors reach the MQTT port if you use MQTT |

**Decide first**

1. **The address users open,** e.g. `https://manqi.example.com`. It goes into
   `MANQI_PUBLIC_URL`, QR labels and push messages. Changing it later means reprinting labels.
2. **How HTTPS is done:** a reverse proxy you already run (recommended), or ManQI's built-in
   HTTPS with a certificate file. Phones need HTTPS for the camera, the installed app and push.
   See [HTTPS](#https).
3. **Where data lives.** `MANQI_DATA_DIR` holds uploaded files (photos, documents) and, by
   default, the database backups. Put backups on another disk with `MANQI_BACKUP_DIR` if you
   can, and plan a copy of both to another machine.
4. **Which PostgreSQL.** One that comes with this install (Docker, or installed next to
   ManQI), or a server IT already runs ([Using an existing PostgreSQL
   server](#using-an-existing-postgresql-server)).

**Getting ManQI.** ManQI is installed from its source repository:
`git clone https://github.com/flashmood69/manqi.git`, then `git checkout <version tag>` (or stay
on `main` before the first tag). The Docker image is built from that folder on your machine. The
same folder serves the native installs. On Ubuntu, the [one-script
install](#install-on-ubuntu-with-one-script) does all of this.

## Install on Ubuntu with one script

`deploy/install-ubuntu.sh` does the [Docker Compose install](#install-with-docker-compose) on an
Ubuntu server (22.04 or newer, amd64 or arm64), from Docker itself to signing in, and installs
the command `manqi-upgrade` for every later upgrade and `manqi-cert` for the HTTPS certificate
(DECISIONS B-113).

**A company installation** starts empty and gets the newest release:

```bash
curl -fsSLO https://raw.githubusercontent.com/flashmood69/manqi/main/deploy/install-ubuntu.sh
sudo bash install-ubuntu.sh --no-demo --public-url https://manqi.example.com
```

**A test or evaluation server** gets an invented demo plant with a **demo account for every
role** and sample work, so testers can explore ManQI right away. Leave out `--no-demo`; add
`--ref main` to follow the newest development state instead of the newest release.

Download the script and then run it, as above: piped straight into `sudo bash`, a command inside
the script can read the rest of the script as its input.

**What it does:** installs Docker Engine and the Compose plugin from Docker's repository (plus
git, curl and openssl), clones ManQI into `/opt/manqi`, picks the version (below), writes `.env`
with a random database password and the server's address, checks the host ports, builds the
image, starts PostgreSQL and ManQI, and waits until ManQI answers. On a new installation it then
loads the demo (`manqi seed --with-activity`), or with `--no-demo` prints the setup token for
[First sign-in](#first-sign-in).

**Options** (`--help` lists them): `--ref` (below), `--public-url` (default
`http://<server IP>:3000`), `--port`, `--dir` (default `/opt/manqi`), `--name` (the PDF report
header), `--tls-cert` (and `--tls-key`) for [built-in HTTPS](#https-with-your-own-certificate-authority-manqi-cert), `--no-demo`, `--no-backup`,
`--data-dir` ([a separate data disk](#a-separate-data-disk)).

**Which version.** By default the newest release tag (`v1.2.0`); a pre-release such as
`v1.0.0-rc.1` only while no release exists, and `main` while there are no tags at all. Another
`--ref` (a branch, tag or commit) is remembered in `/opt/manqi/.install-ref`: later upgrades
follow it until another `--ref` is given. A branch moves to its newest commit at every upgrade; a
tag stays where it is.

### Upgrading with `manqi-upgrade`

```bash
sudo manqi-upgrade                  # to the newest release (or what --ref was set to)
sudo manqi-upgrade --ref v1.2.0     # to a given version, remembered for later upgrades
```

It runs the installer again from the installation and:

1. backs up the database with the running version (as `manqi backup` does: into the backup
   directory shown on *Admin → System*). If the backup fails it stops and changes nothing;
   `--no-backup` skips it;
2. fetches the version and continues with that version's own installer;
3. rebuilds the image (this also applies the base image's security updates, so running it with
   no new version is useful too), restarts ManQI, which applies database changes and saves its
   own backup before them, and waits until it answers;
4. prints `upgraded from v1.1.0 to v1.2.0` and adds the line to `/opt/manqi/install-history.log`.

Read the release notes first, as for any [upgrade](#upgrading). **To go back,** install the
previous version (`sudo manqi-upgrade --ref <previous>`, the log names it) and
[restore](#restoring-a-backup) the backup saved before the upgrade.

**"would clobber existing tag".** An upgrade from rc.5 or earlier stops with this message, before
changing anything, when a release tag was replaced on GitHub after the installation. Refresh the
tags once, then upgrade again; later versions do this themselves:

```bash
sudo git -C /opt/manqi fetch --tags --force --prune origin
```

`.env` and all data are kept, and the demo is never loaded into an installation that has users.
To change a setting, edit `/opt/manqi/.env` and run `sudo manqi-upgrade` (or
`docker compose up -d` in `/opt/manqi`). **To start over** (this deletes all data):
`cd /opt/manqi && sudo docker compose down -v`, then `sudo manqi-upgrade`.

### A separate data disk

Everything that grows with use (the database, uploaded files, the automatic backups) lives in
Docker's volumes, in `/var/lib/docker` on the system disk. On a server with a second disk for
data, give `--data-dir`, e.g. `--data-dir /data`: Docker then keeps them in `/data/docker`.
`/opt/manqi` (code, `.env`, certificate) stays on the system disk, and so do the Docker images
and build cache, a few GB that do not grow with use (Docker 29 and newer keep them in
`/var/lib/containerd`). After each upgrade the installer removes the ManQI image the rebuild
replaced, so they do not pile up.

The installer checks that the folder is on a separately mounted filesystem listed in
`/etc/fstab`, and refuses otherwise: an unmounted disk leaves an empty `/data` on the system
disk, where ManQI would start with a new, empty database. It writes `data-root` into
`/etc/docker/daemon.json` (other settings there are kept) and makes Docker require the disk
(`RequiresMountsFor` in `/etc/systemd/system/docker.service.d/manqi-data-dir.conf`): when the
disk is missing at boot, Docker and ManQI do not start, instead of starting empty. Docker
remembers the setting; give it once.

**Preparing the disk.** Look at it first (`lsblk -f`, `df -h`, `findmnt /data`). If it already
has a filesystem mounted on `/data` through `/etc/fstab`, nothing is needed. If it is new and
empty, check its name and size in `lsblk -f`; then (this erases the disk, here `/dev/sdb`):

```bash
sudo mkfs.ext4 -L manqi-data /dev/sdb
sudo mkdir -p /data
echo 'LABEL=manqi-data /data ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /data && df -h /data
```

`nofail` keeps a missing disk from stopping the boot, so the server stays reachable over SSH;
Docker still refuses to start without it (see above).

**On an existing installation,** `sudo manqi-upgrade --data-dir /data` moves the data: it stops
ManQI, copies Docker's data folder to the disk, restarts Docker there and starts ManQI again.
The old copy stays in `/var/lib/docker`; delete it once ManQI shows your data.

The backups are then on the same disk as the database: they protect against mistakes and failed
upgrades, not against losing that disk. Keep a copy elsewhere ([Backups](#backups)), e.g. the
virtual machine's own backup.

### Ports

ManQI uses 3000 (`MANQI_HOST_PORT`), MQTT 1883 (`MANQI_MQTT_HOST_PORT`, 8883 with TLS) and
PostgreSQL 5432 on `127.0.0.1` only (`MANQI_POSTGRES_HOST_PORT`). If another program already
listens on the PostgreSQL port, often a PostgreSQL installed on the server, the script publishes
it on the next free port from 5433 and writes that to `.env`; nothing outside the server connects
to it. If the ManQI or MQTT port is taken, it stops before starting anything and says which
setting to change: users and sensors connect to those, so they are never moved silently.

### HTTPS with your own certificate authority (`manqi-cert`)

Over plain HTTP everything works in a PC browser. Phones need HTTPS for the camera, the installed
app, offline work and push. Where the organization runs its own certificate authority (for
example Active Directory Certificate Services), the command `manqi-cert` does the certificate
work (`deploy/manqi-cert.sh`). Or put your reverse proxy in front of port 3000 ([HTTPS](#https)).

**Getting a certificate, and renewing it,** is the same three steps:

1. On the server:

   ```bash
   sudo manqi-cert request
   ```

   It makes a new private key that never leaves the server (`/var/lib/manqi-cert`, root only)
   and the request `manqi.csr` in your home folder, for the host of `MANQI_PUBLIC_URL`, and prints
   the next commands with your user and the server's name filled in.
2. On a Windows PC in the domain, after copying `manqi.csr` there:

   ```powershell
   certreq -submit -attrib "CertificateTemplate:WebServer" manqi.csr manqi.cer manqi.p7b
   ```

   certreq asks which CA to use; `manqi.p7b` holds the certificate with its whole chain. Copy it
   back to your home folder on the server. (If the CA holds the request for approval, fetch it
   once issued with `certreq -retrieve <number> manqi.cer manqi.p7b`.)
3. On the server:

   ```bash
   sudo manqi-cert install ~/manqi.p7b
   ```

**Before changing anything,** `install` checks that the certificate belongs to a key on the
server, is for ManQI's address, is a server certificate, is valid now and for at most 825 days
(iPhones refuse longer ones; `--force` accepts it anyway), and that its chain reaches the CA. It
then keeps the old certificate, restarts ManQI (a few seconds without service), checks that
ManQI answers with the new one, and **puts the old one back** if it does not. It also takes a
`.pfx` exported on Windows with its private key (it asks for the password), or PEM and `.cer`
files, with `--key` for a key made elsewhere. `sudo manqi-cert status` shows the certificate in
use and the days left.

**On a new server,** make the request before installing, then give the certificate to the
installer, which runs the same checks:

```bash
curl -fsSLO https://raw.githubusercontent.com/flashmood69/manqi/main/deploy/manqi-cert.sh
sudo bash manqi-cert.sh request --name manqi.example.com
```

```bash
sudo bash install-ubuntu.sh --no-demo --port 443 --public-url https://manqi.example.com --tls-cert ~/manqi.p7b
```

**An installation on plain HTTP:** set `MANQI_PUBLIC_URL=https://…` and `MANQI_HOST_PORT=443`
in `/opt/manqi/.env`, then `sudo manqi-upgrade --tls-cert ~/manqi.p7b`.

The certificate and key end up in `/opt/manqi/certs`, `compose.override.yaml` turns built-in
HTTPS on, and MQTT then uses TLS on port 8883. Devices must trust the organization's root CA:
domain PCs usually do through Group Policy; phones through device management, or by installing
the root certificate by hand (on an iPhone also under *Certificate Trust Settings*).

### The demo

The script prints the demo accounts and their shared password and saves them in
`/opt/manqi/demo-credentials.txt` (root only).

| Account | Role | Sites |
|---|---|---|
| `admin@example.com` | Admin | All |
| `manager.riverside@example.com` | Manager | Riverside Plant |
| `manager.hillside@example.com` | Manager | Hillside Warehouse |
| `tech.riverside@example.com`, `tech2.riverside@example.com` | Technician | Riverside Plant |
| `tech.hillside@example.com` | Technician | Hillside Warehouse |
| `requester@example.com` | Requester | Both |

The demo includes work orders in every status, requests (converted, rejected, waiting for
review), spare parts with low stock, PM templates and schedules (the PM job creates the first
preventive work orders within a minute), and sensors with two days of readings and a rule that
has fired. Everything is invented. To try the [sensor connection](#connecting-sensors-over-mqtt),
create an API key as admin (*Admin → API keys*) and run `npm run simulate` from a PC with the
source. Before real use, change the demo passwords or disable the demo accounts
(*Admin → Users*), or start again with `--no-demo`.

## Install with Docker Compose

ManQI and PostgreSQL 18 run as two containers. This works on any Linux server with Docker
Engine and the Compose plugin, and on Windows with Docker Desktop (for Windows, see
[dev/docker-on-windows.md](dev/docker-on-windows.md) for installing Docker itself).

1. **Get ManQI** (see *Getting ManQI* above) and open a terminal in its folder.
2. **Create `.env`** next to `compose.yaml` with at least:

   ```dotenv
   # Letters and digits only: it is placed in a connection URL.
   POSTGRES_PASSWORD=ChooseALongRandomPassword42
   MANQI_PUBLIC_URL=https://manqi.example.com
   ```

   Add any other setting from [.env.example](../.env.example) that you need, e.g.
   `MANQI_TRUST_PROXY` behind a reverse proxy, `MANQI_PORTAL_URL`, `MANQI_INSTALLATION_NAME`,
   `MANQI_HOST_PORT` (default 3000) or `MANQI_MQTT_MODE`. Keep `.env` readable only by the
   administrators of the host: it holds the database password.
3. **Start it:**

   ```bash
   docker compose up -d --build
   docker compose ps
   ```

   Both services must show `running (healthy)`. ManQI answers on port 3000 of the host
   (`MANQI_HOST_PORT`); put your HTTPS proxy in front of it. PostgreSQL is published on
   `127.0.0.1` only.
4. Continue with [First sign-in](#first-sign-in).

**Data.** The database is in the Docker volume `manqi_postgres-data`; uploaded files and
backups are in `manqi_manqi-data` (`/data` in the container). `docker compose down` keeps them;
`docker compose down -v` **deletes them**.

**Backups on another disk.** Mount a host folder into the container and point
`MANQI_BACKUP_DIR` at it. Create `compose.override.yaml` next to `compose.yaml` (Compose reads it
automatically):

```yaml
services:
  manqi:
    volumes:
      - /mnt/backup-disk/manqi:/backups
```

Add `MANQI_BACKUP_DIR=/backups` to `.env`, give the folder to the container's user
(`sudo chown 1000:1000 /mnt/backup-disk/manqi`; on SELinux systems write `:/backups:Z`), and run
`docker compose up -d` again. The System page then shows the new directory and its free space.

**Commands in the container.** The `manqi` command line runs inside the container, e.g.
`docker compose exec manqi node src/server/cli.ts backup`.

## Install on Linux

ManQI runs as the systemd service `manqi` under its own user, with PostgreSQL 18 on the same
machine. The commands are for Debian and Ubuntu; other distributions need the same pieces from
their own package sources.

1. **PostgreSQL 18** from the PostgreSQL project's repository (distributions often ship an older
   version):

   ```bash
   sudo apt install -y postgresql-common
   sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
   sudo apt install -y postgresql-18
   ```

   This also installs `psql`, `pg_dump` and `pg_restore` 18.
2. **A database for ManQI:** a role that owns one database. Choose a password of letters and
   digits when asked.

   ```bash
   sudo -u postgres createuser --pwprompt manqi
   sudo -u postgres createdb --owner=manqi --encoding=UTF8 --template=template0 manqi
   ```

3. **Node.js 26**, e.g. from NodeSource (installs `/usr/bin/node`, which the service file uses):

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_26.x -o nodesource_setup.sh
   sudo bash nodesource_setup.sh
   sudo apt install -y nodejs git
   node --version
   ```

4. **ManQI in `/opt/manqi`,** built as your own user (the service only reads it). The web app is
   built with the development tools, which are removed afterwards:

   ```bash
   sudo install -d -o "$USER" /opt/manqi
   git clone https://github.com/flashmood69/manqi.git /opt/manqi
   cd /opt/manqi
   git checkout <version tag>
   npm ci
   npm run build:web
   npm prune --omit=dev
   ```

5. **The service user, data directory and settings:**

   ```bash
   sudo useradd --system --home /var/lib/manqi --shell /usr/sbin/nologin manqi
   sudo install -d -o manqi -g manqi -m 750 /var/lib/manqi
   sudo install -d -m 750 -g manqi /etc/manqi
   sudo install -m 640 -g manqi /dev/null /etc/manqi/manqi.env
   sudoedit /etc/manqi/manqi.env
   ```

   with at least:

   ```dotenv
   MANQI_DATABASE_URL=postgres://manqi:YourDatabasePassword@localhost:5432/manqi
   MANQI_PUBLIC_URL=https://manqi.example.com
   MANQI_DATA_DIR=/var/lib/manqi
   ```

   `pg_dump` is found on `PATH`. To keep backups on another disk, add
   `MANQI_BACKUP_DIR=/mnt/backup-disk/manqi`, create that folder owned by `manqi`, and add it to
   `ReadWritePaths=` in the service file (the service may write only to listed folders).
6. **The service:**

   ```bash
   sudo cp /opt/manqi/deploy/manqi.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now manqi
   systemctl status manqi
   journalctl -u manqi -f
   ```

   ManQI listens on port 3000 (`MANQI_PORT`). Open it in the firewall only for your HTTPS proxy,
   or for the users if ManQI does HTTPS itself.
7. Continue with [First sign-in](#first-sign-in).

**Commands** (`create-admin`, `backup`, `migrate`) run as the service user with its settings:

```bash
cd /opt/manqi
sudo -u manqi node --env-file=/etc/manqi/manqi.env src/server/cli.ts backup
```

## Install on Windows Server

ManQI runs as the Windows service *ManQI*, with PostgreSQL 18 from its official installer on
the same machine. Run every command in **PowerShell as Administrator**. The paths below are
the ones `deploy/manqi-winsw.xml` expects; if you change them, change them there too.

1. **PostgreSQL 18.** Download the Windows installer from
   <https://www.postgresql.org/download/windows/> (built by EnterpriseDB) and run it. Keep the
   defaults (port 5432, service `postgresql-x64-18`), choose a password for the `postgres`
   superuser and write it down. *Stack Builder* is not needed.
2. **A database for ManQI.** The tools are in `C:\Program Files\PostgreSQL\18\bin`, which the
   installer does not add to `PATH`. Each command asks for the `postgres` password; the first one
   also asks for the new `manqi` role's password (letters and digits):

   ```powershell
   $pg = "C:\Program Files\PostgreSQL\18\bin"
   & "$pg\createuser.exe" -U postgres --pwprompt manqi
   & "$pg\createdb.exe" -U postgres --owner=manqi --encoding=UTF8 --template=template0 manqi
   ```

3. **Node.js 26:** the Windows installer (`.msi`, x64) from <https://nodejs.org/>, with the
   default options. It installs to `C:\Program Files\nodejs`, which the service file uses. Also
   install **Git for Windows** from <https://git-scm.com/download/win>. Open a new PowerShell
   window afterwards so both are on `PATH`.
4. **ManQI in `C:\ManQI\app`:**

   ```powershell
   New-Item -ItemType Directory -Force C:\ManQI\data
   git clone https://github.com/flashmood69/manqi.git C:\ManQI\app
   Set-Location C:\ManQI\app
   git checkout <version tag>
   npm ci
   npm run build:web
   npm prune --omit=dev
   ```

5. **Settings** in `C:\ManQI\manqi.env` (one `NAME=value` per line, no quotes), readable only by
   administrators and the service:

   ```dotenv
   MANQI_DATABASE_URL=postgres://manqi:YourDatabasePassword@localhost:5432/manqi
   MANQI_PUBLIC_URL=https://manqi.example.com
   MANQI_DATA_DIR=C:\ManQI\data
   MANQI_PG_DUMP=C:\Program Files\PostgreSQL\18\bin\pg_dump.exe
   ```

   ```powershell
   notepad C:\ManQI\manqi.env
   icacls C:\ManQI\manqi.env /inheritance:r /grant:r "Administrators:F" "SYSTEM:R"
   ```

   `MANQI_PG_DUMP` is required here because `pg_dump` is not on `PATH`. To keep backups on
   another disk, add e.g. `MANQI_BACKUP_DIR=D:\ManQI-backups`.
6. **The service** with WinSW (MIT licensed): download `WinSW-x64.exe` from
   <https://github.com/winsw/winsw/releases> (version 2.12 or newer), then:

   ```powershell
   Copy-Item "$env:USERPROFILE\Downloads\WinSW-x64.exe" C:\ManQI\manqi.exe
   Copy-Item C:\ManQI\app\deploy\manqi-winsw.xml C:\ManQI\manqi.xml
   Set-Location C:\ManQI
   .\manqi.exe install
   .\manqi.exe start
   .\manqi.exe status
   ```

   The service runs as *Local System*, starts automatically after PostgreSQL, and restarts
   after a crash. Its log (JSON lines) is `C:\ManQI\manqi.out.log`.
7. **Firewall.** Open port 3000 (`MANQI_PORT`) only if users reach ManQI directly; with IIS in
   front (see [HTTPS](#https)), open 443 for IIS instead. For MQTT sensors, open 1883 (or 8883
   with TLS) to the gateways' network:

   ```powershell
   New-NetFirewallRule -DisplayName "ManQI" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
   ```

8. Continue with [First sign-in](#first-sign-in).

**Commands** (`create-admin`, `backup`, `migrate`) use the same settings file:

```powershell
Set-Location C:\ManQI\app
node --env-file=C:\ManQI\manqi.env src\server\cli.ts backup
```

## First sign-in

On an empty database ManQI writes a one-time setup token to its log, in a warning that starts
with `First-run setup:`:

| Install | Where to find it |
|---|---|
| Docker | `docker compose logs manqi` |
| Linux | `journalctl -u manqi` |
| Windows | `C:\ManQI\manqi.out.log` |

Open `MANQI_PUBLIC_URL/setup`, enter the token, your name, email and a password of at least 12
characters. You are signed in as the first administrator. The token changes at every restart
and stops working once the first account exists.

Instead, or when no administrator can sign in any more, create an administrator from the
command line (see *Commands* in each install section). It prints a temporary password that
must be changed at first sign-in:

```bash
node src/server/cli.ts create-admin --email admin@example.com --name "Plant Admin"
```

Then, as administrator: create the sites (*Admin → Sites*), the users, and look at
*Admin → System*: it shows the version, the database, the jobs and whether backups work.

## Single sign-on (OIDC)

Optional. Users can sign in through one OpenID Connect provider (Microsoft Entra ID, Keycloak,
Authentik, Google; an LDAP or Active Directory directory through such a provider). Without a
provider ManQI works exactly as before. The password sign-in always stays on the sign-in page,
so a local administrator can sign in when the provider is down or misconfigured.

**Before:** set `MANQI_PUBLIC_URL` to the address users open, over HTTPS. The redirect URI to
register at the provider is `MANQI_PUBLIC_URL/api/v1/auth/oidc/callback`; *Admin → Single
sign-on* shows it. There is no environment variable for SSO.

**At the provider:** register a web application (a "confidential client") with that redirect
URI, the scopes `openid email profile`, and authorization code flow. ManQI always uses PKCE.
Note the issuer URL, client ID and client secret. For Microsoft Entra ID use the
tenant-specific issuer `https://login.microsoftonline.com/<tenant id>/v2.0` and add the
optional ID-token claim `email`. Step-by-step examples for Keycloak and Entra ID:
[docs/dev/oidc-keycloak.md](dev/oidc-keycloak.md).

**In ManQI** (*Admin → Single sign-on*, administrators only): enter the issuer URL and use *Test
discovery*, then the client ID, the secret and the button label, and turn the provider on. The
secret is stored in the ManQI database (so it is in the database backups: protect them as you
protect the server) and is never shown again; leave the field empty to keep it.

**How people are matched:**

- The first SSO sign-in finds the ManQI user with the same email address (case does not matter)
  and links that user to the provider account. From then on the link counts, not the email:
  changing an email at the provider cannot move anyone into another ManQI account.
- The email must be marked verified by the provider. Entra ID does not send that mark; turn on
  *Trust email addresses without "email_verified"* for it, and only for a provider whose email
  addresses you control.
- Disabled users cannot sign in through SSO either.
- People without a ManQI account are refused, unless *Create accounts for new users* is on:
  then a person whose email domain is in *Allowed email domains* gets an account with the chosen
  role (Technician or Requester) and **no sites**. Assign their sites in *Admin → Users*.
- *Admin → Users* shows who is linked. *Unlink* removes the link (for example after a
  provider account was replaced); the next SSO sign-in links by email again.
- Linked users keep their ManQI password, if they have one. Accounts created through SSO have
  none until an administrator sets a temporary password.

**Signing out** of ManQI does not sign out of the provider. On shared tablets turn on *Always ask
for the provider password*, or the next person's click on *Sign in with …* may sign in the
previous one.

**Audit log:** `auth.login` (with `method: oidc`), `user.sso_link`, `user.sso_unlink`,
`user.create` (`via: sso`) and `auth.sso_failed` (refused sign-ins with the reason). Technical
failures (provider down, invalid token) are in the server log only.

**Recovery:** if SSO is broken, sign in with a local administrator's password and fix or turn off
the provider on *Admin → Single sign-on*. If no administrator knows a password, run
`create-admin` (see [First sign-in](#first-sign-in)): it works whatever the SSO settings are.

## HTTPS

Run ManQI over HTTPS on every real installation: phones need it for the camera, the installed
app and push notifications, and passwords must not travel in clear text. Two ways:

**A reverse proxy (recommended).** The proxy holds the certificate and forwards to ManQI on
port 3000 over the local network. Use the one you already run:

- **Caddy** gets and renews certificates by itself:

  ```caddy
  manqi.example.com {
  	reverse_proxy 127.0.0.1:3000
  }
  ```

- **nginx:**

  ```nginx
  server {
      listen 443 ssl;
      http2 on;
      server_name manqi.example.com;
      ssl_certificate     /etc/ssl/manqi.example.com/fullchain.pem;
      ssl_certificate_key /etc/ssl/manqi.example.com/privkey.pem;
      # Files up to 10 MB are uploaded (photos, documents).
      client_max_body_size 12m;

      location / {
          proxy_pass http://127.0.0.1:3000;
          proxy_set_header Host              $host;
          proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto $scheme;
      }
  }
  ```

- **IIS** on Windows Server: install *URL Rewrite* and *Application Request Routing*, enable
  the proxy as described under [IIS](#iis-url-rewrite--application-request-routing), create a
  site with the HTTPS binding for `manqi.example.com`, and add one rewrite rule that sends every
  path to `http://localhost:3000/{R:1}`. Turn response buffering off for `/api/v1/events`
  ([Real-time updates](#real-time-updates-behind-a-reverse-proxy)).

With any proxy:

- set `MANQI_PUBLIC_URL` to the `https://` address;
- set `MANQI_TRUST_PROXY` to the address ManQI sees the proxy's requests come from (`127.0.0.1`
  for a proxy on the same machine; for Docker, the gateway of the `manqi_default` network, shown
  by `docker network inspect manqi_default`), so the login and portal rate limits see real
  clients;
- allow request bodies of at least 12 MB (ManQI takes files up to 10 MB), and leave
  `/api/v1/events` unbuffered;
- keep port 3000 closed to everything but the proxy.

**Built-in HTTPS.** Set `MANQI_TLS_CERT_FILE` and `MANQI_TLS_KEY_FILE` to PEM files the service
can read (certificate chain and private key), and `MANQI_PUBLIC_URL` to the `https://` address
with its port (e.g. `https://manqi.example.com:3000`, or `MANQI_PORT=443` where the service may
use it). The embedded MQTT broker then uses TLS too, on port 8883. ManQI reads the files at
start-up only: **restart it after each certificate renewal**. On a server installed with
`deploy/install-ubuntu.sh`, `manqi-cert` does all of this, including the restart
([HTTPS with your own certificate authority](#https-with-your-own-certificate-authority-manqi-cert)).

## Using an existing PostgreSQL server

ManQI can use a PostgreSQL 18 (or newer) server that IT already runs, on another machine or as
a managed service (Azure, AWS and Google Cloud are expected to work but are not tested).

- **What to ask IT for:** one database, owned by a role ManQI logs in with. No superuser, no
  extensions, no other databases. On the server:

  ```sql
  CREATE ROLE manqi LOGIN PASSWORD 'letters-and-digits';
  CREATE DATABASE manqi OWNER manqi ENCODING 'UTF8' TEMPLATE template0;
  ```

- **Connection:** `MANQI_DATABASE_URL=postgres://manqi:password@db.example.com:5432/manqi?sslmode=require`.
  Use `sslmode=require` (or `verify-full`) for every server that is not on the same machine.
  ManQI opens up to 12 connections: a pool of 10, one for live updates and one for a
  running backup.
- **Backups:** ManQI's daily backup needs `pg_dump` of the server's major version or newer on
  the ManQI machine (`MANQI_PG_DUMP` on Windows). If the server is already backed up by IT,
  you may turn ManQI's backups off (*Admin → System → Backup settings*); then make sure IT's
  backups cover this database, and copy `MANQI_DATA_DIR/files` yourself.
- **With Docker,** keep `compose.yaml` as it is. Put the URL in `compose.override.yaml`, which
  overrides it, and start only ManQI with `docker compose up -d --build --no-deps manqi` (the
  `postgres` service is then never started):

  ```yaml
  services:
    manqi:
      environment:
        MANQI_DATABASE_URL: postgres://manqi:password@db.example.com:5432/manqi?sslmode=require
      depends_on: !reset []
  ```

## Backups

**What ManQI does by itself.** Every day at 02:00 server time, ManQI saves the database with
`pg_dump` into `MANQI_BACKUP_DIR` (default `MANQI_DATA_DIR/backups`) and keeps the last 7. It
also saves one before every database upgrade. Admins change the time, the number kept, the free
space always left on the disk, or turn it off, under *Admin → System* (DECISIONS B-100).

- **Files** are named `manqi-<UTC time>Z.dump` (e.g. `manqi-20261219T020000123Z.dump`).
  ManQI never touches other files in the folder. Older backups are removed only after a new one
  succeeds.
- **Low disk space:** a backup that would leave less free space than *Always keep free*
  (default 2 GB) is skipped, and old backups are never deleted to make room.
- **When a backup fails or is skipped,** every admin gets a notification, *Admin → System*
  shows the reason, and the `backup` check of `/health/ready` reports `error`. That check also
  turns `error` when there is no backup younger than 26 hours. It never marks ManQI "not
  ready".
- **Now:** *Back up now* on the System page, or the `backup` command (see *Commands* in your
  install section).

**What you must do: copy them off the machine.** A backup on the same disk does not survive a
failed disk, a lost VM or ransomware. Copy every day, to another machine or storage:

- the backups (`MANQI_BACKUP_DIR`), and
- the uploaded files (`MANQI_DATA_DIR/files`). Backups hold the database only; photos and
  documents exist only in this folder.

Use whatever IT already uses (Windows Server Backup, robocopy to a share, rsync, the backup
agent of the virtualization host). With Docker the folders are inside the volumes, e.g.
`/var/lib/docker/volumes/manqi_manqi-data/_data` on Linux, or copy them out with
`docker compose cp manqi:/data ./manqi-data-copy`.

With these copies ManQI meets a recovery point of 24 hours and a recovery time of 4 hours
(PRD NFR-14). For less data loss, run the backup more often from the scheduler of the
operating system with the `backup` command, or use the PostgreSQL server's own continuous
archiving.

## Restoring a backup

A backup is restored into a new, empty database. The steps keep the current database under
another name until you have checked the result. They are the same commands that ManQI's
automated restore test runs (`npm run test:restore`).

**Restore the right files too.** If the uploaded files were lost as well, put back
`MANQI_DATA_DIR/files` from the copy taken **after** the backup you restore (files newer than the
database do no harm; files older than it leave photos missing).

### Native (Linux and Windows)

Linux commands; on Windows run the same programs from `C:\Program Files\PostgreSQL\18\bin`
(e.g. `& "$pg\psql.exe" -U postgres …`) and stop the service with `C:\ManQI\manqi.exe stop`.

1. **Stop ManQI:** `sudo systemctl stop manqi`.
2. **Keep the current database aside and create an empty one** (as the `postgres` superuser):

   ```bash
   sudo -u postgres psql -c "ALTER DATABASE manqi RENAME TO manqi_before_restore"
   sudo -u postgres createdb --owner=manqi --encoding=UTF8 --template=template0 manqi
   ```

3. **Restore** as the `manqi` role, so it owns everything (asks for its password):

   ```bash
   pg_restore --host=localhost --username=manqi --dbname=manqi \
     --no-owner --no-privileges --single-transaction --exit-on-error \
     /var/lib/manqi/backups/manqi-20261219T020000123Z.dump
   ```

   `--single-transaction` means it either restores everything or nothing.
4. **Start ManQI** (`sudo systemctl start manqi`), sign in, and check *Admin → System* and a few
   recent work orders. A backup from an older version is upgraded at start-up, as in an upgrade.
5. **When all is well,** remove the old database:
   `sudo -u postgres dropdb manqi_before_restore`. To go back instead, stop ManQI, drop `manqi`
   and rename `manqi_before_restore` back to `manqi`.

### Docker

Replace `manqi` after `-U` with your `POSTGRES_USER` if you changed it, and the file name with
the backup you restore (`docker compose exec manqi ls /data/backups` lists them):

```bash
docker compose stop manqi
docker compose cp manqi:/data/backups/manqi-20261219T020000123Z.dump ./restore.dump
docker compose cp ./restore.dump postgres:/tmp/restore.dump
docker compose exec postgres psql -U manqi -d postgres -c "ALTER DATABASE manqi RENAME TO manqi_before_restore"
docker compose exec postgres createdb -U manqi --encoding=UTF8 --template=template0 manqi
docker compose exec postgres pg_restore -U manqi -d manqi --no-owner --no-privileges --single-transaction --exit-on-error /tmp/restore.dump
docker compose exec postgres rm /tmp/restore.dump
docker compose start manqi
```

Check as in step 4 above, then remove the old database with
`docker compose exec postgres dropdb -U manqi manqi_before_restore`.

### On another machine

To move ManQI, or to test a restore without touching production: install ManQI on the new
machine as above but do not start it, create the empty database, restore the backup as in
step 3, copy `MANQI_DATA_DIR/files`, then start ManQI there. Use the same `MANQI_PUBLIC_URL`
for a move (printed labels contain it). Push subscriptions and the label secret are in the
database, so labels and push keep working.

## Full export

A full export is the whole instance in open formats, readable without ManQI (PRD PLT-02,
DECISIONS B-10): the database as SQL text plus the uploaded files. Single lists and reports are
exported as CSV and JSON in the app.

**Export** (native; the files folder is copied as it is):

```bash
pg_dump --host=localhost --username=manqi --dbname=manqi \
  --format=plain --no-owner --no-privileges --file=manqi-export.sql
cp -r /var/lib/manqi/files ./manqi-export-files
```

With Docker:

```bash
docker compose exec postgres pg_dump -U manqi -d manqi --format=plain --no-owner --no-privileges --file=/tmp/manqi-export.sql
docker compose cp postgres:/tmp/manqi-export.sql ./manqi-export.sql
docker compose exec postgres rm /tmp/manqi-export.sql
docker compose cp manqi:/data/files ./manqi-export-files
```

**Restore an export** into an empty database (created as in *Restoring a backup*), then copy the
files folder to `MANQI_DATA_DIR/files` and start ManQI:

```bash
psql --host=localhost --username=manqi --dbname=manqi \
  --set=ON_ERROR_STOP=1 --single-transaction --file=manqi-export.sql
```

The SQL file contains the passwords' hashes, API keys' hashes, the label secret and the push
keys: store it like a backup.

## Upgrading

1. **Read the release notes** of the new version, for anything to do before or after.
2. **Make sure a recent backup exists** and its copy is off the machine (*Admin → System*). When
   the new version changes the database, ManQI also saves a backup by itself just before
   changing it (`Saved the backup before the database migrations` in the log); if that backup
   fails, ManQI stops without changing anything and says why.
3. **Install the new version:**

   | Install | Commands |
   |---|---|
   | Ubuntu, one-script install | `sudo manqi-upgrade` (backs up first; [details](#upgrading-with-manqi-upgrade)) |
   | Docker | `git fetch --tags`, `git checkout <new tag>`, `docker compose up -d --build` |
   | Linux | `sudo systemctl stop manqi`, then in `/opt/manqi`: `git fetch --tags`, `git checkout <new tag>`, `npm ci`, `npm run build:web`, `npm prune --omit=dev`, then `sudo systemctl start manqi` |
   | Windows | `C:\ManQI\manqi.exe stop`, then in `C:\ManQI\app`: `git fetch --tags`, `git checkout <new tag>`, `npm ci`, `npm run build:web`, `npm prune --omit=dev`, then `C:\ManQI\manqi.exe start` |

4. **Check** the log (`Applied database migrations` lists what changed), *Admin → System*
   (version, no pending migrations) and `/health/ready`. Open ManQI once on each phone: the
   installed app updates itself.

**Going back.** A version cannot run on a database that a newer version has changed. To go
back: stop ManQI, install the previous tag as above, [restore](#restoring-a-backup) the backup
saved just before the upgrade, and start ManQI. Work entered since the upgrade is lost.

**Upgrading by hand.** With `MANQI_AUTO_MIGRATE=false`, ManQI refuses to start while the
database needs changes. Then run the `backup` command, then `migrate`, then start ManQI.

**Security updates of the Docker image.** The image is based on Debian, whose security fixes
ManQI cannot ship in a release. Every `docker compose build --pull` applies the ones available
that day, so rebuild every month or so, and when a Debian advisory concerns you, even without a
new ManQI version: `docker compose build --pull`, then `docker compose up -d`. The image has no
`npm`; run ManQI's commands with `node`, e.g. `docker compose exec manqi node src/server/cli.ts backup`.

**PostgreSQL itself** is upgraded independently (e.g. 18 to 19) with PostgreSQL's own tools.
Afterwards install the matching client tools on the ManQI machine, or the System page reports
`pg_dump` as too old.

## Troubleshooting

First look at the log (*First sign-in* lists where it is) and at `/health/ready`:

```bash
curl -s http://localhost:3000/health/ready
```

It answers `ready` or `not_ready` with one entry per check: `database`, `data_dir`,
`scheduler`, `mqtt` and `backup`. Only `database`, `data_dir`, `scheduler` and `mqtt` make
ManQI "not ready"; `backup` and the free space are reported only. The reasons are in the log.
*Admin → System* shows the same, in more detail.

| Symptom | Cause and fix |
|---|---|
| `Invalid ManQI configuration:` and a list, then exit | A setting is missing or wrong. Each line names the variable and the rule; fix the settings file and start again. |
| `Start-up failed:` with `ECONNREFUSED`, `password authentication failed` or `does not exist` | ManQI cannot reach the database: check `MANQI_DATABASE_URL` (host, port, role, password, database name), that PostgreSQL runs, and `pg_hba.conf` on a remote server. |
| `The backup before the database migrations failed: …` | An upgrade needs a backup first and it could not be taken (`pg_dump` missing, too old, no disk space, …). Fix the reason given. Or set `MANQI_AUTO_MIGRATE=false`, take a backup another way, run `migrate`, and start again. |
| `The database has pending migrations … MANQI_AUTO_MIGRATE is false` | Run the `backup` command, then `migrate`, then start ManQI. |
| `pg_dump not found or not working` | Install the PostgreSQL client tools, or set `MANQI_PG_DUMP` to the full path of `pg_dump` (always needed on Windows). |
| `pg_dump 17 is older than the PostgreSQL 18 server` | Install the client tools of the server's version or newer, and point `MANQI_PG_DUMP` at them. |
| `not enough free space: needs …, has …` | The backup was skipped. Free space on the backup disk, move `MANQI_BACKUP_DIR` to a larger one, or lower *Always keep free*. Old backups are never deleted to make room. |
| `data_dir` is `error` (ManQI not ready) | `MANQI_DATA_DIR` is missing or not writable by the service user. |
| `scheduler` is `error` | Background jobs never started; restart ManQI and read the log of the start-up. |
| `mqtt` is `error` | The embedded broker could not open its port (another program uses 1883?), or the external broker is unreachable. See [MQTT](#connecting-sensors-over-mqtt), or set `MANQI_MQTT_MODE=off` if you use no sensors over MQTT. |
| `MANQI_PUBLIC_URL is not set; using http://localhost:3000` warning, wrong links in QR codes or push | Set `MANQI_PUBLIC_URL` to the address users open. |
| Phones cannot scan, install the app or turn push on | ManQI is not served over HTTPS (see [HTTPS](#https)). |
| `Web Push is off` | Set `MANQI_PUSH_CONTACT`, or use an `https://` `MANQI_PUBLIC_URL` ([Push](#push-notifications)). |
| "Too many sign-in attempts" or "Too many reports from this connection" for everyone | Behind a proxy without `MANQI_TRUST_PROXY`, all clients look like one. Set it to the proxy's address. |
| Pages do not update by themselves behind a proxy | The proxy buffers `/api/v1/events` ([Real-time updates](#real-time-updates-behind-a-reverse-proxy)). |
| Uploads fail with `413` | The proxy's upload limit is too low; allow at least 12 MB (ManQI's limit is 10 MB per file). |
| No administrator can sign in | Run `create-admin` (see [First sign-in](#first-sign-in)). |
| "Single sign-on is not available right now" | ManQI's server cannot reach the provider, or its issuer URL is wrong: use *Test discovery* on *Admin → Single sign-on*; the server log says why (`SSO provider not reachable`). Users can still sign in with a password. |
| *Sign in with …* leads to a browser error page | The provider is down or cannot be reached from the users' devices (ManQI may still have its details cached and does not check before sending the browser there). Users go back and sign in with a password; check the provider, and the network path from the devices to it. |
| "Single sign-on did not work" | The sign-in was refused by a check (redirect URI, client secret, token issuer, audience, clock, signature). The server log line `SSO sign-in failed` gives the reason. Check that the redirect URI at the provider is exactly the one shown in ManQI, and that the server clock is right. |
| SSO users are told their email is not verified (Entra ID) | Turn on *Trust email addresses without "email_verified"*. |
| SSO users are told there is no email address | The provider sends no `email` claim: in Entra ID add the optional ID-token claim `email` and give users an email address. |
| Windows: `npm` "cannot be loaded because running scripts is disabled" | Use `npm.cmd` instead of `npm`, or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. |
| Windows: the service stops at once | Run it in the foreground to see why: `Set-Location C:\ManQI\app; node --env-file=C:\ManQI\manqi.env src\server\main.ts`. |

## Publishing the request portal

The request portal lets people report a problem **without an account**: they scan the QR label on
an asset or location, fill in a short form, and get a reference number and a link to follow
their report (DECISIONS B-05, B-27, B-28, B-45). "Without an account" does not have to mean
"from the internet". Pick the setup that fits your network; ManQI itself has no switch for it.

| Setup | How people report | What IT does |
|---|---|---|
| [1. Intranet only](#setup-1-intranet-only) | Company PCs, a shared tablet or kiosk, phones on company Wi-Fi | Nothing extra |
| [2. Guest Wi-Fi](#setup-2-guest-wi-fi) | Any phone joins the guest Wi-Fi and scans the label | A reverse proxy that the guest network can reach, publishing only the portal paths |
| [3. Portal on the internet](#setup-3-portal-on-the-internet) | Any phone, any network | A reverse proxy on the internet publishing only the portal paths |

### In ManQI, for every setup

1. **Switch the portal on per site.** *Admin → Sites → Edit* a site, section *Request portal*:
   - *Take reports through the request portal*: scanned labels of this site's assets open the
     report form.
   - *Also take reports without a scanned label (/request)*: anyone who opens `/request` can
     report for this site. Leave it off unless you need it: a label proves that the reporter
     stood in front of the asset, a link does not.
   - *PIN for reports without a label* (optional, 4–8 digits): asked on `/request` before the
     form and the asset search. A PIN on a poster protects little; the label is the real check.
2. **Add work categories** (*Admin → Lookups → Work categories*), e.g. Mechanical, Electrical,
   Plumbing, Building, Other. Reporters see their labels, so use plain words. With categories,
   choose who reviews each one under *Admin → Request routing*; without, every request goes to
   the site's managers.
3. **Print the labels** (*Assets → Print labels*) only **after** `MANQI_PORTAL_URL` is set as
   below: the address is printed into every QR code, and changing it later means reprinting.

### The portal paths

Everything a reporter without an account needs is under these paths. Nothing else answers
without a session (ManQI's own tests check this), so one allow-list in the proxy is enough.

| Path | What it is |
|---|---|
| `/request` | The form without a scanned label |
| `/a/*` | Where a scanned label lands (`/a/<ASSET-CODE>?k=<signature>`) |
| `/r/*` | The reporter's status page (`/r/<token>`) |
| `/api/v1/public/*` | The portal's API (rate limited per client address) |
| `/assets/*` | The web app's files (code, styles, icons; no data) |

Do **not** publish anything else, in particular not `/`, `/login`, `/api/v1/*` outside
`/api/v1/public/`, or `/health`. The portal pages work without them: a visitor who scans a label
behind such a proxy simply gets the report form.

`/assets/*` also matches the addresses of ManQI's internal asset pages (`/assets/<id>`). Through
the portal they only return the empty web app: their data comes from `/api/v1/assets`, which is
not published.

Keep the path exactly as the browser sent it (the examples below do). ManQI does not resolve `..`
segments, so a path that the proxy reads as allowed cannot reach another route.

### Environment variables

Set them in `.env` (Docker Compose or a native install) or the service's environment, then
restart ManQI.

| Variable | Setup 1 | Setups 2 and 3 |
|---|---|---|
| `MANQI_PUBLIC_URL` | The address staff use, e.g. `https://manqi.intranet.example` | The same |
| `MANQI_PORTAL_URL` | Leave unset (labels use `MANQI_PUBLIC_URL`) | The proxy's address as reporters reach it, e.g. `https://report.example.com` |
| `MANQI_TRUST_PROXY` | Leave unset | The proxy's address **as ManQI sees it** (see below) |

`MANQI_PORTAL_URL` is printed into QR labels and status links. Its origin is also accepted by
ManQI's cross-site request check, for `/api/v1/public/*` only.

**`MANQI_TRUST_PROXY`** lists the reverse proxies whose `X-Forwarded-For` header ManQI believes
(IP addresses or CIDR ranges, comma-separated, e.g. `10.0.0.5` or `10.0.0.5,192.168.10.0/24`).
Without it, every request seems to come from the proxy, and the portal's limit of 5 reports per
hour per address would block all reporters together after the fifth report. Do not list
addresses that clients can reach directly: whoever ManQI trusts can choose the address it logs
and limits.

To find the right value, start ManQI **without** `MANQI_TRUST_PROXY`, open
`https://<portal address>/request` through the proxy, and read `remoteAddress` in the
`incoming request` line of ManQI's log (`docker compose logs manqi`, `journalctl -u manqi`, or
the WinSW log on Windows). That is the address to trust. With Docker Compose it is usually the
Docker network's gateway (e.g. `172.18.0.1`) rather than the proxy host's own address.

### Setup 1: intranet only

Nothing to install. Switch the portal on for the sites that need it and print the labels. Phones
on company Wi-Fi, company PCs and a kiosk tablet open the labels with `MANQI_PUBLIC_URL`. Staff
who scan a label while signed in go straight to the asset (Technicians, Managers, Admins of the
site) or to the in-app report form (Requesters).

### Setup 2: guest Wi-Fi

Visitors' phones join the guest network, which must not reach ManQI itself. Put a reverse proxy
where the guest network can reach it, configure it with one of the
[allow-lists below](#reverse-proxy-allow-lists), and let the guest network reach only the proxy
(firewall: guest VLAN → proxy, port 80/443). Set `MANQI_PORTAL_URL` to the proxy's address as
guests reach it, for example `http://report.guest.example` or `https://report.guest.example`,
and `MANQI_TRUST_PROXY` as described above.

A firewall alone cannot do this: it sees addresses and ports, not paths, so it would publish
ManQI's sign-in page and API to the guest network as well.

### Setup 3: portal on the internet

Same as setup 2, with the proxy on the internet (DMZ) and a public DNS name, e.g.
`report.example.com`. Use **HTTPS** with a valid certificate (Caddy obtains one by itself;
nginx and IIS need one installed). ManQI and its database stay on the internal network; only the
proxy can reach ManQI's port.

### Reverse-proxy allow-lists

Replace `manqi.internal:3000` with the address and port at which the proxy reaches ManQI, and
`report.example.com` with the portal's name. Each example publishes the five portal paths and
answers `404` to everything else.

#### Caddy

```caddy
report.example.com {
	# ManQI request portal only (DECISIONS B-27).
	@portal path /request /a/* /r/* /api/v1/public/* /assets/*
	handle @portal {
		reverse_proxy manqi.internal:3000
	}
	handle {
		respond 404
	}
}
```

Caddy gets and renews the HTTPS certificate itself and sends `X-Forwarded-For`.

#### nginx

```nginx
server {
    listen 443 ssl;
    server_name report.example.com;
    ssl_certificate     /etc/ssl/report.example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/report.example.com/privkey.pem;

    # ManQI request portal only (DECISIONS B-27).
    location ~ ^/(request$|a/|r/|api/v1/public/|assets/) {
        # No URI after the address: the path is passed on exactly as the browser sent it.
        proxy_pass http://manqi.internal:3000;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        return 404;
    }
}
```

#### IIS (URL Rewrite + Application Request Routing)

Install the **URL Rewrite** and **Application Request Routing** modules. In IIS Manager, select
the server, open *Application Request Routing Cache → Server Proxy Settings*, tick *Enable
proxy*, and keep *Preserve client IP in the following header: X-Forwarded-For*. Then create a
site for `report.example.com` (with its HTTPS binding and certificate) and put this `web.config`
in its folder:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
        <!-- ManQI request portal only (DECISIONS B-27). -->
        <rule name="ManQI request portal" stopProcessing="true">
          <match url="^(request$|a/|r/|api/v1/public/|assets/)" />
          <!-- UNENCODED_URL: the path and query exactly as the browser sent them. -->
          <action type="Rewrite" url="http://manqi.internal:3000{UNENCODED_URL}"
                  appendQueryString="false" />
        </rule>
        <rule name="Everything else" stopProcessing="true">
          <match url=".*" />
          <action type="CustomResponse" statusCode="404" statusReason="Not Found"
                  statusDescription="Not found" />
        </rule>
      </rules>
    </rewrite>
  </system.webServer>
</configuration>
```

### Checking the setup

From a device on the network the portal is published to (a phone on mobile data for setup 3):

| Open | Expected |
|---|---|
| `https://report.example.com/api/v1/public/form` | `200` with the sites that take reports without a label |
| `https://report.example.com/request` | The report form (or "not available here" when no site takes reports without a label) |
| A printed label (scan it) | The report form with the asset filled in |
| `https://report.example.com/` and `/login` | `404` from the proxy |
| `https://report.example.com/api/v1/sites` | `404` from the proxy |
| `https://report.example.com/health` | `404` from the proxy |

Then send a test report, check that it appears under *Requests* in ManQI, open its status link,
and reject it with the reason "Test". Finally send six reports in a row from one phone: the sixth
must be refused ("Too many reports from this connection"), and a report from a second phone must
still be accepted. If the second phone is refused too, `MANQI_TRUST_PROXY` is not set to the
address ManQI sees.

### Notes

- **Signed-in staff behind the portal address.** A session belongs to the internal address, so
  staff who scan a label that points to the portal get the report form, with a *Staff: open in
  ManQI* link that takes them (through sign-in) to the asset at `MANQI_PUBLIC_URL`. The in-app
  scanner (milestone M10) will read the asset code from any label address, so technicians using
  it are not affected.
- **The `Host` header.** The nginx example passes the portal's host name on to ManQI, Caddy does
  so by default, and IIS sends ManQI's own address. Either works: ManQI accepts the portal's
  origin for `/api/v1/public/*` only, and the proxy does not let anything else through.
- **A photographed label** can be misused from anywhere. The per-address limit, rejection by a
  manager and, if needed, reprinting the labels with a new label secret are the answers
  (DECISIONS B-28). Reprinting also ends old status links (DECISIONS B-45).
- **Reporting by email** is not part of release 1 (DECISIONS B-27).

## Real-time updates behind a reverse proxy

Open ManQI pages update by themselves when someone else changes a record (ARCHITECTURE §13,
DECISIONS B-66). Each signed-in browser tab keeps one long request open to
`/api/v1/events` (Server-Sent Events). A reverse proxy in front of the staff address
(`MANQI_PUBLIC_URL`) must pass it through:

- **No buffering.** ManQI sends `X-Accel-Buffering: no`, which nginx honours; Caddy and IIS
  stream such responses by default. Response compression must not hold events back: leave
  `text/event-stream` out of compression rules.
- **Long read timeout.** ManQI sends a keep-alive line every 25 seconds, so a read timeout of at
  least 60 seconds is enough (nginx's default `proxy_read_timeout` is 60 s). When the
  connection drops anyway, the browser reconnects after 5 seconds and refetches what is on
  screen, so nothing is missed.
- **HTTP/2 to the browser** is recommended. Over HTTP/1.1 a browser opens at most six
  connections per site, and each open ManQI tab holds one, so more than about five tabs of
  ManQI in one browser can stall. A proxy that speaks HTTP/2 to browsers removes this limit.

ManQI also keeps one extra PostgreSQL connection open (`application_name` `manqi-events`) that
listens for changes. If it drops, for example while PostgreSQL restarts, ManQI reconnects by
itself and every open page refetches its data.

## Push notifications

ManQI can send notifications (work assigned, Critical work, sensor alerts, new requests, low stock, …) to
phones and computers as Web Push (DECISIONS B-11, B-68). Every user turns it on per device under
*Notifications → Push on this device* and chooses which events to push. The in-app list always
shows everything, so push is a convenience, never the only channel.

- **Turn it on for the server.** Push services require a contact for the sender: set
  `MANQI_PUSH_CONTACT` to a `mailto:` address of the team that runs ManQI (or an https page).
  With an https `MANQI_PUBLIC_URL` it is used by default. Without either, push is off and the
  start-up log says so.
- **HTTPS is required** for push in browsers (except on `localhost` during development).
- **Outgoing connections.** ManQI's server must reach the browsers' push services over HTTPS
  (port 443): `fcm.googleapis.com` (Chrome, Android), `*.push.services.mozilla.com` (Firefox),
  `*.push.apple.com` (Safari, iPhone, iPad) and `*.notify.windows.com` (Edge). ManQI sends to
  no other address.
- **iPhone and iPad** receive push only when ManQI is added to the home screen (iOS 16.4 or
  newer, see *Installing the app* below); otherwise iOS users rely on the in-app list.
- **Shared devices.** Push belongs to the session that turned it on: signing out stops it on
  that device, and the next user gets only their own notifications after turning push on.
- **Keys.** ManQI creates its push keys at first start and keeps them in the database (setting
  `push.vapid`). Restoring a backup keeps them; deleting them would make every device turn push
  on again.

## Installing the app

ManQI is an installable web app (PWA, DECISIONS B-76): no app store is needed.

- **HTTPS is required** (except on `localhost`). Over plain http the browser neither installs
  the app nor runs its service worker; ManQI still works as a website.
- **Android, Chrome or Edge on a computer:** the account area (sidebar, or *More* on phones)
  shows *Install app* when the browser allows it; the browser's own menu (*Install app* /
  *Add to Home screen*) works too.
- **iPhone and iPad:** the account area says how: *Share → Add to Home Screen*. Installing is
  what enables push on iOS.
- **Updates** need no action: every release ships a new service worker that replaces the
  cached app files the next time ManQI is opened online. A reverse proxy that caches responses
  must keep `/sw.js`, `/index.html` and `/manifest.webmanifest` uncached (ManQI sends them
  with `Cache-Control: no-cache`).
- **Scanning labels in the app** (*Scan QR*) uses the camera, which also needs HTTPS. The
  browser asks once for permission; if it was refused, the page explains how to allow it, and
  the asset code can always be typed instead. iPhones and iPads decode with a WebAssembly file
  that ManQI serves itself; no internet access is needed (DECISIONS B-78).
- **Offline:** technicians (and managers and admins, who may also work offline) keep their
  assigned work on the phone: the app opens without a network and their changes are sent when
  it is back (DECISIONS B-82, B-86; the [technician quick start](guides/technician-quick-start.md)
  explains it to users). Other screens need a connection.

## Connecting sensors over MQTT

ManQI takes sensor readings over REST and MQTT; the formats are in [contracts/iot.md](contracts/iot.md). Choose one MQTT mode with `MANQI_MQTT_MODE` (DECISIONS B-91):

| Mode | What runs | Who controls access |
|---|---|---|
| `embedded` (default) | ManQI's own broker on port 1883 (`MANQI_MQTT_PORT`) | ManQI: each device signs in with an API key (*Admin → API keys*): user name = the key's 8-character prefix, password = the whole key. It may publish only for assets of the key's sites. |
| `external` | ManQI connects to your Mosquitto, HiveMQ or EMQX (`MANQI_MQTT_URL`, `MANQI_MQTT_USERNAME`, `MANQI_MQTT_PASSWORD`) as client `manqi` and subscribes to `<prefix>/#` | **Your broker.** ManQI cannot tell devices apart here: anything published under the prefix is accepted for any configured asset of any site. Restrict publishing under the prefix to trusted gateways in the broker's ACLs. |
| `off` | No MQTT | REST ingestion still works. |

- **TLS.** With `MANQI_TLS_CERT_FILE` and `MANQI_TLS_KEY_FILE` set, the embedded broker listens **only with TLS**, on 8883 (`MANQI_MQTTS_PORT`); the plain port stays closed, because API keys are MQTT passwords. Without certificates, keep port 1883 inside the plant network (or behind a proxy that terminates TLS). With Docker Compose, publish the port you use (`MANQI_MQTT_HOST_PORT`, default 1883).
- **Firewall.** Open the MQTT port only to the networks where gateways are.
- **Is it working?** `/health/ready` reports `mqtt: error` while the embedded broker is not listening or the external broker is unreachable. *Admin → API keys → Ingest report* shows what each key's devices sent and why readings were refused; the external broker's report is kept under the name `external` but is not shown in the app yet. Reports start empty after a restart.
- **Testing a gateway setup.** `npm run simulate -- --url https://manqi.example.com --key mq_… --mqtt mqtt://manqi.example.com:1883 --assets PUMP-03:pressure,temperature` sends a reading per sensor every minute, alternately over REST and MQTT, and prints what ManQI answered (REST) or published (MQTT). Configure the assets and sensors first, in the key's sites; refused readings appear in the key's *Ingest report*. Without `--mqtt` it uses REST only; `--count 10 --interval 5` sends ten rounds five seconds apart. The key is never printed.
- **Rate and backlogs.** Each API key may send 10 requests or MQTT messages per second, REST and MQTT together ([contracts/iot.md](contracts/iot.md)); more are refused (`429` over REST, dropped and listed in the *Ingest report* over MQTT). Give each gateway its own key and send one reading set per asset and instant, not one message per reading. A gateway that comes back after an outage should send its backlog over REST, up to 500 readings per request: the load test (DECISIONS B-105) stored such a request in about 50 ms, while the same 500 readings as MQTT asset messages took about 5 seconds within the rate limit.
- **QoS.** Use QoS 1 for readings that must not be lost: ManQI acknowledges a message only after storing it, and asks for it again (by reconnecting) when storing failed. With the external broker, its persistent session keeps QoS 1 messages while ManQI restarts.

## PDF reports

Work-order lists, single work orders, PM compliance, MTTR, technician workload and asset history
print as A4 PDFs (*Export PDF*, and *Print report (PDF)* on a work order; DECISIONS B-16, B-75).

- **Installation name.** The header of every report starts with `MANQI_INSTALLATION_NAME`
  (default "ManQI"), e.g. `MANQI_INSTALLATION_NAME=Plant maintenance`. Restart after changing it.
- **At most 2,000 rows.** Longer lists print their first 2,000 rows with a note on every page;
  use the CSV export (or narrow the filters) for all rows.
- **Photos.** A work order prints up to 12 JPEG or PNG photos as thumbnails; others are counted
  ("n more photos in ManQI"). A damaged image is left out rather than failing the report (the
  log says "Work-order PDF rendered without its photos").
- Times in the header are UTC; dates in tables are site days, as on screen.
