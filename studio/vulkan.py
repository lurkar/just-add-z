"""AMD graphics cards for Just Add Z, through Vulkan.

ComfyUI runs the free engines on CUDA, which only NVIDIA cards have. AMD cards have Vulkan, and
two projects already run the same models on it, so this file only plugs them in:
- trellis.cpp (github.com/pwilkin/trellis.cpp) makes a textured model from one picture with
  TRELLIS.2 or Pixal3D. trellis-server stays running while it is used, like ComfyUI does.
- stable-diffusion.cpp (github.com/leejet/stable-diffusion.cpp) draws a picture from words with
  FLUX.2 klein 4B, the same model the NVIDIA route uses.
Bones (SkinTokens), motions from words (Kimodo) and effect videos (Wan 2.2) need CUDA and are
not offered on AMD yet; Mixamo adds bones and animations for free.

local.py hands over to this file when no NVIDIA card answers and Windows names an AMD card
with a Vulkan driver. Nothing leaves this PC. Python standard library only.
"""
import json
import os
import random
import re
import struct
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid

import local

WIN = os.name == "nt"
PORT = int(os.environ.get("STUDIO_TRELLIS_PORT") or 8190)
SERVER = f"http://127.0.0.1:{PORT}"

# trellis.cpp keeps TRELLIS.2 and Pixal3D in one models folder; these five files are shared.
SHARED = ["dinov3.gguf", "birefnet.gguf", "ss_dec.gguf", "shape_dec.gguf", "tex_dec.gguf"]
TRELLIS_FILES = SHARED + ["ss_flow.gguf", "shape_flow_512.gguf", "shape_flow_1024.gguf", "tex_flow_512.gguf", "tex_flow_1024.gguf"]
PIXAL3D_FILES = ["pixal3d_ss_flow.gguf", "pixal3d_shape_flow_512.gguf", "pixal3d_shape_flow_1024.gguf",
                 "pixal3d_tex_flow_1024.gguf", "pixal3d_naf.gguf"]
# FLUX.2 klein 4B for stable-diffusion.cpp: quantised so that it fits an 8 GB card.
SD_FILES = {"diffusion-model": "flux-2-klein-4b-Q4_0.gguf", "llm": "Qwen3-4B-Q4_K_M.gguf", "vae": "flux2-vae.safetensors"}

# What setup_engines.py --vulkan can download (sizes read 2026-12-08 on the Hugging Face and GitHub pages).
# Licences read 2026-12-08 on each project's pages (links in the README); they may change.
# "makes": which engines a part makes ready.
SETUP_PARTS = {
    "3d": {"title": "3D models: TRELLIS.2 on trellis.cpp (Vulkan)", "gb": 16.4, "makes": ["trellis"],
           "licence": "MIT (trellis.cpp and TRELLIS.2), except its picture reader, Meta DINOv3: DINOv3 License (no military or weapons use)"},
    "pixal3d": {"title": "Pixal3D for trellis.cpp (adds to the 3D models)", "gb": 11.0, "makes": ["pixal3d"], "licence": "MIT"},
    "pictures": {"title": "Picture maker: FLUX.2 klein 4B on stable-diffusion.cpp (Vulkan)", "gb": 5.3, "makes": ["pictures"],
                 "licence": "Apache-2.0 (with its Qwen3 4B text reader); stable-diffusion.cpp: MIT"},
}
# What does not run on an AMD card yet, and why, in one line each.
UNAVAILABLE = {
    "rig": "SkinTokens (bones) is not available on AMD cards yet: it needs PyTorch on CUDA, and AMD's PyTorch for Windows "
           "does not support most Radeon cards. Mixamo, a free website, adds bones instead.",
    "motion": "Motions from words (NVIDIA Kimodo) are not available on AMD cards yet: Kimodo and Llama 3 need PyTorch on CUDA. "
              "Mixamo has ready-made animations for free.",
    "video": "Effect videos (Wan 2.2) are not available on AMD cards yet: they run in ComfyUI on CUDA, and a Vulkan route is not "
             "wired in yet. The effect sheets work on any card.",
}
# TRELLIS.2 is the model engine on AMD cards; Pixal3D is offered as experimental, for this reason.
EXPERIMENTAL = {
    "pixal3d": "Pixal3D is experimental on AMD cards: its camera estimate step (MoGe) is not ported to trellis.cpp yet, "
               "so shapes can come out rotated or split.",
}
# trellis.cpp simplifies a model to its face budget only while texturing it. Pixal3D has no Draft (512) texture model,
# so a Pixal3D Draft came out shape only with the full decoded mesh (1,253,064 triangles for a gauntlet on 2026-12-08).
# So Pixal3D is not offered at Draft on AMD cards; Standard and High stay, still experimental.
PIXAL3D_NO_DRAFT = ("Pixal3D has no Draft on AMD cards: trellis.cpp has no Draft texture model for it, so it came out "
                    "without colours and with over a million triangles. Pick Standard or High, or TRELLIS.2 at Draft.")
