# Docker on a Linux Development PC — Step-by-Step

| Field | Value |
|---|---|
| Audience | ManQI developers who have never used Docker |
| Applies to | Ubuntu 22.04+/Debian 12+ (and derivatives such as Linux Mint, Pop!_OS), Fedora 40+; other distributions via the links in Step 3 |
| Time needed | About 15–20 minutes |
| Last updated | 2026-11-14 |
| Windows version of this guide | [docker-on-windows.md](docker-on-windows.md) |

## Why you need Docker for ManQI

ManQI must work on three databases: SQLite, PostgreSQL and SQL Server (see [ARCHITECTURE §6](../ARCHITECTURE.md)). SQLite needs nothing: it is just a file. To test against **PostgreSQL** and **SQL Server** on your PC without installing them permanently, you run them in **Docker containers**. Each one starts with one command, can be thrown away and recreated at any time, and doesn't touch the rest of your system.

You do **not** need Docker for everyday development on SQLite (`npm run dev`, `npm test`). You need it when you run the integration tests on the other two databases, or when you try the ManQI Docker image itself.

## Five words you need to know

| Word | Meaning |
|---|---|
| **Image** | A read-only package containing a program and everything it needs (e.g. "PostgreSQL 18"). Downloaded once, reused many times. |
| **Container** | A running (or stopped) instance of an image: an isolated process on your machine with its own filesystem and network. |
| **Volume** | Storage that belongs to a container and survives restarts. Deleting the volume deletes the database data. |
| **Port mapping** | Connects a port on your PC (e.g. `localhost:5432`) to the port inside the container. |
| **Compose** | A file (`compose.yaml`) describing several containers. `docker compose up` starts them all. ManQI's file has **profiles** (`postgres`, `mssql`), so you start only the database you need. |

---

## Step 1 — Check that your PC is ready

```bash
uname -m          # x86_64 (Intel/AMD) or aarch64 (ARM)
cat /etc/os-release
free -h           # memory
df -h ~           # free disk space
```

- **Architecture.** PostgreSQL runs on both `x86_64` and `aarch64`. **The SQL Server image runs only on `x86_64`.** On an ARM machine (e.g. a Raspberry Pi or an ARM laptop), test SQL Server in CI or on an x86_64 machine instead.
- **Memory and disk.** 8 GB RAM or more; the SQL Server container alone needs 2 GB. At least 20 GB of free disk space.
- **sudo.** You need administrator rights (`sudo`) to install Docker.

## Step 2 — Docker Engine, not Docker Desktop

On Linux, install **Docker Engine**. It is the open-source Docker runtime (Apache-2.0), **free for everyone, including companies of any size**, and lighter than Docker Desktop. This guide uses Docker Engine.

Docker *Desktop* for Linux also exists. It adds a graphical app running inside a virtual machine, and it has the same commercial license limits as on Windows (paid for companies with 250+ employees or USD 10M+ revenue). ManQI doesn't need it.

**Don't use your distribution's own `docker.io` / `podman-docker` packages for this guide.** They are often older and may lack the `docker compose` plugin. Step 3 installs Docker's official packages.

## Step 3 — Install Docker Engine

### Ubuntu and derivatives (Linux Mint, Pop!_OS, …)

1. Remove old or conflicting packages, if present. Errors saying a package isn't installed are fine.

   ```bash
   for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do sudo apt-get remove -y $pkg; done
   ```

2. Add Docker's official package repository:

   ```bash
   sudo apt-get update
   sudo apt-get install -y ca-certificates curl
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
   ```

3. Install Docker Engine and the Compose plugin:

   ```bash
   sudo apt-get update
   sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   ```

### Debian

Same as Ubuntu, with two changes in step 2: use `https://download.docker.com/linux/debian` in both URLs, and replace the codename part with `$(. /etc/os-release && echo "$VERSION_CODENAME")`.

### Fedora

```bash
sudo dnf remove -y docker docker-client docker-client-latest docker-common docker-latest docker-latest-logrotate docker-logrotate docker-selinux docker-engine-selinux docker-engine
sudo dnf -y install dnf-plugins-core
sudo dnf config-manager addrepo --from-repofile=https://download.docker.com/linux/fedora/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

On Fedora 40 and older (dnf 4), the repository line is `sudo dnf config-manager --add-repo https://download.docker.com/linux/fedora/docker-ce.repo`. When asked to accept the Docker GPG key, check that the fingerprint matches the one published on Docker's install page, then accept.

