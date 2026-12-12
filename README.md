<h1 align="center">Polarcentre</h1>

<p align="center">
  <img src="docs/dashboard-demo.webp" alt="Polarcentre demo with system graphs, top processes, disk health, and service status">
</p>

<p align="center">
  <strong>A customizable and beautiful self-hosted start page for homelabs.</strong> The dashboard runs on Python with no third-party dependencies.
</p>

## Try the demo

Run this from the repository directory with Python 3.9 or newer.

```bash
python3 -m demo
```

Open [http://127.0.0.1:3001](http://127.0.0.1:3001). Home shows the simulated dashboard pictured above. The Nerd tab has sample time series, guests, containers, processes, storage, and service uptime. The clock and history share the same sample date. Service links open local previews. The demo is read-only and runs entirely on localhost without credentials or external services.

## Features

- **Live system tiles.** CPU, memory, disk, processes, sensors and top-process lists, read from [Glances](https://nicolargo.github.io/glances/). If Glances goes down, Netdata takes over automatically.
- **Service cards with status dots.** Every service card is pinged, so you see at a glance what is up. Optional live widgets show real numbers for the services below.
- **Nerd page.** Charts over 1 h, 6 h, 24 h and 7 d (up to 30 d if you raise the retention): CPU, memory, per-core heatmap, network, disk I/O, temperatures and load. Plus tables for guests, containers, processes and service uptime.
- **Edit in place.** Add, move and restyle cards and categories from the ⋯ menu. Every save keeps a history of your last 10 layouts, and any of them can be restored.
- **Optional edit password.** Lock editing so only you can change the layout or credentials.
- **Secrets stay on the server.** Credentials live in a local `widgets.json`. The browser only ever receives formatted numbers.
- **Works offline.** Icons and favicons are cached on disk, and metric history is kept in a local SQLite database.
- **Installable.** Ships a PWA manifest and icons, so it can sit on your phone's home screen.

## Configuration

### `widgets.json`: your connections and secrets

This file holds the connection details for each card. It is **git-ignored on purpose**, so keep your credentials out of the repository. The keys under `widgets` match the card `id`s in the layout.

```json
{
  "editPassword": "",
  "uptime": { "type": "glances", "url": "http://glances.example:61208", "version": 4 },
  "widgets": {
    "cpu":  { "type": "glances", "url": "http://glances.example:61208", "version": 4, "metric": "cpu" },
    "disk": { "type": "glances", "url": "http://glances.example:61208", "version": 4, "metric": "fs:/" }
  }
}
```

Set `editPassword` to a non-empty value to lock editing. An empty value leaves editing open.

### Supported widgets (for now)

| Type | Connects to | Notes |
|---|---|---|
| `glances` | Glances REST API (v4) | CPU, memory, filesystems, sensors, processes, top lists. Set `metric` to choose which. |
| `netdata` | Netdata | Alarm counts. Also the automatic fallback when Glances is down. |
| `proxmox` | Proxmox VE API | Uses an API token (`username` = token ID, `password` = secret). Needs `VM.Audit` and `Sys.Audit`. |
| `smart` | Proxmox (reuses its connection) | Disk health (SMART). |
| `portainer` | Portainer API | `key` is an API key. `env` is the environment ID. |
| `tailscale` | Tailscale API | `key` is an API key. `deviceid` picks the device. |
| `adguard` | AdGuard Home | Username and password. Shows queries, blocks and latency. |
| `uptimekuma` | Uptime Kuma | `slug` is your status page. |
| `speedtest` | Speedtest Tracker | API key (`version: 2`). |
| `qbittorrent` | qBittorrent WebUI | Username and password. |

### Layout

The default layout is in [`public/js/defaults.js`](public/js/defaults.js). It is used only until you save a layout in the browser. Saved layouts are written to `data/dashboard.json`, and the ⋯ menu's **Reset to defaults** restores the starter.

Card icons can be a dashboard-icons name (`proxmox.png`), a Simple Icons or Material Design Icons name, a full URL, or a built-in glyph such as `builtin:cpu`. Drop images into [`icons/`](icons/) to give the header logo a random pick on each load.

### Environment variables

All are optional.

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address. Use `127.0.0.1` to allow only a local reverse proxy. |
| `PORT` | `3000` | Listen port. |
| `SAMPLE_SEC` | `10` | Metric sampling interval in seconds (minimum 5). |
| `HISTORY_DAYS` | `7` | How long 5-minute averages are kept. Raw samples are kept for 24 h. |
| `DATA_DIR` | `./data` | Saved layout, layout history, metric database and caches. |
| `WIDGETS_FILE` | `./widgets.json` | Path to the connections file. |
| `ICONS_DIR` | `./icons` | Folder of header-logo images. |

```bash
PORT=8080 HISTORY_DAYS=30 python3 server.py
```

## Running it as a service

[`deploy/`](deploy/) contains a hardened systemd unit, an example environment file and step-by-step notes in [`deploy/INSTALL.md`](deploy/INSTALL.md). The service runs as an unprivileged user, keeps its state in `/var/lib`, and never needs a package install.

## API

The browser talks to a small JSON API. You can also use it directly.

| Route | Returns |
|---|---|
| `GET /api/health` | Server status, metric source and whether editing is locked. |
| `GET /api/widget/<id>` | Formatted stats for one card. |
| `GET /api/config` · `PUT /api/config` | Read or save the layout. |
| `GET /api/widgets/<id>` · `PUT /api/widgets/<id>` | Read (secrets masked) or save a connection. |
| `GET /api/history?keys=…&range=…` | Averaged time series for charts. |
| `GET /api/nerd` · `GET /api/services` | Snapshot for the Nerd page, and per-service uptime and outages. |

## Security

- **Set an edit password** if other people can reach the page. It is a convenience lock against accidental edits, not real authentication. The password is stored in plain text in `widgets.json`, so protect that file.
- **Credentials never reach the browser.** Secrets are masked when you read a connection, and the file is written with mode `600`.
- **Outbound requests are limited.** Ping, favicon and image fetches only reach hosts that appear in your layout.
- **TLS certificates are not verified for outbound calls.** Homelab services often use self-signed certificates. Only point the dashboard at services you trust.

## Project structure

```
dashboard/
├── server.py                 Backend: HTTP server, JSON API, metric collector, history store
├── demo/                     Local preview server and synthetic data
├── docs/dashboard-demo.webp  Screenshot of the local demo
├── widgets.example.json      Template for your private widgets.json
├── public/                   Front end, served as-is (no build step)
│   ├── index.html
│   ├── styles.css            Current (gummy) style
│   ├── classic.css           Original dark style, selectable in Settings
│   ├── manifest.webmanifest
│   └── js/                   ES modules: rendering, live data, editing, Nerd page
├── icons/                    Header-logo images
├── deploy/                   systemd unit, environment example, install guide
└── data/                     Runtime state, created on first run (git-ignored)
```

## Contributing

Issues and pull requests are welcome. The app is intentionally small: standard library only, plain HTML, CSS and JavaScript, and no build step. Please keep it that way.

## Asset credits

The bundled Inter and JetBrains Mono fonts use the SIL Open Font License 1.1. [Inter license](public/fonts/Inter-OFL.txt) · [JetBrains Mono license](public/fonts/JetBrainsMono-OFL.txt).

The demo uses service logos from Dashboard Icons to identify each service. [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) · [Collection license](public/demo-icons/LICENSE).
