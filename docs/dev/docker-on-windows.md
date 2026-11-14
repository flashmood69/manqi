# Docker on a Windows Development PC — Step-by-Step

| Field | Value |
|---|---|
| Audience | ManQI developers who have never used Docker |
| Applies to | Windows 10 (22H2) / Windows 11, **Home or Pro** |
| Time needed | About 30–45 minutes, including two restarts |
| Last updated | 2026-11-14 |
| Linux version of this guide | [docker-on-linux.md](docker-on-linux.md) |

## Why you need Docker for ManQI

ManQI stores its data in **PostgreSQL** (see [ARCHITECTURE §6](../ARCHITECTURE.md)). Instead of installing PostgreSQL permanently on your PC, you run it in a **Docker container**. It starts with one command, can be thrown away and recreated at any time, and doesn't touch the rest of your system.

You need Docker for everyday development: `npm run dev` and the integration tests (`npm run check`) talk to that PostgreSQL container. Only the fast unit tests (`npm test`) run without it. Docker is also how ManQI itself is installed for users.

## Five words you need to know

| Word | Meaning |
|---|---|
| **Image** | A read-only package containing a program and everything it needs (e.g. "PostgreSQL 18"). Downloaded once, reused many times. |
| **Container** | A running (or stopped) instance of an image. Like a lightweight virtual machine for one program. |
| **Volume** | Storage that belongs to a container and survives restarts. Deleting the volume deletes the database data. |
| **Port mapping** | Connects a port on your PC (e.g. `localhost:5432`) to the port inside the container. |
| **Compose** | A file (`compose.yaml`) describing several containers. `docker compose up` starts them all. ManQI's file has two services, `manqi` (the app) and `postgres` (the database); during development you start only `postgres`. |

---

## Step 1 — Check that your PC is ready

1. **Windows version.** Press `Win + R`, type `winver`, press Enter. You need Windows 11, or Windows 10 version 22H2 or later.
2. **Virtualization enabled.** Open Task Manager (`Ctrl + Shift + Esc`) → **Performance** → **CPU**. Under the graph, **Virtualization** must say **Enabled**.
   - If it says *Disabled*, enable it in the PC's BIOS/UEFI setup. The setting is called *Intel VT-x*, *Intel Virtualization Technology*, *AMD-V* or *SVM Mode*. How to enter the BIOS depends on the manufacturer (often `F2`, `F10`, `Del` or `Esc` right after power-on). If unsure, search for "enable virtualization" plus your PC model.
3. **Memory and disk.** 16 GB RAM is comfortable, 8 GB works. Keep at least 20 GB of free disk space.

## Step 2 — Check the license (important for company PCs)

Docker Desktop is **free** for personal use, education, non-commercial open-source projects, and **small businesses (fewer than 250 employees and less than USD 10 million annual revenue)**. Larger companies need a paid Docker subscription for each user. Check the current terms at <https://www.docker.com/pricing/> before installing on a company PC.

If your organization is above those limits and has no subscription, use a free alternative instead. ManQI's commands (`docker`, `docker compose`) work the same with:

- **Rancher Desktop** (free, Apache-2.0): <https://rancherdesktop.io> — choose the *dockerd (moby)* engine during setup.
- **Podman Desktop** (free, Apache-2.0): <https://podman-desktop.io> — enable Docker compatibility in its settings.

The rest of this guide describes Docker Desktop. The WSL steps (Step 3) are the same for all three.

## Step 3 — Install WSL 2 (the Linux layer Docker runs on)

Docker on Windows runs Linux containers inside **WSL 2** (Windows Subsystem for Linux). This is the only option on Windows Home, and the recommended one on Pro.

1. Click **Start**, type `PowerShell`, right-click **Windows PowerShell** → **Run as administrator**.
2. Run:

   ```powershell
   wsl --install --no-distribution
   ```

   This installs WSL without a Linux distribution, which Docker doesn't need.
3. **Restart the PC** when asked (or even if not asked).
4. Open PowerShell again (normal, not admin) and run:

   ```powershell
   wsl --update
   wsl --status
   ```

   `wsl --status` should show **Default Version: 2**. If it shows 1, run `wsl --set-default-version 2`.

## Step 4 — Install Docker Desktop

**Option A: winget (one command).** In a normal PowerShell window:

```powershell
winget install -e --id Docker.DockerDesktop
```

**Option B: manual download.** Download *Docker Desktop for Windows – x86_64* from <https://www.docker.com/products/docker-desktop/> and run the installer.

During installation:

1. Keep **"Use WSL 2 instead of Hyper-V (recommended)"** checked.
2. Shortcut on desktop: your choice.
3. When it finishes, **sign out of Windows and sign back in** (or restart). The installer adds you to the `docker-users` group, which only takes effect after a new sign-in.

## Step 5 — First start

1. Start **Docker Desktop** from the Start menu.
2. Read and accept the Docker subscription service agreement (your decision; see Step 2).
3. You can **skip** signing in to a Docker account. It isn't required to download the public images ManQI uses.
4. You can skip the welcome survey.
5. Wait until the bottom-left corner of the Docker Desktop window shows **Engine running** (green).

Recommended settings (gear icon ⚙ → **Settings**):

