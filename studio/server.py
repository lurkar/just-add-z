"""Just Add Z local server.

Serves the Just Add Z web app and a small bridge API so Claude (or the Claude
mod) can drive the open 3D window: send a command, wait for the window to run
it, get the result. Python standard library only. Listens on 127.0.0.1 only.

    python server.py [--port 8765] [--open] [--data <folder>]      (python3 on a Mac or Linux)

--data names the folder for the person's own files: settings.json (their choices and any
Tripo key), exports/, inbox/, cache/ and server.log. The Claude mod passes its plugin data
folder, which outlives updates. Without it they sit next to this file.
"""
import argparse
import filecmp
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))


def _data_arg():
    """The --data folder, read before engines.py is imported (it reads STUDIO_DATA)."""
    argv = sys.argv[1:]
    for i, a in enumerate(argv):
        if a == "--data" and i + 1 < len(argv):
            return argv[i + 1]
        if a.startswith("--data="):
            return a[len("--data="):]
    return None


if _data_arg():
    os.environ["STUDIO_DATA"] = os.path.abspath(os.path.expanduser(_data_arg()))
DATA = os.path.abspath(os.environ.get("STUDIO_DATA") or ROOT)

import engines  # noqa: E402  (after STUDIO_DATA is set)

VERSION = "0.5.0"
EXPORTS = os.path.join(DATA, "exports")
INBOX = os.path.join(DATA, "inbox")
CACHE = os.path.join(DATA, "cache")
DATA_URLS = ("inbox", "exports", "cache")  # served from DATA, the rest of the page from ROOT
PRIVATE ={"server.py", "engines.py", "local.py", "setup_engines.py", "settings.json", "settings.json.tmp", "server.log"}
SUBDIR = re.compile(r"^[a-z0-9_-]{1,32}$")
MAX_BODY = 512 * 1024 * 1024
SAVE_EXT = {".glb", ".gltf", ".fbx", ".usdz", ".obj", ".png", ".jpg", ".jpeg", ".webp", ".webm", ".mp4", ".json"}
UPLOAD_EXT = {".png", ".jpg", ".jpeg", ".webp", ".glb", ".gltf", ".fbx", ".obj", ".bvh", ".mp4", ".webm"}

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("model/gltf-binary", ".glb")
mimetypes.add_type("model/gltf+json", ".gltf")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("model/vnd.usdz+zip", ".usdz")
mimetypes.add_type("application/octet-stream", ".fbx")

lock = threading.Condition()
clients = {}      # id -> {"seen": t, "focus": t, "waiting": bool, "pane": bool}
pending = []      # [{"id", "cmd", "args", "target", "created"}]
results = {}      # id -> {"ok", "result"/"error"}
open_jobs = {}    # id -> (deadline, timeout s): commands someone still waits for
taken = {}        # id -> the window (client id) that took the command and has not answered yet
LOST = ("The Just Add Z window was closed or reloaded while this command ran, so its answer is lost. "
        "What it was making (a motion, a model) may still have been finished and saved: "
        "look with get_state before you run the command again.")
latest_state = {"state": None, "at": 0, "client": None}
page_error = {"text": "", "at": 0.0}  # the last thing a page said went wrong as it started
previews = {}     # id -> svg, newest last: the model as a small vector picture, for the pane in the Claude app
PREVIEW_MAX = 131072  # the longest Svg a mod's pane draws
PREVIEW_KEEP = 6  # one per open window and then some; each names its own in its state
relays = {}       # channel -> {"seq": n, "msgs": [(seq, msg)]}  (3D window <-> toolbox window)
CHANNEL = re.compile(r"^(main|panel):[A-Za-z0-9-]{4,64}$")
IN_CLAUDE = re.compile(r"\bClaude/")  # a page in Claude's browser panel: not a window of its own
WINDOW_TITLES = ("Just Add Z", "Toolbox · Just Add Z")  # the app windows' titles (index.html, toolbox)


def relay_post(ch, msg):
    with lock:
        r = relays.setdefault(ch, {"seq": 0, "msgs": []})
        r["seq"] += 1
        if msg.get("type") == "state":  # only the newest state matters
            r["msgs"] = [m for m in r["msgs"] if m[1].get("type") != "state"]
        r["msgs"].append((r["seq"], msg))
        del r["msgs"][:-60]
        lock.notify_all()