# Detail in the studio: geometry resolution and UV atlas (None: trellis.cpp's own, 1024 at 512 and 2048 at 1024).
# High asks for a 4096 atlas; the atlas is baked on the processor, so it adds memory there, not on the card.
DETAIL = {1024: (512, None), 2048: (1024, None), 4096: (1024, 4096)}
EXPECT_MIN = {512: 32, 1024: 45}  # minutes on an RX 6600 (8 GB), measured 2026-12-08/09 (High: about 50)


# ---------------------------------------------------------------- the card
_seen = {}


def _run(cmd, timeout=30):
    flags = subprocess.CREATE_NO_WINDOW if WIN else 0
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, creationflags=flags, errors="replace")


def card_mb(name):
    """The card's memory in MB from Windows' driver settings. Win32_VideoController stops at 4 GB, so it is read here."""
    if not WIN:
        return 0
    key = r"HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*"
    try:
        r = _run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                  f"Get-ItemProperty '{key}' -ErrorAction SilentlyContinue | ForEach-Object {{ \"$($_.DriverDesc)|$($_.'HardwareInformation.qwMemorySize')\" }}"])
    except (OSError, subprocess.SubprocessError):
        return 0
    for line in r.stdout.splitlines():
        desc, _, size = line.rpartition("|")
        if desc.strip() == name and size.strip().isdigit():
            return int(size) // (1024 * 1024)
    return 0


def parse_devices(text):
    """The first Vulkan device ggml lists, {"name", "mb"} (mb 0 when it is not printed), or None."""
    m = re.search(r"ggml_vulkan: 0 = (.+?) \(", text or "")
    if not m:
        return None
    mb = re.search(r"using Vulkan0 \((\d+) MB\)", text)
    return {"name": m.group(1).strip(), "mb": int(mb.group(1)) if mb else 0}


def vulkan_device():
    """The Vulkan device as trellis.cpp or stable-diffusion.cpp sees it, or None. trellis-cli with a picture that does not
    exist lists the device and stops in about a second; sd-cli has --list-devices."""
    if "dev" not in _seen:
        dev = None
        cli, sd = _exe(trellis_dir(), "trellis-cli.exe"), sd_cli()
        try:
            if cli:
                missing = os.path.join(tempfile.gettempdir(), "just-add-z-no-such-picture.png")
                dev = parse_devices(_run([cli, "--image", missing, "--output", missing + ".glb", "--require-gpu"]).stdout)
            if not dev and sd:
                r = _run([sd, "--list-devices"])
                dev = parse_devices(r.stdout + r.stderr)
        except (OSError, subprocess.SubprocessError):
            dev = None
        _seen["dev"] = dev
    return _seen["dev"]


def vulkan_driver():
    """Whether Windows has a Vulkan driver loader (graphics drivers with Vulkan put it in System32)."""
    return os.path.exists(os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "vulkan-1.dll"))


def amd_card():
    """The AMD card when the Vulkan route applies: no NVIDIA card answers, Windows names an AMD one and has a Vulkan
    driver. {"name", "mb"} or None. Asked once."""
    if "amd" not in _seen:
        c = local.other_card() if local.gpu() is None else None
        _seen["amd"] = {"name": c["name"], "mb": card_mb(c["name"])} if c and c["kind"] == "amd" and vulkan_driver() else None
    return _seen["amd"]


