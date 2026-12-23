#!/opt/miniconda3/bin/python3.13
"""Measure the featured gallery against a fixed, isolated browser fixture."""

from __future__ import annotations

import argparse
import base64
import gzip
import io
import json
import mimetypes
import os
import statistics
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from PIL import Image
from playwright.sync_api import Browser, Page, sync_playwright


ROOT = Path(__file__).resolve().parents[4]
DIST = ROOT / "web" / "dist"
VIEWPORT = {"width": 1440, "height": 1000}
TRIALS = 3
LIST_DELAY = 0.35
COVER_DELAY = 0.60
CONTENT_DELAY = 0.90
PREVIEW_DRAW_DELAY_MS = 400
IDS = [f"{index:032x}" for index in range(1, 8)]
DEFAULT_INDEX = 3

SMALL_PNG = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
    "+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
SMALL_GIF = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="


def deterministic_cover(index: int) -> bytes:
    width, height = 360, 225
    state = index * 0x9E3779B1
    pixels = bytearray(width * height * 3)
    for offset in range(0, len(pixels), 3):
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        pixels[offset] = (state >> 16) & 0xFF
        pixels[offset + 1] = (state >> 8) & 0xFF
        pixels[offset + 2] = state & 0xFF
    image = Image.frombytes("RGB", (width, height), bytes(pixels))
    output = io.BytesIO()
    image.save(output, format="PNG", compress_level=9)
    return output.getvalue()


COVERS = {item_id: deterministic_cover(index) for index, item_id in enumerate(IDS, 1)}


def html_artwork(index: int) -> str:
    return f"""<!doctype html><html><head><style>
html,body{{margin:0;width:100%;height:100%;overflow:hidden;background:#fff}}
canvas{{display:block;width:100%;height:100%;background:#fff}}
</style></head><body><canvas width="960" height="540"></canvas><script>
const canvas=document.querySelector('canvas'),context=canvas.getContext('2d');
setTimeout(()=>{{
  context.fillStyle='#00c853';context.fillRect(0,0,canvas.width,canvas.height);
}},{PREVIEW_DRAW_DELAY_MS + index * 35});
</script></body></html>"""


ITEMS = [
    {
        "id": item_id,
        "title": f"Fixture {index}",
        "model": f"model-{index}",
        "group": "Fixture Group",
        "format": ("png" if index == 2 else "gif" if index == 6 else "html"),
        "has_cover": True,
    }
    for index, item_id in enumerate(IDS, 1)
]
CONTENTS = {}
for index, item_id in enumerate(IDS, 1):
    artwork_format = ITEMS[index - 1]["format"]
    if artwork_format == "html":
        content = html_artwork(index)
    elif artwork_format == "png":
        content = SMALL_PNG
    else:
        content = SMALL_GIF
    CONTENTS[item_id] = {"format": artwork_format, "content": content}


@dataclass
class Event:
    method: str
    path: str
    started_ms: float
    ended_ms: float
    delay_ms: int
    payload_bytes: int
    wire_bytes: int
    status: int
    cache_control: str
    etag: str


class FixtureState:
    def __init__(self) -> None:
        self.started = time.monotonic()
        self.events: list[Event] = []
        self.lock = threading.Lock()

    def reset(self) -> None:
        with self.lock:
            self.started = time.monotonic()
            self.events = []

    def add(self, event: Event) -> None:
        with self.lock:
            self.events.append(event)

    def snapshot(self) -> list[Event]:
        with self.lock:
            return sorted(self.events, key=lambda event: event.started_ms)


STATE = FixtureState()


def auth_bundle() -> dict[str, Any]:
    now = int(time.time())
    return {
        "access_token": "fixture-access-token",
        "token_type": "Bearer",
        "access_expires_at": now + 86400,
        "user": {
            "id": 7,
            "username": "fixture",
            "display_name": "Fixture User",
            "role": 1,
            "status": 1,
            "group": "default",
        },
        "session": {
            "sid": "fixture-session",
            "current": True,
            "login_method": "password",
            "ip": "127.0.0.1",
            "user_agent": "featured-loading-fixture",
            "created_at": now - 60,
            "last_active_at": now,
            "expires_at": now + 86400,
        },
    }


class FixtureHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def do_GET(self) -> None:
        self.handle_request(send_body=True)

    def do_HEAD(self) -> None:
        self.handle_request(send_body=False)

    def do_POST(self) -> None:
        self.handle_request(send_body=True)

    def handle_request(self, send_body: bool) -> None:
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.handle_api(parsed.path, send_body)
            return
        self.handle_static(parsed.path, send_body)

    def handle_static(self, path: str, send_body: bool) -> None:
        relative = path.lstrip("/") or "index.html"
        target = (DIST / relative).resolve()
        if not target.is_relative_to(DIST.resolve()) or not target.is_file():
            target = DIST / "index.html"
        body = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.respond(
            status=200,
            body=body,
            content_type=content_type,
            cache_control=(
                "public, max-age=31536000, immutable"
                if "/static/" in path
                else "no-cache"
            ),
            send_body=send_body,
        )

    def handle_api(self, path: str, send_body: bool) -> None:
        started = time.monotonic()
        delay = 0.0
        content_type = "application/json"
        cache_control = "private, no-store"
        etag = ""
        status = 200
        payload: bytes

        if path == "/api/home/setup" or path == "/api/setup":
            payload = self.json_bytes({"success": True, "data": {"status": True}})
        elif path == "/api/user/auth/refresh":
            payload = self.json_bytes({"success": True, "data": auth_bundle()})
        elif path == "/api/status":
            payload = self.json_bytes(
                {
                    "success": True,
                    "data": {
                        "system_name": "Featured Fixture",
                        "version": "measurement",
                        "logo": "/favicon.ico",
                    },
                }
            )
        elif path == "/api/notice":
            payload = self.json_bytes({"success": True, "data": ""})
        elif path == "/api/user/model-detection/featured":
            delay = LIST_DELAY
            payload = self.json_bytes(
                {
                    "success": True,
                    "data": {
                        "items": ITEMS,
                        "default_id": IDS[DEFAULT_INDEX],
                    },
                }
            )
        elif path == "/api/user/model-detection/overview":
            payload = self.json_bytes(
                {
                    "success": True,
                    "data": {
                        "items": [],
                        "next": "",
                        "since": int(time.time()) - 3600,
                        "until": int(time.time()),
                        "groups": [],
                    },
                }
            )
        elif path.startswith("/api/user/model-detection/featured/") and path.endswith(
            "/cover"
        ):
            item_id = path.split("/")[-2]
            if item_id not in COVERS:
                status = 404
                payload = self.json_bytes(
                    {
                        "success": False,
                        "message": "Featured artwork is unavailable.",
                    }
                )
            else:
                delay = COVER_DELAY
                content_type = "image/png"
                payload = COVERS[item_id]
        elif path.startswith("/api/user/model-detection/featured/") and path.endswith(
            "/content"
        ):
            item_id = path.split("/")[-2]
            if item_id not in CONTENTS:
                status = 404
                payload = self.json_bytes(
                    {
                        "success": False,
                        "message": "Featured artwork is unavailable.",
                    }
                )
            else:
                if item_id == IDS[DEFAULT_INDEX]:
                    delay = CONTENT_DELAY
                payload = self.json_bytes(
                    {"success": True, "data": CONTENTS[item_id]}
                )
        else:
            payload = self.json_bytes({"success": True, "data": {}})

        if delay:
            time.sleep(delay)
        should_gzip = (
            status == 200
            and "gzip" in self.headers.get("Accept-Encoding", "")
            and len(payload) >= 1024
        )
        wire = gzip.compress(payload, compresslevel=6) if should_gzip else payload
        headers = {
            "Cache-Control": cache_control,
            "Vary": "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
        }
        if should_gzip:
            headers["Content-Encoding"] = "gzip"
        if etag:
            headers["ETag"] = etag
        self.respond(
            status=status,
            body=wire,
            content_type=content_type,
            cache_control=cache_control,
            extra_headers=headers,
            send_body=send_body,
            measured_payload=payload,
            etag=etag,
        )
        if path.startswith("/api/user/model-detection/featured"):
            ended = time.monotonic()
            STATE.add(
                Event(
                    method=self.command,
                    path=path,
                    started_ms=(started - STATE.started) * 1000,
                    ended_ms=(ended - STATE.started) * 1000,
                    delay_ms=int(delay * 1000),
                    payload_bytes=len(payload),
                    wire_bytes=len(wire),
                    status=status,
                    cache_control=cache_control,
                    etag=etag,
                )
            )

    @staticmethod
    def json_bytes(data: Any) -> bytes:
        return json.dumps(data, separators=(",", ":")).encode()

    def respond(
        self,
        *,
        status: int,
        body: bytes,
        content_type: str,
        cache_control: str,
        send_body: bool = True,
        extra_headers: dict[str, str] | None = None,
        measured_payload: bytes | None = None,
        etag: str = "",
    ) -> None:
        del measured_payload, etag
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        for name, value in (extra_headers or {}).items():
            if name.lower() in {"cache-control", "content-length"}:
                continue
            self.send_header(name, value)
        self.end_headers()
        if send_body:
            self.wfile.write(body)