### Other distributions

Follow the official page for your distribution at <https://docs.docker.com/engine/install/> (Arch, openSUSE/SLES, RHEL/Rocky/Alma, …), then continue with Step 4.

## Step 4 — Start Docker and allow your user to use it

1. Start the Docker service now and at every boot:

   ```bash
   sudo systemctl enable --now docker
   ```

2. Let your user run `docker` without `sudo`:

   ```bash
   sudo groupadd -f docker
   sudo usermod -aG docker $USER
   ```

3. **Log out and log back in**, or reboot, so the group membership takes effect. For the current terminal only, `newgrp docker` also works.

> **Security note:** members of the `docker` group effectively have root access to the machine, because any container can mount the host filesystem. This is normal on a personal development PC. On a shared machine, either keep using `sudo docker …` or set up **rootless mode**: <https://docs.docker.com/engine/security/rootless/>.

If you'd rather not start Docker at boot (to save memory), run `sudo systemctl disable docker.service containerd.service` and start it when needed with `sudo systemctl start docker`.

## Step 5 — Check that it works

```bash
docker version
docker compose version
docker run --rm hello-world
```

The last command downloads a tiny test image and prints **"Hello from Docker!"**. If you see that, Docker works. (`--rm` removes the test container afterwards.)

## Step 6 — Try a database by hand (works today, before ManQI code exists)

This is a safe practice run. Everything is removed at the end.

> **Linux firewall gotcha:** ports published by Docker **bypass `ufw`/`firewalld` rules**. `-p 5432:5432` makes the database reachable from your whole network, even if your firewall says otherwise. For development, always bind to localhost: `-p 127.0.0.1:5432:5432`. All commands in this guide, and ManQI's `compose.yaml`, do this.

**PostgreSQL:**

```bash
docker run --name pg-try -e POSTGRES_PASSWORD=devpassword -p 127.0.0.1:5432:5432 -d postgres:18
docker ps
docker logs pg-try
```

- `--name pg-try`: a name so you can refer to the container.
- `-e POSTGRES_PASSWORD=…`: sets the database password (development only).
- `-p 127.0.0.1:5432:5432`: makes it reachable at `localhost:5432`, from this PC only.
- `-d`: runs in the background.
- `docker ps` lists running containers. `docker logs` shows the database's output; look for *"database system is ready to accept connections"*.

Open a SQL prompt *inside* the container (no PostgreSQL client needed on your PC):

```bash
docker exec -it pg-try psql -U postgres
```

Type `SELECT version();` then `\q` to quit.

**SQL Server** (x86_64 only; needs 2 GB of free memory; the image is about 1.5 GB to download):

```bash
docker run --name mssql-try -e "ACCEPT_EULA=Y" -e 'MSSQL_SA_PASSWORD=Dev_Passw0rd!' -e "MSSQL_PID=Developer" -p 127.0.0.1:1433:1433 -d mcr.microsoft.com/mssql/server:2025-latest
docker logs -f mssql-try
```

Wait for *"SQL Server is now ready for client connections"*, then press `Ctrl + C` to stop following the log. The container keeps running.

- `ACCEPT_EULA=Y` accepts Microsoft's license for the container, and `MSSQL_PID=Developer` selects the free Developer edition. It may only be used for development and testing, never for production.
- The `sa` password must be at least 8 characters and contain 3 of these 4: upper case, lower case, digits, symbols. Otherwise the container stops immediately. Use **single quotes** around it in bash, so that `!` and `$` are not interpreted by the shell.

Run a query with the client tool shipped inside the image:

```bash
docker exec -it mssql-try /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P 'Dev_Passw0rd!' -C -Q "SELECT @@VERSION"
```