def active():
    return amd_card() is not None


def card_advice(mb):
    """One plain line for a card with less than the 8 GB the engines were tested on; None for 8 GB or more, or unknown."""
    if not mb or mb >= 7600:
        return None
    gb = round(mb / 1024)
    if mb >= 5600:
        return (f"This card has {gb} GB, less than the 8 GB these engines were tested on: Draft only is recommended"
                f"{' (6 GB is borderline)' if gb <= 6 else ''}.")
    return (f"This card has {gb} GB: under 6 GB the free engines are not recommended, as a model will most likely run out "
            "of graphics memory. Tripo (cloud, paid) works on any PC.")


def note():
    c = amd_card()
    advice = card_advice(c["mb"])
    return (f"This PC has an AMD graphics card ({c['name']}). The free 3D model and picture engines run on it through Vulkan, "
            "more slowly than on NVIDIA; bones, motions from words and effect videos do not run on it yet."
            + (" " + advice if advice else ""))


def no_driver_note(name):
    """An AMD card without a Vulkan driver: what to install, in one line."""
    return (f"This PC has an AMD graphics card ({name}), but no Vulkan driver was found, so the free engines cannot use it. "
            "Install the latest AMD Software: Adrenalin Edition driver from amd.com/support, then restart the PC.")


# ---------------------------------------------------------------- what went wrong, in one line
_HOST_OOM = re.compile(r"ErrorOutOfHostMemory|ggml_vulkan: Memory allocation of size|bad_alloc", re.I)
_CARD_OOM = re.compile(r"ErrorOutOfDeviceMemory|Device memory allocation of size|out of (device|video) memory|"
                       r"failed to allocate (tensor|repack) buffer|scheduler failed to allocate", re.I)
_LOST = re.compile(r"ErrorDeviceLost|device lost", re.I)
_NO_GPU = re.compile(r"no usable GPU backend|no GPU backend available|Found 0 Vulkan devices", re.I)
_DLL_MISSING = 0xC0000135  # Windows: a .dll the program needs is not there


def why_failed(what, log, code=None, error=None):
    """One plain line for an engine that stopped: out of memory, the driver dropped the card, no Vulkan card, a missing
    file or a crash. log: the end of its log; code: its exit code when it ended; error: what the request got back."""
    log = log or ""
    if _CARD_OOM.search(log):
        return (f"{what} ran out of graphics memory. Close other programs that use the graphics card (games, Blender, "
                "video), or pick Draft, and try again.")
    if _HOST_OOM.search(log):
        return f"{what} ran out of the PC's memory. Close other programs and try again, or pick Draft."
    if _LOST.search(log):
        return (f"The graphics driver stopped responding while {what} was working. Restart the studio and try again; if "
                "it happens again, update the AMD driver or pick Draft.")
    if _NO_GPU.search(log):
        return (f"{what} found no Vulkan graphics card. Update the AMD graphics driver (AMD Software: Adrenalin Edition) "
                "and restart the PC.")
    if code is not None and code & 0xFFFFFFFF == _DLL_MISSING:
        return f"{what} could not start: a .dll file next to it is missing. Unpack its folder again."
    if code not in (None, 0):
        return f"{what} stopped unexpectedly (exit code {code if 0 <= code < 256 else hex(code & 0xFFFFFFFF)})."
    first = (str(error or "").strip().splitlines() or [""])[0][:200]
    return f"{what} could not finish{': ' + first if first else ''}."


# ---------------------------------------------------------------- where things are
def _settings():
    try:
        with open(local.SETTINGS, "r", encoding="utf-8") as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _exe(root, name):
    for sub in ("", "release", "bin"):
        p = os.path.join(root, sub, name)
        if os.path.isfile(p):
            return p
    return None


def own_trellis():
    """The trellis.cpp folder the studio downloads into (and the only one it writes to)."""
    return local._p("trellis.cpp")


def trellis_dir():
    """trellis.cpp: a folder the person pointed the studio at, else the studio's own."""
    return os.path.abspath(_settings().get("trellis_cpp_dir") or own_trellis())


