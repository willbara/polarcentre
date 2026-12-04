# Installing with systemd

The dashboard needs only Python 3.9+ and its standard library, so there is nothing to `pip install`.
The steps below run as root on the machine or container that will host it.

Replace `192.168.1.10` and the example hostnames with your own addresses throughout.

```bash
# 1. App files (read-only for the service)
mkdir -p /opt/polarcentre-dashboard
cp -r server.py public icons deploy /opt/polarcentre-dashboard/

# 2. Service user
useradd --system --no-create-home --shell /usr/sbin/nologin dashboard

# 3. Optional settings, and the unit
cp deploy/dashboard.env.example /etc/polarcentre-dashboard.env
cp deploy/polarcentre-dashboard.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now polarcentre-dashboard     # creates /var/lib/polarcentre-dashboard

# 4. Your widget connections (credentials stay on the server) and, optionally, your saved layout
#    Start from widgets.example.json and fill in your own values before installing it.
install -o dashboard -g dashboard -m 600 widgets.json /var/lib/polarcentre-dashboard/widgets.json
systemctl restart polarcentre-dashboard
```

State lives in `/var/lib/polarcentre-dashboard`, not in `/opt`, so updates never touch your layout,
history or credentials.

## Edit password (optional)

Set `"editPassword": "…"` at the top of `/var/lib/polarcentre-dashboard/widgets.json` to lock
editing. The value is stored in plain text, and the file is readable only by the service user.
An empty value leaves editing unlocked. The server reads the file on every request, so no restart
is needed.

## Exposing it

Point a reverse proxy (for example Nginx Proxy Manager) at `http://<this host>:3000`.
Anyone who can reach the page can view it. Without an edit password, they can also change the
layout and widget connections, so keep it on your LAN or put an access list in front of it.

## Useful commands

```bash
systemctl status polarcentre-dashboard
journalctl -u polarcentre-dashboard -f        # logs
systemctl restart polarcentre-dashboard       # after updating files in /opt
```

## Updating

Copy the new `server.py`, `public/` and `icons/` over `/opt/polarcentre-dashboard`, then restart the
service. Your layout, history and credentials in `/var/lib/polarcentre-dashboard` are left alone.