def safe_name(name, allowed):
    name = os.path.basename(urllib.parse.unquote(name or "")).strip()
    name = re.sub(r"[^A-Za-z0-9._ ()-]+", "_", name)[:120] or "file"
    stem, ext = os.path.splitext(name)
    if ext.lower() not in allowed:
        raise ValueError("file type not allowed: " + (ext or "none"))
    return stem, ext.lower()


def unique_path(folder, stem, ext):
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, stem + ext)
    n = 2
    while os.path.exists(path):
        path = os.path.join(folder, f"{stem} ({n}){ext}")
        n += 1
    return path


def same_in_inbox(src, ext):
    """An identical copy already in inbox/, so loading the same file twice does not pile up copies."""
    size = os.path.getsize(src)
    if not os.path.isdir(INBOX):
        return None
    for name in os.listdir(INBOX):
        p = os.path.join(INBOX, name)
        if name.lower().endswith(ext) and os.path.getsize(p) == size and filecmp.cmp(src, p, shallow=False):
            return p
    return None


def to_inbox(src):
    """A file on this computer, copied into inbox/ (or reused) so the window can fetch it: (path, url)."""
    src = os.path.abspath(os.path.expanduser(str(src)))
    if not os.path.isfile(src):
        raise FileNotFoundError("file not found: " + src)
    stem, ext = safe_name(os.path.basename(src), UPLOAD_EXT)
    dst = src if os.path.dirname(src) == INBOX else same_in_inbox(src, ext)
    if not dst:
        dst = unique_path(INBOX, stem, ext)
        shutil.copyfile(src, dst)
    return dst, "/inbox/" + urllib.parse.quote(os.path.basename(dst))


def file_entry(src):
    dst, url = to_inbox(src)
    return {"local": dst, "url": url, "name": os.path.basename(str(src))}


def public_settings():
    """The person's choices the page may see. The Tripo key is never among them."""
    d = engines.load_settings()
    return {"copy_to": d.get("copy_to") or ""}


def save_public_settings(data):
    d = engines.load_settings()
    if "copy_to" in data:
        folder = str(data.get("copy_to") or "").strip().strip('"')
        if folder:
            folder = os.path.abspath(os.path.expanduser(folder))
            if not os.path.isdir(folder):
                raise ValueError("That folder does not exist: " + folder)
            d["copy_to"] = folder
        else:
            d.pop("copy_to", None)
    engines.save_settings(d)
    return public_settings()


def find_browser():
    """Chrome or Edge, which can show the studio in a window of its own; None when neither is found."""
    if sys.platform == "darwin":
        for base in ("/Applications", os.path.expanduser("~/Applications")):
            for app in ("Google Chrome", "Microsoft Edge", "Chromium"):
                p = os.path.join(base, app + ".app", "Contents", "MacOS", app)
                if os.path.isfile(p):
                    return p
        return None
    if os.name != "nt":
        for name in ("google-chrome", "google-chrome-stable", "microsoft-edge", "chromium", "chromium-browser"):
            p = shutil.which(name)
            if p:
                return p
        return None
    local = os.environ.get("LOCALAPPDATA", "")
    for p in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ):
        if p and os.path.isfile(p):
            return p
    return None


def open_window(port, query="", geometry=None):
    query = str(query or "").lstrip("/")
    if "://" in query or any(c.isspace() for c in query):
        raise ValueError("bad window address")
    browser = find_browser()
    url = f"http://localhost:{port}/{query}"
    if not browser:
        import webbrowser
        webbrowser.open(url)
        return {"opened": url, "browser": "default"}
    args = [browser, f"--app={url}"]
    if geometry:
        g = {k: int(v) for k, v in geometry.items() if isinstance(v, (int, float))}
        w, h = g.get("ow") or g.get("w") or 360, g.get("oh") or g.get("h") or 880
        args.append(f"--window-size={max(240, w)},{max(240, h)}")
        if "x" in g and "y" in g:
            args.append(f"--window-position={g['x']},{g['y']}")
    else:
        args.append("--window-size=1440,900")
    # Away from Windows the browser must not write into the server's log, nor stop when the server does.
    apart = {} if os.name == "nt" else {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL,
                                         "stderr": subprocess.DEVNULL, "start_new_session": True}
    subprocess.Popen(args, close_fds=True, **apart)
    return {"opened": url, "browser": os.path.basename(browser)}