def trellis_models():
    return os.path.join(trellis_dir(), "models")


def _all_in(folder, files):
    return all(os.path.isfile(os.path.join(folder, f)) for f in files)


def pixal3d_models():
    """The folder with Pixal3D and the shared files: the trellis.cpp folder's own, else the studio's (the studio never
    writes into a folder it did not make, so Pixal3D for someone else's install lands in its own folder)."""
    for d in (trellis_models(), os.path.join(own_trellis(), "models")):
        if _all_in(d, PIXAL3D_FILES + SHARED):
            return d
    return None


def server_exe():
    return _exe(trellis_dir(), "trellis-server.exe" if WIN else "trellis-server")


def sd_dir():
    return local._p("sd.cpp")


def sd_cli():
    return _exe(sd_dir(), "sd-cli.exe" if WIN else "sd-cli")


def has(key):
    if key == "trellis":
        return bool(server_exe()) and _all_in(trellis_models(), TRELLIS_FILES)
    if key == "pixal3d":
        return bool(server_exe()) and pixal3d_models() is not None
    if key == "pictures":
        return bool(sd_cli()) and _all_in(os.path.join(sd_dir(), "models"), SD_FILES.values())
    return False  # four views, bones, motions and effect videos do not run on AMD yet


def folder_problem(folder):
    """What a trellis.cpp folder lacks for TRELLIS.2, in one line, or None when it has it all."""
    if not os.path.isdir(folder):
        return f"The folder {folder} is not there any more."
    if not _exe(folder, "trellis-server.exe" if WIN else "trellis-server"):
        return f"No trellis-server.exe in {folder} (or its release or bin folder)."
    missing = [f for f in TRELLIS_FILES if not os.path.isfile(os.path.join(folder, "models", f))]
    if missing:
        more = f" and {len(missing) - 3} more" if len(missing) > 3 else ""
        return f"{os.path.join(folder, 'models')} is missing {', '.join(missing[:3])}{more}."
    return None


def setup_problem(engine):
    """Why an engine is not ready, in one line (a chosen trellis.cpp folder that lost files says which)."""
    chosen = _settings().get("trellis_cpp_dir")
    problem = folder_problem(trellis_dir()) if chosen else None
    if problem:
        return f"The trellis.cpp folder the studio uses is incomplete: {problem} Put the files back, or ask Claude in chat to use another folder."
    what = "Pixal3D" if engine == "pixal3d" else "TRELLIS.2 (trellis.cpp)"
    return f"{what} is not set up yet. Set it up in the Model tab (a free download), or ask Claude in chat."


def set_trellis_dir(folder):
    """Uses a trellis.cpp the person already has (the folder with trellis-server.exe, or its parent, and models\\)."""
    folder = os.path.abspath(str(folder or "").strip().strip('"'))
    problem = folder_problem(folder)
    if problem:
        raise ValueError(problem)
    d = _settings()
    d["trellis_cpp_dir"] = folder
    tmp = local.SETTINGS + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, local.SETTINGS)
    _seen.pop("dev", None)
    return {"trellis_cpp_dir": folder, "trellis": has("trellis"), "pixal3d": has("pixal3d")}


def status():
    """What the page and Claude see about the AMD route; None on a PC where it does not apply."""
    c = amd_card()
    if not c:
        return None
    return {"card": c, "device": vulkan_device(), "trellis_cpp_dir": trellis_dir(), "unavailable": UNAVAILABLE,
            "minutes": EXPECT_MIN, "default": "trellis", "experimental": EXPERIMENTAL, "pixal3d_no_draft": PIXAL3D_NO_DRAFT,
            "advice": card_advice(c["mb"])}


# ---------------------------------------------------------------- trellis-server
_srv = {"proc": None, "key": None}
_srv_lock = threading.Lock()


