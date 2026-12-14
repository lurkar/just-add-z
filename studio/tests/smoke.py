#!/usr/bin/env python3
"""Smoke test: starts the studio the way the Claude mod does, opens its page in Chrome or Edge and drives
it with the commands Claude sends: the starter robot, an animation, the motion check, a screenshot, an
export. Run it by hand, or let the GitHub workflow run it on a Mac.

    python3 studio/tests/smoke.py --out <folder> [--port 8791] [--window auto|real|headless|safari] [--reveal] [--brief]

--window real opens the studio's own window, as /3d does; headless shows nothing on screen; auto tries
the real window first; safari (a Mac only) opens the page in Safari, as on a Mac without Chrome or Edge.
Python standard library only. Exit code 0 when every check passed.
"""
import argparse
import json
import os
import platform
import shutil
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib

STUDIO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
checks = []  # (name, passed, detail)


def check(name, passed, detail=""):
    checks.append((name, bool(passed), str(detail)))
    print(("PASS  " if passed else "FAIL  ") + name + (": " + str(detail) if detail else ""), flush=True)
    return bool(passed)


def call(port, method, path, body=None, timeout=60):
    """One call to the studio's server: (HTTP status, the JSON it answered)."""
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method,
                                 headers={"X-Studio": "1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def try_command(name, port, cmd, args=None, timeout=180):
    """A command whose failure is a failed check and not the end of the run: its result, or None."""
    try:
        return command(port, cmd, args, timeout)
    except RuntimeError as e:
        check(name, False, str(e)[:300])
        return None


def command(port, cmd, args=None, timeout=180):
    """A command for the 3D window, as the mod's studio tool sends it; its result, or an error."""
    status, j = call(port, "POST", "/api/command", {"cmd": cmd, "args": args or {}, "timeout": timeout}, timeout + 20)
    if status == 200 and j.get("ok") is True:
        return j.get("result")
    raise RuntimeError(f"{cmd}: HTTP {status}: {j.get('error') or j}")


def png_look(path):
    """What a PNG shows, read without any picture library: (width, height, share of bright pixels, distinct
    colours in a sample, a small map in letters). The studio's stage is dark, so bright pixels are the model.
    In the map: O orange, # other bright, + in between, . dark."""
    with open(path, "rb") as f:
        raw = f.read()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos, idat, w = 8, b"", 0
    h = depth = ctype = interlace = 0
    while pos < len(raw):
        n, kind = struct.unpack(">I4s", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + n]
        if kind == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            idat += body
        pos += 12 + n
    if depth != 8 or ctype not in (2, 6) or interlace:
        raise ValueError(f"PNG kind not read here: depth {depth}, colour type {ctype}")
    bpp = 4 if ctype == 6 else 3
    data, stride = zlib.decompress(idat), w * bpp
    prev, rows = bytearray(stride), []
    for y in range(h):
        i = y * (stride + 1)
        ft, line = data[i], bytearray(data[i + 1:i + 1 + stride])
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if ft == 1:
                line[x] = (line[x] + a) & 255
            elif ft == 2:
                line[x] = (line[x] + b) & 255
            elif ft == 3:
                line[x] = (line[x] + ((a + b) >> 1)) & 255
            elif ft == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    step = max(1, min(w, h) // 160)
    seen, bright, colours = 0, 0, set()
    for y in range(0, h, step):
        for x in range(0, w, step):
            px = bytes(rows[y][x * bpp:x * bpp + 3])
            seen += 1
            bright += max(px) > 120
            colours.add(px)

    def letter(px):
        r, g, b = px[0], px[1], px[2]
        if r > 170 and 50 < g < 150 and b < 100:
            return "O"
        return "#" if max(r, g, b) > 150 else "+" if max(r, g, b) > 70 else "."

    cols, lines = 48, 20
    art = "\n".join("".join(letter(rows[min(h - 1, int((j + 0.5) * h / lines))][min(w - 1, int((i + 0.5) * w / cols)) * bpp:][:3])
                            for i in range(cols)) for j in range(lines))
    return w, h, bright / max(1, seen), len(colours), art


def annotate(level, title, text):
    """A note on the GitHub run's page (and in its public check results), when run by a workflow."""
    if os.environ.get("GITHUB_ACTIONS"):
        text = str(text)[:1800].replace("%", "%25").replace("\r", "").replace("\n", "%0A")
        print(f"::{level} title={title}::{text}", flush=True)


def main():
    ap = argparse.ArgumentParser(description="Just Add Z smoke test")
    ap.add_argument("--out", required=True, help="folder for the result, the screenshot and the studio's data")
    ap.add_argument("--port", type=int, default=8791)
    ap.add_argument("--window", choices=("auto", "real", "headless", "safari"), default="auto")
    ap.add_argument("--reveal", action="store_true", help="also show the export in the file manager (opens a window)")
    ap.add_argument("--brief", action="store_true", help="on a workflow run's page: one line when every check passed")
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    data = os.path.join(out, "data")
    os.makedirs(data, exist_ok=True)
    port, server_py = args.port, os.path.join(STUDIO, "server.py")
    info = {"python": sys.version.split()[0], "executable": sys.executable, "system": platform.platform(), "machine": platform.machine()}
    print("Smoke test on", info, flush=True)
    meshy = subprocess.run([sys.executable, os.path.join(STUDIO, "tests", "test_meshy.py")], capture_output=True, text=True, timeout=30)
    check("Meshy API with mocked HTTP", meshy.returncode == 0, (meshy.stdout + meshy.stderr).strip())
    headless, mode = None, None
    try:
        # 1. The server, started as the mod starts it: detached, answering before the call returns.
        start = [sys.executable, server_py, "--detach", "--port", str(port), "--data", data]
        if args.window in ("auto", "real"):
            start.append("--open")
        r = subprocess.run(start, capture_output=True, text=True, timeout=90)
        check("server starts", r.returncode == 0 and "started" in r.stdout, (r.stdout + r.stderr).strip()[:300])
        status, h = call(port, "GET", "/api/health")
        check("server answers", status == 200 and h.get("ok") is True, f"version {h.get('version')}, root {h.get('root')}")
        check("server runs from this folder", os.path.normcase(os.path.abspath(h.get("root") or "")) == os.path.normcase(STUDIO), h.get("root"))

        # 2. Chrome or Edge, found the studio's own way.
        os.environ["STUDIO_DATA"] = data
        sys.path.insert(0, STUDIO)
        import server  # noqa: E402  (the studio's own code: find_browser)
        browser = server.find_browser()
        info["browser"] = browser
        check("Chrome or Edge is found", bool(browser), browser or "none: the studio would open in the default browser")

        # 3. A 3D window: the studio's own (as /3d opens it), or a headless one that shows nothing on screen.
        windows = 0
        if args.window == "safari":
            # A Mac without Chrome or Edge: the studio opens as a tab of the default browser, which is Safari.
            # A Safari that was never opened before may show its own first page and drop the address: ask again.
            for attempt in (1, 2, 3):
                subprocess.Popen(["open", "-a", "Safari", f"http://localhost:{port}/"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                windows = call(port, "GET", "/api/wait-window?timeout=25", timeout=40)[1].get("windows", 0)
                if windows:
                    break
            info["safari_tries"] = attempt
            mode = "safari" if windows else None
            if not windows:  # what was running, and what the page asked the server for
                seen = subprocess.run(["pgrep", "-lf", "Safari"], capture_output=True, text=True).stdout
                info["browser_processes"] = [line[:120] for line in seen.splitlines()[:5]]
                try:
                    with open(os.path.join(data, "server.log"), encoding="utf-8", errors="replace") as f:
                        info["server_log"] = [line.strip()[:110] for line in f.readlines()[-10:]]
                except OSError as e:
                    info["server_log"] = [str(e)]
            why = call(port, "GET", "/api/health")[1].get("page_error") if not windows else None
            info["page_error"] = why
            check("the studio opens in Safari and connects", windows > 0,
                  f"{windows} window(s), asked {attempt} time(s)" + (f"; the page said: {why}" if why else ""))
        elif args.window != "headless":
            for _ in range(2):
                windows = call(port, "GET", "/api/wait-window?timeout=25", timeout=40)[1].get("windows", 0)
                if windows:
                    break
            mode = "real" if windows else None
            if args.window == "real" or windows:
                check("the studio's own window opens and connects", windows > 0, f"{windows} window(s)")
            else:
                print("NOTE  the studio's own window did not connect in 50 s; going on with a headless one", flush=True)
                info["real_window"] = "did not connect in 50 s"
                if os.name != "nt":
                    seen = subprocess.run(["pgrep", "-lf", "Chrome|Edge|Chromium"], capture_output=True, text=True).stdout
                    info["browser_processes"] = [line[:160] for line in seen.splitlines()[:6]]
        if not windows and args.window in ("auto", "headless") and browser:
            profile = os.path.join(out, "browser-profile")
            headless = subprocess.Popen(
                [browser, "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
                 "--user-data-dir=" + profile, "--window-size=1440,900", "--enable-unsafe-swiftshader",
                 "--ignore-gpu-blocklist", f"http://localhost:{port}/"],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(3):
                windows = call(port, "GET", "/api/wait-window?timeout=25", timeout=40)[1].get("windows", 0)
                if windows:
                    break
            mode = "headless" if windows else None
            check("a headless window connects", windows > 0, f"{windows} window(s)")
        info["window"] = mode
        if not windows:
            raise RuntimeError("no 3D window connected, so the commands cannot run")

        # 4. The commands Claude sends.
        st = command(port, "get_state")
        model = st.get("model") or {}
        clips = [c.get("name") if isinstance(c, dict) else str(c) for c in st.get("clips") or []]
        info["model"] = {k: model.get(k) for k in ("name", "tris", "verts", "meshes", "bones")}
        info["clips"] = clips
        check("the starter robot is loaded", bool(model.get("name")) and (model.get("tris") or 0) > 0,
              f"{model.get('name')}: {model.get('tris')} triangles, {model.get('bones')} bones, clips {clips}")
        if clips:
            played = command(port, "play", {"clip": clips[0]})
            time.sleep(1.5)
            t = command(port, "get_state").get("time") or {}
            check("an animation plays", bool(played.get("playing")), f"{played.get('playing')}; time {json.dumps(t)[:120]}")
            mc = command(port, "motion_check", {"clips": clips[:2]}, timeout=300)
            pictures = [c.get("picture") for c in mc.get("clips") or [] if c.get("picture")]
            info["motion_check"] = {"summary": mc.get("summary"), "verdicts": {c.get("clip"): c.get("verdict") for c in mc.get("clips") or []}}
            check("the motion check runs", bool(mc.get("summary")), f"{mc.get('summary')} {info['motion_check']['verdicts']}")
            check("the motion check draws its picture", bool(pictures) and all(os.path.isfile(p) for p in pictures),
                  f"{len(pictures)} picture(s)" + (f"; the studio said: {mc.get('no_pictures')}" if mc.get("no_pictures") else ""))
            for i, p in enumerate(pictures[:2]):
                if os.path.isfile(p):
                    shutil.copyfile(p, os.path.join(out, f"motion-check-{i + 1}.png"))
        else:
            check("the starter robot has animations", False, "no clips")
        shot = try_command("a screenshot is saved", port, "screenshot")
        ok = bool(shot) and bool(shot.get("path")) and os.path.isfile(shot["path"]) and os.path.getsize(shot["path"]) > 0
        if shot:
            check("a screenshot is saved", ok, f"{shot.get('name')}, {shot.get('size')} bytes")
        if ok:
            shutil.copyfile(shot["path"], os.path.join(out, "screenshot.png"))
            w, hgt, share, colours, art = png_look(shot["path"])
            info["screenshot"] = {"width": w, "height": hgt, "bright_share": round(share, 4), "colours": colours, "map": art.split("\n")}
            print(art, flush=True)
            check("the 3D view drew the robot", 0.02 < share < 0.6 and colours > 200 and "O" in art,
                  f"{w}x{hgt}, {share:.1%} of the picture is bright (the robot on its dark stage), {colours} colours")
        exp = try_command("a GLB export is saved", port, "export", {"format": "glb"}, timeout=300)
        if exp:
            ok = bool(exp.get("path")) and os.path.isfile(exp["path"])
            head = open(exp["path"], "rb").read(4) if ok else b""
            check("a GLB export is saved", ok and head == b"glTF" and exp.get("size", 0) > 10000, f"{exp.get('name')}, {exp.get('size')} bytes")

        # The mesh view: the model's numbers, and one picture of its wireframe and UV layout.
        ins = try_command("the mesh picture is drawn", port, "inspect", {}, timeout=180)
        if ins:
            pic = ins.get("picture") or ""
            look = png_look(pic) if os.path.isfile(pic) else None
            check("the mesh picture is drawn", bool(look) and look[3] > 50,
                  (f"{os.path.basename(pic)}, {look[0]}x{look[1]}, {look[3]} colours" if look else f"no picture: {pic}")
                  + "; numbers: " + json.dumps(ins.get("numbers") or {})[:170])

        # An effect sheet from a preset: the page draws it, reads its pixels back and saves the picture.
        fx = try_command("an effect is made from a preset", port, "fx_make", {"preset": "fire-puff", "new": True}, timeout=120)
        if fx:
            check("an effect is made from a preset", bool(fx.get("frames")), f"{fx.get('name')}: {fx.get('grid')}, {fx.get('frames')} frames")
        sheet = try_command("the effect sheet is saved as a picture", port, "fx_save", {"name": "smoke-test-puff"}, timeout=120)
        if sheet:
            ok = bool(sheet.get("png")) and os.path.isfile(sheet["png"]) and sheet.get("size", 0) > 2000
            look = png_look(sheet["png"]) if ok else None
            check("the effect sheet is saved as a picture", ok and bool(look) and look[3] > 20,
                  f"{sheet.get('name')}, {sheet.get('size')} bytes, {sheet.get('grid')}" + (f", {look[3]} colours" if look else ""))

        # 5. The free engines: on a Mac or Linux they must be refused, with the reason, and nothing downloaded.
        status, es = call(port, "GET", "/api/engine/status")
        local = es.get("local") or {}
        info["engines"] = {k: local.get(k) for k in ("system", "can_install", "gpu", "other_card", "gpu_note")}
        if os.name == "nt":
            check("the engines can be installed on Windows", local.get("can_install") is True, local.get("system"))
        else:
            check("the engines are not offered here", local.get("can_install") is False and local.get("gpu") is None and bool(local.get("gpu_note")), local.get("gpu_note"))
            status, j = call(port, "POST", "/api/engine/setup", {"parts": ["rig"]})
            check("an engine download is refused", status == 400 and "Nothing was downloaded" in str(j.get("error")), f"HTTP {status}: {j.get('error')}")
            summary = command(port, "engine_status")
            check("Claude is told the engines cannot run here", "cannot run on this computer" in str(summary.get("note")), str(summary.get("graphics_card"))[:200])
        key = "fake-meshy-smoke-test"
        status, j = call(port, "POST", "/api/engine/key", {"engine": "meshy", "key": key})
        check("Meshy key is stored locally and not returned", status == 200 and j.get("meshy", {}).get("key") is True and key not in json.dumps(j))
        command(port, "set_engine", {"model": "meshy", "rig": "meshy"})
        summary = command(port, "engine_status")
        check("Meshy stays selected after refreshing engine status", summary.get("model") == "meshy" and summary.get("rig") == "meshy")
        try:
            picture = os.path.join(os.path.dirname(STUDIO), ".claude-plugin", "icon.png")
            command(port, "pipeline", {"jobs": [{"name": "Test", "images": [picture]}]})
        except RuntimeError as e:
            check("Meshy pipeline asks before spending credits", "47 Meshy credits" in str(e), str(e))
        else:
            check("Meshy pipeline asks before spending credits", False, "started without approval")
        call(port, "POST", "/api/engine/key", {"engine": "meshy", "key": ""})
        if args.reveal and exp and exp.get("path"):
            status, j = call(port, "POST", "/api/reveal", {"path": exp["path"]})
            check("the file manager shows the export", status == 200 and j.get("ok") is True, f"HTTP {status} {j.get('error') or ''}")
    except Exception as e:  # a failed step ends the run, and is itself a failed check
        check("the run finished", False, f"{type(e).__name__}: {e}")
    finally:
        try:
            call(port, "POST", "/api/shutdown", {}, timeout=10)
        except Exception:
            pass
        if args.window == "safari":
            subprocess.run(["pkill", "-x", "Safari"], capture_output=True)
        if headless:
            headless.terminate()
            try:
                headless.wait(timeout=10)
            except subprocess.TimeoutExpired:
                headless.kill()
        time.sleep(0.8)
        try:
            call(port, "GET", "/api/health", timeout=3)
            check("the server stops when asked", False, "it still answers")
        except Exception:
            check("the server stops when asked", True)
        log = os.path.join(data, "server.log")
        if os.path.isfile(log):
            shutil.copyfile(log, os.path.join(out, "server.log"))
    failed = [c for c in checks if not c[1]]
    result = {"passed": not failed, "info": info, "checks": [{"name": n, "passed": p, "detail": d} for n, p, d in checks]}
    with open(os.path.join(out, "result.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)
    lines = [("PASS " if p else "FAIL ") + n + (": " + d if d else "") for n, p, d in checks]
    if args.brief and not failed:
        annotate("notice", f"Smoke test in {info.get('window')}: all {len(checks)} checks passed",
                 json.dumps({k: info.get(k) for k in ("system", "window", "safari_tries") if info.get(k) is not None}))
        print(f"{len(checks)} of {len(checks)} checks passed. Result: {os.path.join(out, 'result.json')}", flush=True)
        return 0
    annotate("notice", "Smoke test: where it ran", json.dumps({k: info.get(k) for k in ("python", "system", "machine", "browser", "window", "real_window", "safari_tries", "page_error", "browser_processes", "server_log") if info.get(k) is not None}))
    for i in range(0, len(lines), 6):
        annotate("notice", f"Smoke test: checks {i + 1}-{min(i + 6, len(lines))}", "\n".join(x[:280] for x in lines[i:i + 6]))
    if info.get("screenshot"):
        annotate("notice", "Smoke test: the screenshot as a map (O orange, # bright, . dark)", "\n".join(info["screenshot"]["map"]))
    for n, _, d in failed:
        annotate("error", "Smoke test failed: " + n, d)
    print(f"\n{len(checks) - len(failed)} of {len(checks)} checks passed. Result: {os.path.join(out, 'result.json')}", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