def reveal(path):
    """Shows a file in the system's own file manager: Explorer, the Finder, or the folder it is in."""
    if os.name == "nt":
        subprocess.Popen(["explorer", "/select," + path])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", path])
    else:
        subprocess.Popen(["xdg-open", os.path.dirname(path)])


_build = {"at": 0.0, "stamp": ""}


def build_stamp():
    """Changes when the page's own files change, so an open window can tell it is out of date."""
    now = time.time()
    if now - _build["at"] > 5:
        newest = 0.0
        paths = [os.path.join(ROOT, "index.html")]
        for folder in ("js", "css"):
            d = os.path.join(ROOT, folder)
            if os.path.isdir(d):
                paths += [os.path.join(d, n) for n in os.listdir(d)]
        for p in paths:
            try:
                newest = max(newest, os.path.getmtime(p))
            except OSError:
                pass
        _build["at"], _build["stamp"] = now, f"{VERSION}-{int(newest)}"
    return _build["stamp"]


def live_clients(now):
    return {cid: c for cid, c in clients.items() if now - c["seen"] < 40}


def windows_of(live):
    """How many connected 3D pages are in a window of their own (not in Claude's browser panel)."""
    return sum(1 for c in live.values() if not c.get("pane"))


def show_window():
    """Brings the 3D window (and a popped-out toolbox) in front of other windows. Windows only."""
    if os.name != "nt":
        return {"supported": False, "shown": 0}
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32")
    each_t = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [each_t, wintypes.LPARAM]
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.ShowWindowAsync.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND] + [ctypes.c_int] * 4 + [ctypes.c_uint]
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    found = {}

    def each(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            n = user32.GetWindowTextLengthW(hwnd)
            if 0 < n < 64:
                buf = ctypes.create_unicode_buffer(n + 1)
                user32.GetWindowTextW(hwnd, buf, n + 1)
                if buf.value in WINDOW_TITLES:
                    found.setdefault(buf.value, hwnd)  # windows come top first: keep the nearest
        return True

    user32.EnumWindows(each_t(each), 0)
    # Posted, not waited on, so a busy browser never holds up the server.
    flags = 0x0001 | 0x0002 | 0x0010 | 0x4000  # SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS

    def raise_up(hwnd):
        if user32.IsIconic(hwnd):
            user32.ShowWindowAsync(hwnd, 9)  # SW_RESTORE
        # Above every window for a moment, then an ordinary window again: it stays in front.
        user32.SetWindowPos(hwnd, wintypes.HWND(-1), 0, 0, 0, 0, flags)  # HWND_TOPMOST
        user32.SetWindowPos(hwnd, wintypes.HWND(-2), 0, 0, 0, 0, flags)  # HWND_NOTOPMOST

    main, toolbox = (found.get(t) for t in WINDOW_TITLES)
    if main:
        raise_up(main)
        user32.SetForegroundWindow(main)  # Windows may only flash it in the taskbar; it is in front anyway
    if toolbox:
        raise_up(toolbox)
    return {"supported": True, "shown": 1 if main else 0}


class Handler(BaseHTTPRequestHandler):
    server_version = "3DStudio/" + VERSION

    def log_message(self, fmt, *args):
        if any(k in (self.path or "") for k in ("/api/poll", "/api/state", "/api/relay")):
            return
        if sys.stderr:
            sys.stderr.write("%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args))
            sys.stderr.flush()

    # ---------- helpers ----------
    def host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0].strip("[]").lower()
        return host in ("localhost", "127.0.0.1", "::1")

    def send_json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("file too large")
        return self.rfile.read(n) if n else b""

    def read_json(self):
        raw = self.read_body()
        return json.loads(raw.decode("utf-8")) if raw else {}

    def query(self):
        return dict(urllib.parse.parse_qsl(urllib.parse.urlparse(self.path).query))

    def in_claude(self):
        return bool(IN_CLAUDE.search(self.headers.get("User-Agent") or ""))

    # ---------- routing ----------
    def do_GET(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "bad host"})
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            now = time.time()
            with lock:
                live = live_clients(now)
                own = windows_of(live)
            h = {"ok": True, "version": VERSION, "windows": own, "panes": len(live) - own, "root": ROOT, "data": DATA}
            if not own and page_error["text"] and now - page_error["at"] < 600:
                h["page_error"] = page_error["text"]  # why no window is connected: the page could not start
            return self.send_json(200, h)
        if path == "/api/wait-window":
            # Answers as soon as a 3D window is connected, or when the time is up (25 s at most).
            try:
                limit = max(0.0, min(25.0, float(self.query().get("timeout", "15"))))
            except ValueError:
                limit = 15.0
            deadline = time.time() + limit
            with lock:
                while True:
                    now = time.time()
                    own = windows_of(live_clients(now))
                    if own or now >= deadline:
                        break
                    lock.wait(timeout=min(deadline - now, 0.5))
            return self.send_json(200, {"ok": True, "version": VERSION, "windows": own, "root": ROOT})
        if path == "/api/state":
            with lock:
                st = dict(latest_state)
            st["age"] = round(time.time() - st["at"], 1) if st["at"] else None
            return self.send_json(200, st)
        if path == "/api/preview":
            pid = self.query().get("id", "")
            with lock:
                if not pid and previews:
                    pid = next(reversed(previews))
                svg = previews.get(pid)
            if not svg:
                return self.send_json(404, {"error": "no such picture"})
            return self.send_json(200, {"id": pid, "svg": svg})
        if path == "/api/poll":
            return self.poll()
        if path == "/api/relay":
            return self.relay_get()
        if path == "/api/engine/status":
            return self.send_json(200, engines.status())
        if path == "/api/engine/job":
            j = engines.view(self.query().get("id", ""))
            return self.send_json(200 if j else 404, j or {"error": "no such job"})
        if path == "/api/engine/balance":
            try:
                return self.send_json(200, engines.balance())
            except engines.EngineError as e:
                return self.send_json(400, {"error": str(e)})
        if path == "/api/settings":
            return self.send_json(200, public_settings())
        if path == "/api/files":
            folder = EXPORTS if self.query().get("dir", "exports") == "exports" else INBOX
            items = []
            if os.path.isdir(folder):
                for name in os.listdir(folder):
                    p = os.path.join(folder, name)
                    if os.path.isfile(p):
                        items.append({"name": name, "path": p, "size": os.path.getsize(p), "time": os.path.getmtime(p)})
            items.sort(key=lambda x: -x["time"])
            return self.send_json(200, {"folder": folder, "files": items[:50]})
        return self.static(path)

    def do_HEAD(self):
        if not self.host_ok():
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()

    def do_POST(self):
        if not self.host_ok():
            return self.send_json(403, {"error": "bad host"})
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/bye":  # a window closing (sendBeacon cannot add headers; this only forgets it)
            cid = self.query().get("client")
            with lock:
                clients.pop(cid, None)
                # A command this window was working on will never be answered: say so now, so
                # the caller does not wait out the whole time limit (15 minutes for a motion).
                lost = [j for j, c in taken.items() if c == cid]
                for j in lost:
                    taken.pop(j, None)
                    if j in open_jobs and j not in results:
                        results[j] = {"id": j, "ok": False, "error": LOST}
                if lost:
                    lock.notify_all()
            return self.send_json(200, {"ok": True})
        if path == "/api/relay-bye":  # same, for the toolbox link: can only say "closed"
            q = self.query()
            if CHANNEL.match(q.get("ch", "")) and q.get("type") in ("bye", "main-bye"):
                relay_post(q["ch"], {"type": q["type"]})
            return self.send_json(200, {"ok": True})
        if self.headers.get("X-Studio") != "1":
            return self.send_json(403, {"error": "missing X-Studio header"})
        try:
            if path == "/api/page-error":
                said = self.read_json()
                text = "".join(c for c in str((said if isinstance(said, dict) else {}).get("message") or "")[:400] if c.isprintable())
                if text:
                    page_error["text"], page_error["at"] = text, time.time()
                    if sys.stderr:
                        sys.stderr.write("%s page error: %s" % (time.strftime("%H:%M:%S"), text) + chr(10))
                        sys.stderr.flush()
                return self.send_json(200, {"ok": True})
            if path == "/api/command":
                return self.run_command()
            if path == "/api/command-result":
                data = self.read_json()
                hold = max(0.0, min(25.0, float(data.get("hold") or 20)))
                return self.await_result(str(data.get("id") or ""), hold)
            if path == "/api/relay":
                ch = self.query().get("ch", "")
                if not CHANNEL.match(ch):
                    return self.send_json(400, {"error": "bad channel"})
                msg = self.read_json()
                if not isinstance(msg, dict):
                    return self.send_json(400, {"error": "message must be an object"})
                relay_post(ch, msg)
                return self.send_json(200, {"ok": True})
            if path == "/api/result":
                data = self.read_json()
                with lock:
                    taken.pop(data.get("id"), None)
                    if data.get("id") in open_jobs:  # nobody waits for a command given up on
                        results[data.get("id")] = data
                    lock.notify_all()
                return self.send_json(200, {"ok": True})
            if path == "/api/state":
                data = self.read_json()
                with lock:
                    # While a window of its own is open, the Claude pane shows that one (commands go to it first too),
                    # not a copy of the studio in Claude's browser panel.
                    if not (self.in_claude() and windows_of(live_clients(time.time()))):
                        latest_state.update({"state": data, "at": time.time(), "client": self.query().get("client")})
                return self.send_json(200, {"ok": True})
            if path == "/api/preview":
                # A small vector picture of the model, drawn by the 3D window, for the Claude pane.
                svg = self.read_body().decode("utf-8", "replace")
                pid = self.query().get("id", "")
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", pid) or not svg.startswith("<svg") or len(svg) > PREVIEW_MAX:
                    return self.send_json(400, {"error": "a preview is an <svg> of at most 131072 characters, with an id"})
                with lock:
                    previews.pop(pid, None)
                    previews[pid] = svg
                    while len(previews) > PREVIEW_KEEP:
                        previews.pop(next(iter(previews)))
                return self.send_json(200, {"ok": True})
            if path == "/api/focus":
                cid = self.query().get("client")
                with lock:
                    c = clients.setdefault(cid, {"seen": time.time(), "focus": 0, "waiting": False})
                    c["focus"] = time.time()
                    c["pane"] = self.in_claude()
                return self.send_json(200, {"ok": True})
            if path == "/api/save":
                q = self.query()
                stem, ext = safe_name(q.get("name"), SAVE_EXT)
                sub = q.get("dir", "")
                if sub and not SUBDIR.match(sub):
                    raise ValueError("bad folder name")
                data = self.read_body()
                folder = os.path.join(EXPORTS, sub) if sub else EXPORTS
                if sub == "work" and q.get("replace") == "1":
                    # A working picture (a motion check sheet): the new one takes the place of the last.
                    os.makedirs(folder, exist_ok=True)
                    p = os.path.join(folder, stem + ext)
                else:
                    p = unique_path(folder, stem, ext)
                with open(p, "wb") as f:
                    f.write(data)
                return self.send_json(200, {"ok": True, "path": p, "name": os.path.basename(p), "size": len(data)})
            if path == "/api/upload":
                stem, ext = safe_name(self.query().get("name"), UPLOAD_EXT)
                data = self.read_body()
                p = unique_path(INBOX, stem, ext)
                with open(p, "wb") as f:
                    f.write(data)
                return self.send_json(200, {"ok": True, "path": p, "url": "/inbox/" + urllib.parse.quote(os.path.basename(p))})
            if path == "/api/import":
                src = self.read_json().get("path", "")
                if not os.path.isfile(src):
                    return self.send_json(404, {"error": "file not found: " + src})
                stem, ext = safe_name(os.path.basename(src), UPLOAD_EXT)
                p = unique_path(INBOX, stem, ext)
                shutil.copyfile(src, p)
                return self.send_json(200, {"ok": True, "path": p, "url": "/inbox/" + urllib.parse.quote(os.path.basename(p))})
            if path == "/api/cache":  # small throwaway pictures for the toolbox (sheet previews)
                stem, ext = safe_name(self.query().get("name"), {".png", ".jpg", ".jpeg", ".webp"})
                data = self.read_body()
                os.makedirs(CACHE, exist_ok=True)
                olds = sorted((os.path.join(CACHE, n) for n in os.listdir(CACHE)), key=os.path.getmtime)
                for o in olds[:-6]:
                    try:
                        os.remove(o)
                    except OSError:
                        pass
                name = f"{stem}-{uuid.uuid4().hex[:8]}{ext}"
                with open(os.path.join(CACHE, name), "wb") as f:
                    f.write(data)
                return self.send_json(200, {"ok": True, "url": "/cache/" + name})
            if path == "/api/copy-out":  # a saved file, copied into a folder of the person's (never over a file)
                data = self.read_json()
                src = os.path.abspath(str(data.get("path", "")))
                dst_dir = os.path.abspath(os.path.expanduser(str(data.get("dir", ""))))
                if not (src.startswith(EXPORTS + os.sep) or src.startswith(INBOX + os.sep)) or not os.path.isfile(src):
                    raise ValueError("can only copy files from the studio's exports or inbox")
                if not os.path.isdir(dst_dir):
                    raise ValueError("folder not found: " + dst_dir)
                stem, ext = os.path.splitext(os.path.basename(src))
                dst = unique_path(dst_dir, stem, ext)
                shutil.copyfile(src, dst)
                return self.send_json(200, {"ok": True, "path": dst})
            if path == "/api/engine/key":
                return self.send_json(200, {"ok": True, **engines.set_key(self.read_json().get("key", ""))})
            if path == "/api/engine/job":
                data = self.read_json()
                return self.send_json(200, {"ok": True, "id": engines.start(data.get("kind"), data.get("args") or {}, INBOX)})
            if path == "/api/engine/cancel":
                return self.send_json(200, {"ok": engines.cancel(self.read_json().get("id", ""))})
            if path == "/api/reveal":
                p = os.path.abspath(self.read_json().get("path", ""))
                if not any(p == d or p.startswith(d + os.sep) for d in (EXPORTS, INBOX)) or not os.path.exists(p):
                    return self.send_json(400, {"error": "can only show files in exports or inbox"})
                reveal(p)
                return self.send_json(200, {"ok": True})
            if path == "/api/settings":
                return self.send_json(200, {"ok": True, **save_public_settings(self.read_json())})
            if path == "/api/engine/setup":
                return self.send_json(200, {"ok": True, **engines.local.start_setup(self.read_json().get("parts") or [])})
            if path == "/api/engine/trellis-dir":  # a trellis.cpp the person already has (AMD cards only)
                if not engines.local.vulkan.active():
                    return self.send_json(400, {"error": "A trellis.cpp folder is only used on an AMD graphics card."})
                return self.send_json(200, {"ok": True, **engines.local.vulkan.set_trellis_dir(self.read_json().get("dir"))})
            if path == "/api/shutdown":
                engines.local.stop_comfy()
                engines.local.vulkan.stop_server()
                threading.Timer(0.3, self.server.shutdown).start()
                return self.send_json(200, {"ok": True, "stopping": True})
            if path == "/api/open-window":
                data = self.read_json()
                geo = data.get("geometry") if isinstance(data.get("geometry"), dict) else None
                return self.send_json(200, {"ok": True, **open_window(self.server.server_port, data.get("query", ""), geo)})
            if path == "/api/show-window":
                return self.send_json(200, {"ok": True, **show_window()})
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        except Exception as e:  # keep the server alive whatever happens
            return self.send_json(500, {"error": str(e)})
        return self.send_json(404, {"error": "unknown endpoint"})

    # ---------- bridge ----------
    def poll(self):
        q = self.query()
        cid = q.get("client") or "anon"
        deadline = time.time() + 25
        job = None
        with lock:
            if cid not in clients:
                lock.notify_all()  # a window just connected: whoever waits for one can go on
            c = clients.setdefault(cid, {"seen": time.time(), "focus": 0, "waiting": False})
            c["waiting"] = True
            c["pane"] = self.in_claude()
            try:
                while job is None:
                    now = time.time()
                    c["seen"] = now
                    for i, j in enumerate(pending):
                        stale_target = j["target"] and now - j["created"] > 3
                        if j["target"] in (None, cid) or stale_target:
                            job = pending.pop(i)
                            if job["id"] in open_jobs:
                                taken[job["id"]] = cid
                            break
                    if job is None:
                        left = deadline - now
                        if left <= 0:
                            break
                        lock.wait(timeout=min(left, 1.0))
            finally:
                c["waiting"] = False
                c["seen"] = time.time()
        if job is None:
            self.send_response(204)
            self.send_header("X-Studio-Build", build_stamp())
            self.end_headers()
            return
        return self.send_json(200, {"id": job["id"], "cmd": job["cmd"], "args": job["args"]})

    def relay_get(self):
        q = self.query()
        ch = q.get("ch", "")
        if not CHANNEL.match(ch):
            return self.send_json(400, {"error": "bad channel"})
        try:
            since = int(q.get("since", "-1"))
        except ValueError:
            since = -1
        deadline = time.time() + 25
        with lock:
            r = relays.setdefault(ch, {"seq": 0, "msgs": []})
            msgs = []
            if 0 <= since <= r["seq"]:
                while True:
                    msgs = [m for sq, m in r["msgs"] if sq > since]
                    left = deadline - time.time()
                    if msgs or left <= 0:
                        break
                    lock.wait(timeout=min(left, 1.0))
            seq = r["seq"]
        return self.send_json(200, {"seq": seq, "msgs": msgs})

    def run_command(self):
        data = self.read_json()
        cmd = data.get("cmd")
        if not cmd:
            return self.send_json(400, {"error": "cmd is required"})
        timeout = float(data.get("timeout") or 90)
        args = data.get("args") or {}
        try:
            args = self.local_files(cmd, args)
        except FileNotFoundError as e:
            return self.send_json(404, {"ok": False, "error": str(e)})
        except ValueError as e:
            return self.send_json(400, {"ok": False, "error": str(e)})
        # How long this call waits before answering "still running" (202 with the job's id), for callers whose
        # web calls cannot last long (a Claude mod's: 30 s at most); they check back with /api/command-result.
        hold = min(timeout, float(data.get("hold") or timeout))
        job_id = uuid.uuid4().hex
        now = time.time()
        with lock:
            live = live_clients(now)
            if not live:
                return self.send_json(503, {"ok": False, "error": "No Just Add Z window is open. Open it first (python server.py --open, or /3d)."})
            # A window of its own first (not Claude's browser panel), then the one used last.
            target = max(live.items(), key=lambda kv: (not kv[1].get("pane"), kv[1]["focus"], kv[1]["seen"]))[0]
            pending.append({"id": job_id, "cmd": cmd, "args": args, "target": target, "created": now})
            open_jobs[job_id] = (now + timeout, timeout)
            lock.notify_all()
        return self.await_result(job_id, hold)

    def await_result(self, job_id, hold):
        """The answer to a command, waiting at most `hold` seconds for it before saying it still runs."""
        stop = time.time() + max(0.0, hold)
        with lock:
            while job_id not in results:
                if job_id not in open_jobs:
                    return self.send_json(404, {"ok": False, "error": "No such command: it finished or was given up."})
                end, timeout = open_jobs[job_id]
                now = time.time()
                if now >= end:
                    open_jobs.pop(job_id, None)
                    taken.pop(job_id, None)
                    pending[:] = [j for j in pending if j["id"] != job_id]
                    return self.send_json(504, {"ok": False, "error": f"The 3D window did not answer within {int(timeout)} s."})
                if now >= stop:
                    return self.send_json(202, {"ok": None, "pending": job_id})
                lock.wait(timeout=min(end - now, stop - now, 1.0))
            res = results.pop(job_id)
            open_jobs.pop(job_id, None)
        res.pop("id", None)
        return self.send_json(200, res)

    @staticmethod
    def local_files(cmd, args):
        """Files on this computer named in a command, copied into inbox/ so the window can fetch them."""
        if cmd in ("load", "set_image", "fx_import") and args.get("path") and not args.get("url"):
            e = file_entry(args["path"])
            return {**args, "url": e["url"], "name": args.get("name") or e["name"], "local": e["local"]}
        if cmd == "fx_frames":
            paths = args.get("paths") or ([args["path"]] if args.get("path") else [])
            return {**args, "items": [file_entry(p) for p in paths[:400]]}
        if cmd == "pipeline":
            jobs = args.get("jobs")
            if not jobs and args.get("images"):
                jobs = [{"images": [p]} for p in args["images"]]
            out = []
            for j in jobs or []:
                if not isinstance(j, dict):
                    continue
                j = dict(j)
                if isinstance(j.get("views"), dict):
                    j["views"] = {k: file_entry(v) for k, v in j["views"].items() if k in ("front", "back", "left", "right") and v}
                else:
                    imgs = j.get("images") or ([j["image"]] if j.get("image") else [])
                    j["images"] = [file_entry(p) for p in imgs[:1]]
                out.append(j)
            return {**args, "jobs": out}
        return args

    # ---------- static files ----------
    def static(self, path):
        rel = urllib.parse.unquote(path).lstrip("/") or "index.html"
        if rel.rstrip("/") == "toolbox":  # the toolbox window: same page, its own address (Chrome remembers its size and screen)
            rel = "index.html"
        base = DATA if rel.split("/", 1)[0] in DATA_URLS else ROOT
        full = os.path.abspath(os.path.join(base, rel))
        if not full.startswith(base + os.sep) and full != base:
            return self.send_json(403, {"error": "forbidden"})
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full) or os.path.basename(full).lower() in PRIVATE:
            return self.send_json(404, {"error": "not found"})
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        size = os.path.getsize(full)
        start, length = 0, size
        rng = self.headers.get("Range") or ""
        if rng.startswith("bytes="):
            try:
                a, b = rng[6:].split(",")[0].strip().split("-")
                start = int(a) if a else max(0, size - int(b))
                end = min(int(b), size - 1) if (a and b) else size - 1
                if start > end:
                    raise ValueError
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            length = end - start + 1
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        # The person's files (inbox, exports) are read fresh every time: one deleted and made again under
        # the same name must not come back as the old one from the browser's cache.
        no_cache = base == DATA or (full.endswith((".html", ".js", ".css")) and os.sep + "vendor" + os.sep not in full)
        self.send_header("Cache-Control", "no-store" if no_cache else "max-age=3600")
        self.end_headers()
        try:
            with open(full, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(left, 1 << 20))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # the browser stopped reading (normal for video)


