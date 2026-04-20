# InternTrack

## HAL workstation safe install path (proxy/offline)

Use this two-step flow when HAL network blocks npm/electron downloads.

1. On a machine with internet access (same project version), create offline cache bundle:

```powershell
npm run hal:bundle-cache
```

This generates `offline-bundle.tgz` in project root.

2. Copy `offline-bundle.tgz` to HAL workstation and run:

```powershell
npm run hal:install -- -OfflineBundlePath .\offline-bundle.tgz
```

If HAL uses proxy, pass it:

```powershell
npm run hal:install -- -Proxy http://proxy-host:port -HttpsProxy http://proxy-host:port
```

This keeps npm/electron/electron-builder caches local in `.hal-cache` and installs dependencies in offline-first mode.

## Face capture workflow

- Intern registration camera now supports blink-based auto-capture.
- Attendance camera now also supports blink-triggered auto-match, in addition to existing auto scan.

## Datacentre / LAN deployment notes

### 1) Central MySQL configuration

Set these environment variables on each client (or system-wide) so all machines connect to the datacentre DB server:

- `DB_HOST` (server IP, example `10.20.30.40`)
- `DB_PORT` (default `3306`)
- `DB_USER`
- `DB_PASS`
- `DB_NAME` (default `hal_attendance`)

Example (PowerShell):

```powershell
$env:DB_HOST="10.20.30.40"
$env:DB_PORT="3306"
$env:DB_USER="intern_app"
$env:DB_PASS="***"
$env:DB_NAME="hal_attendance"
npm start
```

### 2) Report export folder behavior

- On first export (Daily/Summary/PDF), app asks user to pick a base folder.
- App stores this path in Electron user settings and reuses it next time.
- Exports are created automatically under:
  - `<chosen-base>\reports\<year>\Load_Daily.xlsx`
  - `<chosen-base>\reports\<year>\Load_Summary.xlsx`
- Daily workbook keeps one sheet per date (same file reused).
- Summary workbook keeps one sheet per selected date range (same file reused).

### 3) About "ping IP and open app"

- Ping only proves network reachability.
- This app is currently an Electron desktop app, not a browser web app.
- So for LAN use, typical model is:
  - Install/run Electron client on each HAL machine.
  - Point all clients to the same datacentre MySQL using `DB_HOST`.
- If you want browser access via `http://server-ip:port`, we need a separate web server deployment mode.

### 4) LAN port (added)

- App now starts an internal HTTP server bound to:
  - Host: `APP_HOST` (default `0.0.0.0`)
  - Port: `APP_PORT` (default `4317`)
- Inside HAL LAN, open from another system:
  - `http://<datacentre-server-ip>:4317`
- Optional env:
  - `ENABLE_LAN_SERVER=0` to disable LAN server
  - `APP_SERVER_ONLY=1` to run server mode without opening Electron window
  - `REPORTS_BASE_DIR=<path>` for browser-mode export base folder

## One-time datacentre auto-start setup

If you cannot enter datacentre later, configure once and leave it.

1. Copy config template:

```bat
copy scripts\server.env.cmd.template scripts\server.env.cmd
```

2. Edit `scripts\server.env.cmd` and set DB credentials (`DB_HOST`, `DB_USER`, `DB_PASS`, etc.).

3. Run setup script as Administrator:

```bat
scripts\setup-datacentre-autostart.bat
```

This will:
- add firewall allow rule for TCP `4317` (private profile),
- create Task Scheduler job `InternTrackServer` (`OnStart`, user `SYSTEM`),
- run the task once for smoke test.

Access URL from HAL LAN:
- `http://<server-ip>:4317`

Rollback (if needed):

```bat
scripts\remove-datacentre-autostart.bat
```
