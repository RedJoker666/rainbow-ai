#!/opt/miniconda3/bin/python3.13
"""Measure the built gallery against a real backend, PostgreSQL, and Redis."""

from __future__ import annotations

import argparse
import base64
import gzip
import http.client
import io
import json
import mimetypes
import os
import re
import statistics
import subprocess
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from PIL import Image
from playwright.sync_api import Browser, BrowserContext, Page, sync_playwright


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
DEFAULT_ID = IDS[DEFAULT_INDEX]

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


def slow_html_artwork(index: int) -> str:
    delay = PREVIEW_DRAW_DELAY_MS + index * 35
    return f"""<!doctype html><html><head><style>
html,body{{margin:0;width:100%;height:100%;overflow:hidden;background:#fff}}
canvas{{display:block;width:100%;height:100%;background:#fff}}
</style></head><body><canvas width="960" height="540"></canvas><script>
const canvas=document.querySelector('canvas'),context=canvas.getContext('2d');
const until=performance.now()+{delay};
while(performance.now()<until){{}}
context.fillStyle='#00c853';context.fillRect(0,0,canvas.width,canvas.height);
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
        content = slow_html_artwork(index)
    elif artwork_format == "png":
        content = SMALL_PNG
    else:
        content = SMALL_GIF
    CONTENTS[item_id] = {"format": artwork_format, "content": content}


def sql_text(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def seed_real_backend(args: argparse.Namespace) -> None:
    revision = int(time.time())
    now = int(time.time())
    rows = []
    for position, item in enumerate(ITEMS, 1):
        item_id = item["id"]
        artwork_format = item["format"]
        content = CONTENTS[item_id]["content"]
        image = "NULL"
        html = "''"
        if artwork_format == "html":
            html = sql_text(content)
        else:
            image = f"decode('{content}', 'base64')"
        rows.append(
            "("
            + ", ".join(
                [
                    sql_text(item_id),
                    sql_text(f"{position:032x}"),
                    str(args.owner_id),
                    sql_text("manual"),
                    sql_text(item["group"]),
                    sql_text(item["model"]),
                    sql_text(item["title"]),
                    sql_text(artwork_format),
                    html,
                    image,
                    f"decode('{base64.b64encode(COVERS[item_id]).decode()}', 'base64')",
                    "true",
                    str(position),
                    str(now),
                    str(now),
                ]
            )
            + ")"
        )
    sql = "\n".join(
        [
            "BEGIN;",
            "TRUNCATE featured_artworks;",
            "INSERT INTO featured_artworks "
            "(id, round_id, owner_id, source, target_group, target_model, title, "
            "format, html, image, cover, published, position, created_at, updated_at) VALUES",
            ",\n".join(rows) + ";",
            "UPDATE featured_galleries SET "
            f"default_id={sql_text(DEFAULT_ID)}, revision={revision} WHERE id=1;",
            "COMMIT;",
            "",
        ]
    )
    subprocess.run(
        [
            "rtk",
            "docker",
            "exec",
            "-i",
            args.postgres_container,
            "psql",
            "-U",
            args.database_user,
            "-d",
            args.database,
            "-v",
            "ON_ERROR_STOP=1",
        ],
        input=sql,
        text=True,
        check=True,
        stdout=subprocess.DEVNULL,
    )
    subprocess.run(
        ["rtk", "docker", "exec", args.redis_container, "redis-cli", "FLUSHDB"],
        check=True,
        stdout=subprocess.DEVNULL,
    )


@dataclass
class Event:
    method: str
    path: str
    started_ms: float
    ended_ms: float
    payload_bytes: int
    wire_bytes: int
    status: int
    cache_control: str
    etag: str
    if_none_match: str


class State:
    def __init__(self) -> None:
        self.started = time.monotonic()
        self.events: list[Event] = []
        self.lock = threading.Lock()

    def reset(self) -> float:
        with self.lock:
            self.started = time.monotonic()
            self.events = []
            return self.started

    def add(self, event: Event) -> None:
        with self.lock:
            self.events.append(event)

    def snapshot(self) -> list[Event]:
        with self.lock:
            return sorted(self.events, key=lambda event: event.started_ms)


STATE = State()
BACKEND = urlparse("http://127.0.0.1:13081")
BASE_URL = ""


def featured_delay(path: str) -> float:
    prefix = "/api/user/model-detection/featured"
    if path == prefix:
        return LIST_DELAY
    if path.startswith(prefix + "/") and path.endswith("/cover"):
        return COVER_DELAY
    if path.startswith(prefix + "/") and path.endswith("/content"):
        return CONTENT_DELAY
    return 0.0


class RealBackendHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def do_GET(self) -> None:
        self.handle_request()

    def do_HEAD(self) -> None:
        self.handle_request(send_body=False)

    def do_POST(self) -> None:
        self.handle_request()

    def do_PUT(self) -> None:
        self.handle_request()

    def do_DELETE(self) -> None:
        self.handle_request()

    def do_OPTIONS(self) -> None:
        self.handle_request()

    def handle_request(self, send_body: bool = True) -> None:
        if self.path.startswith("/api/"):
            self.proxy_api(send_body)
            return
        self.serve_static(send_body)

    def serve_static(self, send_body: bool) -> None:
        relative = urlparse(self.path).path.lstrip("/") or "index.html"
        target = (DIST / relative).resolve()
        if not target.is_relative_to(DIST.resolve()) or not target.is_file():
            target = DIST / "index.html"
        body = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        cache = (
            "public, max-age=31536000, immutable"
            if "/static/" in self.path
            else "no-cache"
        )
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if send_body:
            self.write_body(body)

    def proxy_api(self, send_body: bool) -> None:
        started = time.monotonic()
        length = int(self.headers.get("Content-Length", "0"))
        request_body = self.rfile.read(length) if length else None
        delay = featured_delay(urlparse(self.path).path)
        if delay:
            time.sleep(delay)

        hop_headers = {
            "connection",
            "content-length",
            "host",
            "keep-alive",
            "proxy-authenticate",
            "proxy-authorization",
            "te",
            "trailer",
            "transfer-encoding",
            "upgrade",
        }
        headers = {
            name: value
            for name, value in self.headers.items()
            if name.lower() not in hop_headers
        }
        headers["Host"] = BACKEND.netloc
        connection = http.client.HTTPConnection(
            BACKEND.hostname or "127.0.0.1", BACKEND.port or 80, timeout=30
        )
        connection.request(
            self.command, self.path, body=request_body, headers=headers
        )
        response = connection.getresponse()
        wire = response.read()
        status = response.status
        response_headers = response.getheaders()
        connection.close()

        response_header = {
            name.lower(): value for name, value in response_headers
        }
        payload = wire
        if response_header.get("content-encoding") == "gzip" and wire:
            payload = gzip.decompress(wire)
        ended = time.monotonic()
        if urlparse(self.path).path.startswith(
            "/api/user/model-detection/featured"
        ):
            STATE.add(
                Event(
                    method=self.command,
                    path=urlparse(self.path).path,
                    started_ms=(started - STATE.started) * 1000,
                    ended_ms=(ended - STATE.started) * 1000,
                    payload_bytes=len(payload),
                    wire_bytes=len(wire),
                    status=status,
                    cache_control=response_header.get("cache-control", ""),
                    etag=response_header.get("etag", ""),
                    if_none_match=self.headers.get("If-None-Match", ""),
                )
            )

        self.send_response(status)
        skip = hop_headers | {"date", "server", "content-encoding"}
        for name, value in response_headers:
            if name.lower() not in skip:
                self.send_header(name, value)
        if response_header.get("content-encoding"):
            self.send_header("Content-Encoding", response_header["content-encoding"])
        self.send_header("Content-Length", str(len(wire)))
        self.send_header("Connection", "close")
        self.end_headers()
        if send_body and wire:
            self.write_body(wire)

    def write_body(self, body: bytes) -> None:
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass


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


def wait_for_green_preview(
    page: Page, start: float, timeout: float = 15.0
) -> tuple[float, dict[str, float]]:
    page.wait_for_function(
        """() => {
          const frame = document.querySelector(
            '.featured-slot[data-depth="0"] iframe'
          )
          return frame && getComputedStyle(frame.parentElement.parentElement).opacity !== '0'
        }""",
        timeout=timeout * 1000,
    )
    frame_box = page.locator(
        '.featured-slot[data-depth="0"] iframe'
    ).bounding_box()
    if frame_box is None:
        raise RuntimeError("The central preview iframe has no rendered box")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        red, green, blue = sample_preview_pixel(page, frame_box)
        if red < 80 and green > 150 and blue < 130:
            return (time.monotonic() - start) * 1000, frame_box
        page.wait_for_timeout(20)
    raise RuntimeError("The central preview did not draw its green frame")


def events() -> list[dict[str, Any]]:
    return [
        {
            "method": event.method,
            "path": event.path,
            "started_ms": round(event.started_ms, 1),
            "ended_ms": round(event.ended_ms, 1),
            "payload_bytes": event.payload_bytes,
            "wire_bytes": event.wire_bytes,
            "status": event.status,
            "cache_control": event.cache_control,
            "etag": event.etag,
            "if_none_match": event.if_none_match,
        }
        for event in STATE.snapshot()
    ]


def login(context: BrowserContext, page: Page, username: str, password: str) -> dict[str, Any]:
    page.goto(f"{BASE_URL}/", wait_until="domcontentloaded", timeout=30_000)
    result = page.evaluate(
        """async credentials => {
          const response = await fetch('/api/user/login', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(credentials),
          })
          return {status: response.status, body: await response.json()}
        }""",
        {"username": username, "password": password},
    )
    if result["status"] != 200 or not result["body"].get("success"):
        raise RuntimeError(f"Login failed: {result['status']} {result['body']}")
    return result["body"]["data"]


def measure_navigation(page: Page, *, refresh: bool) -> dict[str, Any]:
    start = STATE.reset()
    if refresh:
        page.reload(wait_until="commit", timeout=30_000)
    else:
        page.goto(
            f"{BASE_URL}/model-detection?tab=all",
            wait_until="commit",
            timeout=30_000,
        )
    try:
        page.locator('[title="Fixture 4"]').wait_for(state="visible", timeout=15_000)
    except Exception as error:
        raise RuntimeError(page.locator("body").inner_text()[:1_000]) from error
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
    page.wait_for_selector(
        '.featured-slot[data-depth="0"] iframe', state="attached", timeout=30_000
    )
    iframe_mount_ms = (time.monotonic() - start) * 1000
    preview_ms, frame_box = wait_for_green_preview(page, start)
    recorded = events()
    return {
        "title_visible_ms": round(title_ms, 1),
        "central_cover_visible_ms": round(cover_ms, 1),
        "preview_iframe_mounted_ms": round(iframe_mount_ms, 1),
        "preview_pixel_visible_ms": round(preview_ms, 1),
        "preview_box": {key: round(value, 1) for key, value in frame_box.items()},
        "featured_request_count": len(recorded),
        "featured_payload_bytes": sum(event["payload_bytes"] for event in recorded),
        "featured_wire_bytes": sum(event["wire_bytes"] for event in recorded),
        "events": recorded,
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


def compare_baseline(
    baseline: dict[str, Any], current: dict[str, Any]
) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for phase in ("first_entry", "ordinary_refresh"):
        before = baseline["summary"][phase]["median"]
        after = current[phase]["median"]
        result[phase] = {}
        for name, after_value in after.items():
            before_value = before[name]
            delta = after_value - before_value
            percent = round(delta / before_value * 100, 1) if before_value else 0
            result[phase][name] = {
                "baseline": before_value,
                "current": after_value,
                "delta": round(delta, 1),
                "percent": percent,
            }
    return result


def browser_executable() -> str | None:
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE")
    if executable:
        return executable
    candidates = sorted(
        (
            Path.home() / "Library/Caches/ms-playwright"
        ).glob(
            "chromium_headless_shell-*/"
            "chrome-headless-shell-mac-arm64/chrome-headless-shell"
        )
    )
    return str(candidates[-1]) if candidates else None


def exercise_session(page: Page, session: dict[str, Any]) -> dict[str, Any]:
    STATE.reset()
    page.get_by_role(
        "button", name=re.compile(r"Open artwork: Fixture 4")
    ).click()
    page.get_by_role("dialog", name="Fixture 4").wait_for(state="visible", timeout=30_000)
    page.wait_for_function(
        """() => {
          const frame = document.querySelector('[role="dialog"] iframe')
          return frame && getComputedStyle(frame.parentElement.parentElement).opacity === '1'
        }""",
        timeout=30_000,
    )
    reopened = events()
    page.get_by_role("button", name="Close").click()
    page.get_by_role("dialog").wait_for(state="detached", timeout=10_000)

    STATE.reset()
    logout_response = page.context.request.post(
        f"{BASE_URL}/api/user/auth/logout",
        headers={
            "Authorization": f"Bearer {session['access_token']}",
            "X-Auth-Session": session["session"]["sid"],
            "Origin": BASE_URL,
        },
        data={},
    )
    logout = {"status": logout_response.status, "body": logout_response.json()}
    if logout["status"] != 200 or not logout["body"].get("success"):
        raise RuntimeError("Logout failed")
    page.goto(f"{BASE_URL}/", wait_until="domcontentloaded", timeout=30_000)
    old_cover = page.evaluate(
        """async ({id, token, sid}) => {
          const response = await fetch(
            `/api/user/model-detection/featured/${id}/cover`,
            {
              cache: 'reload',
              headers: {
                'Authorization': 'Bearer ' + token,
                'X-Auth-Session': sid,
              },
            }
          )
          return {status: response.status, bytes: (await response.arrayBuffer()).byteLength}
        }""",
        {
            "id": DEFAULT_ID,
            "token": session["access_token"],
            "sid": session["session"]["sid"],
        },
    )
    denied = events()
    remaining = page.locator(
        '.featured-gallery img, .featured-gallery iframe'
    ).count()
    return {
        "same_page_reopen_events": reopened,
        "logout_status": logout["status"],
        "old_cover_after_logout": old_cover,
        "old_cover_events": denied,
        "featured_media_after_logout": remaining,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--backend",
        default="http://127.0.0.1:13081",
        help="Running new backend used for real Redis and PostgreSQL verification",
    )
    parser.add_argument("--postgres-container", default="featured-verify-pg")
    parser.add_argument("--redis-container", default="featured-verify-redis")
    parser.add_argument("--database", default="featured_verify")
    parser.add_argument("--database-user", default="root")
    parser.add_argument("--owner-id", type=int, default=1)
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).with_name("real-backend.json"),
    )
    parser.add_argument(
        "--baseline",
        type=Path,
        default=Path(__file__).with_name("baseline.json"),
    )
    args = parser.parse_args()
    username = os.environ.get("FEATURED_VERIFY_USERNAME")
    password = os.environ.get("FEATURED_VERIFY_PASSWORD")
    if not username or not password:
        raise SystemExit(
            "Set FEATURED_VERIFY_USERNAME and FEATURED_VERIFY_PASSWORD"
        )

    global BACKEND, BASE_URL
    BACKEND = urlparse(args.backend)
    seed_real_backend(args)
    server = ThreadingHTTPServer(("127.0.0.1", 0), RealBackendHandler)
    BASE_URL = f"http://127.0.0.1:{server.server_port}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    first_entries = []
    refreshes = []
    session_results = []
    browser_version = ""
    try:
        with sync_playwright() as playwright:
            browser: Browser = playwright.chromium.launch(
                headless=True, executable_path=browser_executable()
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
                session = login(context, page, username, password)
                first = measure_navigation(page, refresh=False)
                covers = [
                    event
                    for event in first["events"]
                    if event["path"].endswith("/cover")
                ]
                if not covers or covers[0]["path"].split("/")[-2] != DEFAULT_ID:
                    raise RuntimeError("The selected cover was not scheduled first")
                if covers[0]["status"] != 200:
                    raise RuntimeError("The first selected cover request was not 200")
                if first["central_cover_visible_ms"] >= first["preview_pixel_visible_ms"]:
                    raise RuntimeError("The central cover was not visible before preview")
                first_entries.append(first)

                refresh = measure_navigation(page, refresh=True)
                refresh_covers = [
                    event
                    for event in refresh["events"]
                    if event["path"].endswith("/cover")
                ]
                if not refresh_covers or any(
                    event["status"] != 304 or event["wire_bytes"] != 0
                    for event in refresh_covers
                ):
                    raise RuntimeError("An ordinary refresh cover was not an empty 304")
                refresh_content = [
                    event
                    for event in refresh["events"]
                    if event["path"].endswith("/content")
                ]
                if not refresh_content or any(
                    event["status"] != 200 or event["if_none_match"]
                    for event in refresh_content
                ):
                    raise RuntimeError("A page reload reused content from memory")
                refreshes.append(refresh)

                session_result = exercise_session(page, session)
                reopened = [
                    event
                    for event in session_result["same_page_reopen_events"]
                    if event["path"].endswith("/content")
                ]
                if not reopened or reopened[0]["status"] != 304:
                    raise RuntimeError("Reopening the viewer did not reuse the paired content")
                if session_result["old_cover_after_logout"]["status"] != 401:
                    raise RuntimeError("The revoked session could still request the old cover")
                if session_result["featured_media_after_logout"] != 0:
                    raise RuntimeError("Featured media remained after logout")
                session_results.append(session_result)
                context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    report = {
        "label": "real-backend",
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
            "server": "built web/dist served by a delay proxy over the real backend",
            "http_cache": "new frontend, real Redis cache, PostgreSQL shared primary",
            "delays_ms": {
                "list": int(LIST_DELAY * 1000),
                "cover": int(COVER_DELAY * 1000),
                "content": int(CONTENT_DELAY * 1000),
            },
        },
        "fixture": {
            "items": 7,
            "default_index": DEFAULT_INDEX,
            "formats": [item["format"] for item in ITEMS],
            "cover_dimensions": [360, 225],
            "cover_png_bytes": [len(COVERS[item_id]) for item_id in IDS],
            "central_preview_draw_delay_ms": PREVIEW_DRAW_DELAY_MS
            + DEFAULT_INDEX * 35,
        },
        "trials": {
            "first_entry": first_entries,
            "ordinary_refresh": refreshes,
            "session": session_results,
        },
        "summary": {
            "first_entry": summarize(first_entries),
            "ordinary_refresh": summarize(refreshes),
        },
    }
    baseline = json.loads(args.baseline.read_text())
    report["comparison_to_baseline"] = compare_baseline(baseline, report["summary"])
    args.output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