def open_if_none(port, wait=1.6):
    """Opens the 3D window, unless one left open from before the server stopped comes back by
    itself (its page asks again every second while the server is away). Without the wait, a
    restart ended with two windows: the old one, and a new one beside it."""
    deadline = time.time() + wait
    while time.time() < deadline:
        with lock:
            if windows_of(live_clients(time.time())):
                return False
        time.sleep(0.1)
    open_window(port)
    return True


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.5) as r:
            return json.loads(r.read()).get("ok") is True
    except Exception:
        return False


def detach(args):
    """Start the server as its own background process (outlives the caller) and wait until it answers."""
    if already_running(args.port):
        if args.open:
            open_window(args.port)
        print(f"Just Add Z is already running on http://localhost:{args.port}/")
        return
    exe = sys.executable
    quiet = os.path.join(os.path.dirname(exe), "pythonw.exe")
    cmd = [quiet if os.path.isfile(quiet) else exe, os.path.abspath(__file__), "--port", str(args.port)]
    if args.open:
        cmd.append("--open")
    if DATA != ROOT:
        cmd += ["--data", DATA]
    os.makedirs(DATA, exist_ok=True)
    log = open(os.path.join(DATA, "server.log"), "ab")
    flags = (0x00000008 | 0x00000200) if os.name == "nt" else 0  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=flags,
                     close_fds=True, start_new_session=os.name != "nt")
    for _ in range(80):
        time.sleep(0.1)
        if already_running(args.port):
            print(f"Just Add Z started on http://localhost:{args.port}/")
            return
    print("Just Add Z is starting (not answering yet); see server.log")


def main():
    ap = argparse.ArgumentParser(description="Just Add Z local server")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="open the Just Add Z window")
    ap.add_argument("--detach", action="store_true", help="start in the background and return at once")
    ap.add_argument("--data", help="the folder for settings, exports, inbox, cache and the log (default: next to this file)")
    args = ap.parse_args()
    if args.detach:
        return detach(args)
    if already_running(args.port):
        if args.open:
            open_window(args.port)
        print(f"Just Add Z is already running on http://localhost:{args.port}/")
        return
    os.makedirs(EXPORTS, exist_ok=True)
    os.makedirs(INBOX, exist_ok=True)
    httpd = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    httpd.daemon_threads = True
    print(f"Just Add Z {VERSION} on http://localhost:{args.port}/", flush=True)
    if args.open:
        threading.Thread(target=open_if_none, args=(args.port,), daemon=True).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        engines.local.stop_comfy()


if __name__ == "__main__":
    main()