def server_up():
    try:
        with urllib.request.urlopen(SERVER + "/health", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def stop_server():
    """Stops the trellis-server this studio started, so the graphics card is free for the next engine."""
    p = _srv.get("proc")
    if p and p.poll() is None:
        local._kill(p)
        try:
            p.wait(timeout=15)
        except subprocess.SubprocessError:
            pass
    _srv["proc"], _srv["key"] = None, None


def _log():
    return local._p("trellis-server.log")


def ensure_server(job, set_, family, atlas):
    """Starts trellis-server for one model family (it is chosen at launch), restarting it when the family or atlas changes."""
    models = trellis_models() if family == "trellis" else pixal3d_models()
    key = (family, models, atlas)
    with _srv_lock:
        p = _srv.get("proc")
        if p and p.poll() is None and _srv["key"] == key and server_up():
            return
        stop_server()
        if server_up():
            raise local.LocalError(f"Another program already answers on port {PORT}. Close it, or set STUDIO_TRELLIS_PORT.")
        set_(step="Starting trellis.cpp on the graphics card", progress=2)
        cmd = [server_exe(), "--host", "127.0.0.1", "--port", str(PORT), "--models", models, "--model", family,
               "--require-gpu", "--verbose"] + (["--atlas", str(atlas)] if atlas else [])
        flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
        with open(_log(), "wb") as log:
            _srv["proc"] = subprocess.Popen(cmd, cwd=os.path.dirname(cmd[0]), stdout=log, stderr=subprocess.STDOUT,
                                            stdin=subprocess.DEVNULL, creationflags=flags)
        _srv["key"] = key
        threading.Thread(target=_idle_watch, args=(_srv["proc"],), daemon=True).start()
        start = time.time()
        while time.time() - start < 120:
            if job.get("cancel"):
                stop_server()
                raise local.LocalError("Stopped.")
            if server_up():
                return
            code = _srv["proc"].poll()
            if code is not None:
                raise local.LocalError(why_failed("trellis.cpp", local._log_tail(_log(), 40), code) + " Its log: " + _log())
            time.sleep(1)
        stop_server()
        raise local.LocalError("trellis.cpp did not start within 2 minutes. Its log: " + _log())


def _idle_watch(me):
    """Stops trellis-server after it sat unused for a while (the same wait as ComfyUI on NVIDIA)."""
    while True:
        time.sleep(30)
        if _srv.get("proc") is not me or me.poll() is not None:
            return
        if not local._gpu.locked() and time.time() - local._last_use["t"] > local.IDLE_STOP:
            stop_server()
            return


def _log_since(start, most=6000):
    """The end of the trellis-server log written since byte start (this request only), at most the last most bytes."""
    try:
        with open(_log(), "rb") as f:
            f.seek(max(start, os.path.getsize(_log()) - most))
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


def _multipart(fields, image):
    boundary = "----studio" + uuid.uuid4().hex
    with open(image, "rb") as f:
        blob = f.read()
    ext = os.path.splitext(image)[1].lower()
    ctype = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext, "image/png")
    body = b""
    for k, v in fields.items():
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8")
    body += (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="picture{ext or ".png"}"\r\n'
             f"Content-Type: {ctype}\r\n\r\n").encode("utf-8") + blob + f"\r\n--{boundary}--\r\n".encode("utf-8")
    return body, "multipart/form-data; boundary=" + boundary


def _stage(tail):
    """The last "[n/6]" stage trellis.cpp printed, as (n, total), or None."""
    found = re.findall(r"\[(\d)/(\d)\]", tail or "")
    return tuple(int(x) for x in found[-1]) if found else None


def detail(texture):
    """The studio's Detail (sent as a texture size: 1024 draft, 2048 standard, 4096 high) as (resolution, atlas)."""
    try:
        tex = int(texture or 2048)
    except (TypeError, ValueError):
        tex = 2048
    return DETAIL[1024 if tex <= 1024 else 2048 if tex <= 2048 else 4096]