(`-C` trusts the container's self-signed certificate.) Graphical clients that work on Linux include DBeaver and the VS Code *SQL Server (mssql)* and *PostgreSQL* extensions. For SQL Server, connect to `localhost`, login `sa`, and enable *Trust server certificate*.

**Clean up the practice run:**

```bash
docker rm -f pg-try mssql-try
```

`rm -f` stops and deletes the containers. The downloaded images stay cached, so the next start is fast.

---

## Step 7 — Using Docker with ManQI (after milestone M1)

Milestone M1 adds `compose.yaml` to the repository with two optional database profiles, bound to `127.0.0.1`. Development credentials and host ports come from your local `.env` file, copied from `.env.example`, which is never committed. Then:

| Task | Command (from the repository folder) |
|---|---|
| Start PostgreSQL | `docker compose --profile postgres up -d` |
| Start SQL Server | `docker compose --profile mssql up -d` |
| Start both | `docker compose --profile postgres --profile mssql up -d` |
| See what is running | `docker compose ps` |
| Follow a database log | `docker compose logs -f postgres` (or `mssql`) |
| Run integration tests on PostgreSQL | `TEST_DB=postgres npm run test:int` |
| Run integration tests on SQL Server | `TEST_DB=mssql npm run test:int` |
| Stop databases (keep data) | `docker compose --profile postgres --profile mssql stop` |
| Stop and remove containers (keep data) | `docker compose --profile postgres --profile mssql down` |
| **Delete everything including data** (fresh start) | `docker compose --profile postgres --profile mssql down -v` |
| Run ManQI itself in Docker (SQLite) | `docker compose up -d --build`, then open <http://localhost:3000> |

In bash, `TEST_DB=postgres npm run …` sets the variable for that one command only, so nothing needs resetting afterwards. Integration tests create and drop their own test databases, so you rarely need to reset anything by hand.

## Step 8 — Daily routine

1. Make sure Docker is running: `systemctl is-active docker`, or `sudo systemctl start docker` if you disabled start at boot.
2. `docker compose --profile postgres --profile mssql up -d` before running cross-database tests.
3. Work as usual. SQLite tests need none of this.
4. `docker compose --profile postgres --profile mssql stop` when done.

## Housekeeping

```bash
docker system df          # how much disk Docker uses (stored under /var/lib/docker)
docker image prune        # delete unused images
docker system prune       # delete stopped containers, unused networks and dangling images
```

`docker system prune --volumes` also deletes unused volumes, which means **database data**. Use it only when you mean it.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `permission denied while trying to connect to the Docker daemon socket` | Your session doesn't have the `docker` group yet: log out and back in (Step 4.3). Check with `groups`. |
| `Cannot connect to the Docker daemon … Is the docker daemon running?` | `sudo systemctl start docker`. Check errors with `sudo journalctl -u docker --since "10 min ago"`. |
| `docker: 'compose' is not a docker command` | The Compose plugin is missing: install `docker-compose-plugin` (Step 3). Don't use the old standalone `docker-compose` (with a hyphen). |
| `Ports are not available` / `address already in use` | Something else uses the port, often a locally installed PostgreSQL. Check with `sudo ss -ltnp \| grep 5432`. Stop it (`sudo systemctl stop postgresql`) or use another host port, e.g. `-p 127.0.0.1:15432:5432`. After M1, set the alternative port in `.env`. |
| SQL Server container stops right after starting | Check `docker logs <name>`. Usually the password is too weak, there is less than 2 GB of free memory, or the machine is ARM (unsupported, see Step 1). |
| `exec format error` | The image doesn't support your CPU architecture. On ARM, this is expected for SQL Server. |
| Permission denied on files in `./data` when running ManQI in Docker | The ManQI container runs as a non-root user (UID 1000). If your UID differs (`id -u`), run `sudo chown -R 1000:1000 ./data`, or remove `./data` and let the container create it. |
| Fedora/RHEL: permission denied on bind-mounted folders | SELinux labeling. Add `:Z` to the volume, e.g. `./data:/data:Z` (ManQI's `compose.yaml` will document this). |
| Very slow first start | The first `run`/`up` downloads images (PostgreSQL ~150 MB, SQL Server ~1.5 GB). Later starts take seconds. |
| Company proxy blocks downloads | Configure a proxy for the Docker daemon: <https://docs.docker.com/engine/daemon/proxy/>. Ask IT for the address. |

## Uninstalling

Ubuntu/Debian:

```bash
sudo apt-get purge -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Fedora:

```bash
sudo dnf remove -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

To also delete all images, containers and volumes, run `sudo rm -rf /var/lib/docker /var/lib/containerd`. This cannot be undone. Your ManQI source code is not affected.