| Setting | Value | Why |
|---|---|---|
| General → *Use the WSL 2 based engine* | ✔ checked | Required on Home; faster on Pro |
| General → *Start Docker Desktop when you sign in* | your choice | Uncheck it if you only use Docker occasionally; it uses memory in the background |
| Resources → *Advanced* | leave defaults | With WSL 2, memory is controlled by the `.wslconfig` file (Step 8) |

Click **Apply & restart** if you changed anything.

## Step 6 — Check that it works

Open a **new** PowerShell window, so it picks up the new `docker` command, and run:

```powershell
docker version
docker compose version
docker run --rm hello-world
```

The last command downloads a tiny test image and prints **"Hello from Docker!"**. If you see that, Docker works. (`--rm` removes the test container afterwards.)

## Step 7 — Try a database by hand (works today, before ManQI code exists)

This is a safe practice run. Everything is removed at the end.

**PostgreSQL:**

```powershell
docker run --name pg-try -e POSTGRES_PASSWORD=devpassword -p 5432:5432 -d postgres:18
docker ps
docker logs pg-try
```

- `--name pg-try`: a name so you can refer to the container.
- `-e POSTGRES_PASSWORD=…`: sets the database password (development only).
- `-p 5432:5432`: makes it reachable at `localhost:5432` on your PC.
- `-d`: runs in the background.
- `docker ps` lists running containers. `docker logs` shows the database's output; look for *"database system is ready to accept connections"*.

Open a SQL prompt *inside* the container:

```powershell
docker exec -it pg-try psql -U postgres
```

Type `SELECT version();` then `\q` to quit.

To browse the database with a graphical tool, connect pgAdmin, DBeaver or the VS Code *PostgreSQL* extension to host `localhost`, port `5432`, user `postgres`, password `devpassword`.

**Clean up the practice run:**

```powershell
docker rm -f pg-try
```

`rm -f` stops and deletes the container. The downloaded images stay cached, so the next start is fast.

## Step 8 — Limit memory used by WSL (recommended)

By default, WSL 2 can use up to half of your RAM. To cap it:

1. Press `Win + R`, type `notepad %UserProfile%\.wslconfig`, press Enter. Accept creating a new file.
2. Paste the following and save. Use about half your RAM, and at least 4 GB.

   ```ini
   [wsl2]
   memory=6GB
   processors=4
   ```

3. Apply it: quit Docker Desktop (tray icon → *Quit Docker Desktop*), then run `wsl --shutdown` in PowerShell and start Docker Desktop again.

---

## Step 9 — Using Docker with ManQI (after milestone M1)

Milestone M1 adds `compose.yaml` to the repository with two services: `postgres` and `manqi`. Development credentials and the host port come from your local `.env` file, copied from `.env.example`, which is never committed. Then:

| Task | Command (from the repository folder) |
|---|---|
| Start PostgreSQL for development | `docker compose up -d postgres` |
| See what is running | `docker compose ps` |
| Follow the database log | `docker compose logs -f postgres` |
| Open a SQL prompt | `docker compose exec postgres psql -U manqi` (the `POSTGRES_USER` from `.env`) |
| Run the app in development | `npm run dev` |
| Run all checks / integration tests | `npm run check` / `npm run test:int` |
| Stop the database (keep data) | `docker compose stop` |
| Stop and remove containers (keep data) | `docker compose down` |
| **Delete everything including data** (fresh start) | `docker compose down -v` |
| Run ManQI itself in Docker (app + database) | `docker compose up -d --build`, then open <http://localhost:3000> |

Integration tests create and drop their own test databases, so you rarely need to reset anything by hand.

## Step 10 — Daily routine

1. Start Docker Desktop, unless it starts at sign-in, and wait for **Engine running**.
2. `docker compose up -d postgres` in the repository folder.
3. Work as usual (`npm run dev`, `npm run check`).
4. `docker compose stop` when done, and quit Docker Desktop to free memory.

## Housekeeping

```powershell
docker system df          # how much disk Docker uses
docker image prune        # delete unused images
docker system prune       # delete stopped containers, unused networks and dangling images
```

`docker system prune --volumes` also deletes unused volumes, which means **database data**. Use it only when you mean it.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `docker : The term 'docker' is not recognized` | Open a **new** PowerShell window. If it still fails, sign out and in again (Step 4.3). |
| Docker Desktop stuck on "Starting the Docker Engine" | Quit Docker Desktop, run `wsl --shutdown`, start it again. Then run `wsl --update`. |
| "Virtualization support not detected" / WSL error 0x80370102 | Virtualization is disabled in the BIOS (Step 1.2). |
| `Ports are not available` / `address already in use` | Another program uses the port, usually a PostgreSQL installed directly on your PC. Stop that service (Services app → *postgresql-x64-…*), or map another host port, e.g. `-p 15432:5432`. After M1, set the alternative port in `.env`. |
| Very slow first start | The first `run`/`up` downloads images (PostgreSQL about 150 MB). Later starts take seconds. |
| Company proxy or VPN blocks downloads | Docker Desktop → Settings → Resources → Proxies. Ask IT for the proxy address. |
| Antivirus slows everything down | Ask IT to exclude `%LOCALAPPDATA%\Docker` and the WSL disk `%LOCALAPPDATA%\Docker\wsl`. |

## Uninstalling

Settings → Apps → Installed apps → **Docker Desktop** → Uninstall. To also remove WSL, run `wsl --uninstall` in an admin PowerShell. Your ManQI source code is not affected.