def sample_preview_pixel(page: Page, frame_box: dict[str, float]) -> tuple[int, int, int]:
    clip = {
        "x": frame_box["x"] + frame_box["width"] * 0.25,
        "y": frame_box["y"] + frame_box["height"] * 0.25,
        "width": max(2, frame_box["width"] * 0.5),
        "height": max(2, frame_box["height"] * 0.5),
    }
    screenshot = page.screenshot(clip=clip)
    red, green, blue = Image.open(io.BytesIO(screenshot)).convert("RGB").getpixel(
        (1, 1)
    )
    return red, green, blue


def wait_for_green_preview(page: Page, start: float, timeout: float = 8.0) -> tuple[float, dict[str, float]]:
    locator = page.locator('.featured-slot[data-depth="0"] iframe')
    locator.wait_for(state="visible", timeout=timeout * 1000)
    frame_box = locator.bounding_box()
    if frame_box is None:
        raise RuntimeError("The central preview iframe has no rendered box")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        red, green, blue = sample_preview_pixel(page, frame_box)
        if red < 80 and green > 150 and blue < 130:
            return (time.monotonic() - start) * 1000, frame_box
        page.wait_for_timeout(20)
    raise RuntimeError("The central preview did not draw its green frame")


def featured_events() -> list[dict[str, Any]]:
    return [
        {
            "method": event.method,
            "path": event.path,
            "started_ms": round(event.started_ms, 1),
            "ended_ms": round(event.ended_ms, 1),
            "delay_ms": event.delay_ms,
            "payload_bytes": event.payload_bytes,
            "wire_bytes": event.wire_bytes,
            "status": event.status,
            "cache_control": event.cache_control,
            "etag": event.etag,
        }
        for event in STATE.snapshot()
        if event.path.startswith("/api/user/model-detection/featured")
    ]


def measure_navigation(page: Page, *, refresh: bool) -> dict[str, Any]:
    STATE.reset()
    start = STATE.started
    if refresh:
        page.reload(wait_until="commit", timeout=30_000)
    else:
        page.goto(
            f"{BASE_URL}/model-detection?tab=all",
            wait_until="commit",
            timeout=30_000,
        )
    try:
        page.locator('[title="Fixture 4"]').wait_for(state="visible", timeout=10_000)
    except Exception as error:
        body = page.locator("body").inner_text(timeout=2_000)[:1_000]
        raise RuntimeError(f"{page.url}\n{body}") from error
    title_ms = (time.monotonic() - start) * 1000

    cover = page.locator('.featured-slot[data-depth="0"] img')
    cover.wait_for(state="visible", timeout=30_000)
    page.wait_for_function(
        """() => {
          const image = document.querySelector('.featured-slot[data-depth="0"] img')
          return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
        }""",
        timeout=30_000,
    )
    cover_ms = (time.monotonic() - start) * 1000
    iframe_mount_ms = None
    page.wait_for_selector(
        '.featured-slot[data-depth="0"] iframe', state="visible", timeout=30_000
    )
    iframe_mount_ms = (time.monotonic() - start) * 1000
    preview_ms, frame_box = wait_for_green_preview(page, start, timeout=10)
    events = featured_events()
    return {
        "title_visible_ms": round(title_ms, 1),
        "central_cover_visible_ms": round(cover_ms, 1),
        "preview_iframe_mounted_ms": round(iframe_mount_ms, 1),
        "preview_pixel_visible_ms": round(preview_ms, 1),
        "preview_box": {key: round(value, 1) for key, value in frame_box.items()},
        "featured_request_count": len(events),
        "featured_payload_bytes": sum(event["payload_bytes"] for event in events),
        "featured_wire_bytes": sum(event["wire_bytes"] for event in events),
        "events": events,
    }


