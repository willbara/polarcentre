"""Run the local Polarcentre demo with `python3 -m demo`."""

import argparse
import json
from html import escape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from .fixtures import DEMO_TIMESTAMP, HISTORY_DAYS, LAYOUT, SERVICES, SNAPSHOT, UPTIME, WIDGETS, history, service_report

PUBLIC = Path(__file__).resolve().parents[1] / "public"


def query_int(query, key, default, minimum, maximum):
    return max(minimum, min(maximum, int(query.get(key, [default])[0])))


class DemoHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC, **kwargs)

    def send_body(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data, status=200):
        self.send_body(status, "application/json; charset=utf-8", json.dumps(data).encode("utf-8"))

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api/favicon":
            self.path = "/app-icon.svg"
            return super().do_GET()
        if url.path.startswith("/api/"):
            try:
                return self.route_api(url.path, parse_qs(url.query))
            except ValueError:
                return self.send_json({"error": "Invalid query parameter"}, 400)
        if url.path in SERVICES:
            card, ms = SERVICES[url.path]
            name, description = escape(card["name"]), escape(card["description"])
            return self.send_body(200, "text/html; charset=utf-8", f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{name} · Polarcentre demo</title>
<link rel="stylesheet" href="/styles.css">
<main class="page">
  <div class="nhead"><div><div class="eyebrow">Polarcentre demo</div><h2>{name}</h2></div>
  <a class="btn" href="/">Dashboard</a></div>
  <p>{description} · Simulated service · {ms} ms</p>
</main>
</html>""".encode("utf-8"))
        return super().do_GET()

    def do_PUT(self):
        self.send_json({"error": "The demo is read-only"}, 403)

    def route_api(self, path, query):
        if path == "/api/health":
            return self.send_json({"ok": True, "read_only": True, "demo_time": DEMO_TIMESTAMP * 1000})
        if path == "/api/config":
            return self.send_json(LAYOUT)
        if path == "/api/icons":
            return self.send_json([])
        if path == "/api/uptime":
            return self.send_json({"seconds": UPTIME})
        if path == "/api/nerd":
            return self.send_json(SNAPSHOT)
        if path.startswith("/api/widget/"):
            data = WIDGETS.get(unquote(path.removeprefix("/api/widget/")))
            return self.send_json(data) if data is not None else self.send_json({"error": "Unknown widget"}, 404)
        if path == "/api/ping":
            service = SERVICES.get(query.get("url", [""])[0])
            if not service:
                return self.send_json({"ok": False, "err": "Unknown demo service"})
            ms = service[1]
            return self.send_json({"ok": True, "ms": ms, "status": 200, "history": [ms - 2, ms, ms + 3, ms] * 7})
        if path in ("/api/history", "/api/services"):
            seconds = query_int(query, "range", 3600, 60, HISTORY_DAYS * 86400)
            if path == "/api/services":
                return self.send_json(list(service_report(seconds, DEMO_TIMESTAMP)))
            points = query_int(query, "points", 240, 2, 300)
            keys = query.get("keys", [""])[0].split(",")[:80]
            return self.send_json(history(filter(None, keys), seconds, points, DEMO_TIMESTAMP))
        return self.send_json({"error": "Not found"}, 404)

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/"):
            super().log_message(fmt, *args)


def main():
    parser = argparse.ArgumentParser(description="Preview Polarcentre with a simulated homelab.")
    parser.add_argument("--port", type=int, default=3001, help="local HTTP port (default: 3001)")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), DemoHandler) as server:
        print(f"Polarcentre demo → http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