def glb_faces(path):
    """The triangle count of a GLB, read from its glTF JSON (index counts, else vertex counts); None if it cannot be read."""
    try:
        with open(path, "rb") as f:
            head = f.read(20)
            if len(head) < 20 or head[:4] != b"glTF":
                return None
            size, kind = struct.unpack("<II", head[12:20])
            if kind != 0x4E4F534A:  # the first chunk of a GLB is its JSON
                return None
            doc = json.loads(f.read(size).decode("utf-8"))
        accessors = doc.get("accessors") or []
        total = 0
        for mesh in doc.get("meshes") or []:
            for prim in mesh.get("primitives") or []:
                i = prim.get("indices")
                if i is None:
                    i = (prim.get("attributes") or {}).get("POSITION")
                n = int(accessors[i]["count"])
                mode = prim.get("mode", 4)
                total += n // 3 if mode == 4 else max(0, n - 2) if mode in (5, 6) else 0  # lists, strips, fans
        return total
    except (OSError, ValueError, KeyError, IndexError, TypeError, struct.error):
        return None


def generate(job, a, inbox, set_):
    """One picture in, a textured GLB out, with TRELLIS.2 or Pixal3D in trellis.cpp."""
    engine = a.get("engine") or "trellis"
    if engine not in ("pixal3d", "trellis"):
        raise local.LocalError(f"No model engine '{engine}' on AMD cards.")
    name = str(a.get("name") or "model")
    if not has(engine):
        raise local.LocalError(setup_problem(engine))
    views = a.get("views") if isinstance(a.get("views"), dict) else {}
    images = a.get("images") or ([views.get("front") or next(iter(v for v in views.values() if v), None)] if views else [])
    image = images[0] if images else None
    if not image or not os.path.isfile(image):
        raise local.LocalError("No picture to make a model from.")
    res, atlas = detail(a.get("texture"))
    if engine == "pixal3d" and res == 512:
        raise local.LocalError(PIXAL3D_NO_DRAFT)
    seed = local._int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    ensure_server(job, set_, engine, atlas)
    body, ctype = _multipart({"seed": seed, "resolution": res, "model": engine}, image)
    label = "Pixal3D" if engine == "pixal3d" else "TRELLIS.2"
    # trellis.cpp answers the request only when the model is done: it runs in a thread while this one shows progress.
    log_start = os.path.getsize(_log()) if os.path.exists(_log()) else 0
    got = {}

    def post():
        req = urllib.request.Request(SERVER + "/generate", data=body, method="POST", headers={"Content-Type": ctype})
        try:
            with urllib.request.urlopen(req, timeout=4 * 3600) as r:
                got["glb"] = r.read()
        except urllib.error.HTTPError as e:
            got["error"] = (e.read() or b"").decode("utf-8", "replace").strip()[:400] or f"HTTP {e.code}"
        except Exception as e:  # the server stopped (cancel) or the connection broke
            got["error"] = str(e)

    t = threading.Thread(target=post, daemon=True)
    t.start()
    proc = _srv.get("proc")
    start, expect = time.time(), EXPECT_MIN.get(res, 50) * 60
    while t.is_alive():
        if job.get("cancel"):
            stop_server()  # the only way to stop a request it is working on; it starts again for the next job
            raise local.LocalError("Stopped.")
        if proc is not None and proc.poll() is not None:
            break  # trellis-server ended mid-model (a crash, or out of memory): say why below, without waiting
        el = time.time() - start
        tail = _log_since(log_start)
        st = _stage(tail)
        frac = 1 - pow(2.71828, -2.3 * el / expect)  # 90% at the usual time, then creeps; never claims the end
        stage = f", stage {st[0]} of {st[1]}" if st else ""
        left = re.findall(r"~(\d+)s left", tail)  # the flow stages say how long they still need
        if left and int(left[-1]) >= 60:
            stage += f", about {int(left[-1]) // 60} min left in it"
        set_(step=f"Making the model with {label} on the AMD card ({int(el // 60)}:{int(el % 60):02d}{stage})",
             progress=round(5 + 90 * frac))
        time.sleep(2)
    if "glb" not in got or got["glb"][:4] != b"glTF":
        code = proc.poll() if proc is not None else None
        if code is not None:
            _srv["proc"], _srv["key"] = None, None  # it ended: the next job starts a fresh one
        why = why_failed("trellis.cpp", _log_since(log_start), code, got.get("error") or "it sent no model back")
        raise local.LocalError(f"{why} Its log: {_log()}")
    set_(step="Bringing the model in", progress=97)
    stem = re.sub(r"[^A-Za-z0-9 _()-]+", "_", name).strip()[:80] or "model"
    os.makedirs(inbox, exist_ok=True)
    path = os.path.join(inbox, stem + ".glb")
    n = 2
    while os.path.exists(path):
        path = os.path.join(inbox, f"{stem} ({n}).glb")
        n += 1
    with open(path, "wb") as f:
        f.write(got["glb"])
    notes = []
    if len([v for v in views.values() if v]) > 1:
        notes.append("On AMD cards trellis.cpp uses only the front picture.")
    advice = card_advice((amd_card() or {}).get("mb"))
    if res > 512 and advice:
        notes.append(advice)
    return {"path": path, "file": os.path.basename(path), "engine": engine, "views": None, "seed": seed,
            "texture": atlas or (1024 if res == 512 else 2048), "faces": glb_faces(path),
            "resolution": res, "seconds": round(time.time() - start), "note": " ".join(notes) or None}