def summarize(trials: list[dict[str, Any]]) -> dict[str, Any]:
    measurements = [
        "title_visible_ms",
        "central_cover_visible_ms",
        "preview_iframe_mounted_ms",
        "preview_pixel_visible_ms",
        "featured_request_count",
        "featured_payload_bytes",
        "featured_wire_bytes",
    ]
    return {
        "median": {
            name: round(statistics.median(trial[name] for trial in trials), 1)
            for name in measurements
        },
        "range": {
            name: [
                round(min(trial[name] for trial in trials), 1),
                round(max(trial[name] for trial in trials), 1),
            ]
            for name in measurements
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).with_name("baseline.json"),
    )
    parser.add_argument("--label", default="baseline")
    args = parser.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
    global BASE_URL
    BASE_URL = f"http://127.0.0.1:{server.server_port}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    first_entries = []
    refreshes = []
    browser_version = ""
    try:
        with sync_playwright() as playwright:
            executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE")
            if not executable:
                candidates = sorted(
                    (
                        Path.home()
                        / "Library/Caches/ms-playwright"
                    ).glob(
                        "chromium_headless_shell-*/"
                        "chrome-headless-shell-mac-arm64/chrome-headless-shell"
                    )
                )
                if candidates:
                    executable = str(candidates[-1])
            browser: Browser = playwright.chromium.launch(
                headless=True,
                executable_path=executable,
            )
            browser_version = browser.version
            for _ in range(TRIALS):
                context = browser.new_context(
                    viewport=VIEWPORT,
                    device_scale_factor=1,
                    locale="en-US",
                    timezone_id="UTC",
                    color_scheme="light",
                    reduced_motion="no-preference",
                    service_workers="block",
                )
                page = context.new_page()
                page.on(
                    "pageerror",
                    lambda error: print(f"browser page error: {error}"),
                )
                page.on(
                    "console",
                    lambda message: (
                        print(f"browser console: {message.text}")
                        if message.type == "error"
                        else None
                    ),
                )
                first_entries.append(measure_navigation(page, refresh=False))
                refreshes.append(measure_navigation(page, refresh=True))
                context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    report = {
        "label": args.label,
        "recorded_at": datetime.now(UTC).isoformat(),
        "environment": {
            "browser": f"Playwright bundled Chromium {browser_version}",
            "headless": True,
            "viewport": VIEWPORT,
            "device_scale_factor": 1,
            "locale": "en-US",
            "timezone": "UTC",
            "reduced_motion": "no-preference",
            "service_workers": "blocked",
            "server": "isolated Python fixture serving web/dist at 127.0.0.1",
            "compression": "gzip for successful API responses of at least 1024 bytes",
            "http_cache": "current implementation; independent fresh context per trial",
        },
        "fixture": {
            "items": 7,
            "default_index": DEFAULT_INDEX,
            "formats": [item["format"] for item in ITEMS],
            "cover_dimensions": [360, 225],
            "cover_png_bytes": [len(COVERS[item_id]) for item_id in IDS],
            "list_delay_ms": int(LIST_DELAY * 1000),
            "cover_delay_ms": int(COVER_DELAY * 1000),
            "html_content_delay_ms": int(CONTENT_DELAY * 1000),
            "central_preview_draw_delay_ms": PREVIEW_DRAW_DELAY_MS + DEFAULT_INDEX * 35,
            "preview_observation": "first composited center pixel matching the fixture green (#00c853)",
        },
        "trials": {
            "first_entry": first_entries,
            "ordinary_refresh": refreshes,
        },
        "summary": {
            "first_entry": summarize(first_entries),
            "ordinary_refresh": summarize(refreshes),
        },
    }
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