# ---------------------------------------------------------------- stable-diffusion.cpp
def picture(job, a, inbox, set_):
    """Words in, a picture out (FLUX.2 klein 4B in stable-diffusion.cpp, on the AMD card)."""
    if not has("pictures"):
        raise local.LocalError("The picture maker is not installed yet. Ask Claude in chat to set it up.")
    text = str(a.get("prompt") or "").strip()[:800]
    if not text:
        raise local.LocalError("Describe the picture first.")
    kind = a.get("kind") if a.get("kind") in local.PICTURE_STYLE else "character"
    size = max(512, min(1536, local._int(a.get("size"), 1024) // 64 * 64))
    seed = local._int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    set_(step="Freeing the graphics card", progress=2)
    stop_server()
    models = os.path.join(sd_dir(), "models")
    os.makedirs(inbox, exist_ok=True)
    name = re.sub(r"[^A-Za-z0-9 _-]+", "", text)[:40].strip() or "picture"
    out = os.path.join(inbox, name + ".png")
    n = 2
    while os.path.exists(out):
        out = os.path.join(inbox, f"{name} ({n}).png")
        n += 1
    # The settings the stable-diffusion.cpp FLUX.2 klein guide gives: 4 steps, no guidance; the weights wait in memory
    # and go to the card in turn (--offload-to-cpu), so it fits 8 GB.
    cmd = [sd_cli()] + [x for k, f in SD_FILES.items() for x in ("--" + k, os.path.join(models, f))] + [
        "-p", text + local.PICTURE_STYLE[kind], "--cfg-scale", "1.0", "--steps", "4", "-W", str(size), "-H", str(size),
        "-s", str(seed), "--offload-to-cpu", "--vae-tiling", "-o", out]
    logpath = local._p("sd-cpp.log")
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
    set_(step="Loading FLUX.2 klein", progress=4)
    with open(logpath, "wb") as log:
        proc = subprocess.Popen(cmd, cwd=os.path.dirname(cmd[0]), stdout=log, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, creationflags=flags)
        start = time.time()
        while proc.poll() is None:
            if job.get("cancel"):
                local._kill(proc)
                raise local.LocalError("Stopped.")
            el = time.time() - start
            if el > 1800:
                local._kill(proc)
                raise local.LocalError("The picture took longer than 30 minutes.")
            steps = re.findall(r"(\d+)/(\d+) - ", local._log_tail(logpath, 3))
            if steps:
                i, tot = (int(x) for x in steps[-1])
                set_(step=f"Making the picture with FLUX.2 klein ({int(el // 60)}:{int(el % 60):02d})", progress=40 + round(50 * i / max(1, tot)))
            else:
                set_(step=f"Loading FLUX.2 klein ({int(el // 60)}:{int(el % 60):02d})", progress=round(4 + 34 * (1 - pow(2.71828, -el / 60))))
            time.sleep(1)
    if proc.returncode != 0 or not os.path.exists(out):
        why = why_failed("stable-diffusion.cpp", local._log_tail(logpath, 40), proc.returncode or None, "it saved no picture")
        raise local.LocalError(f"{why} Its log: {logpath}")
    return {"path": out, "file": os.path.basename(out), "seed": seed, "kind": kind, "seconds": round(time.time() - start)}
