"""Free engines that run on this PC, for Just Add Z.

ComfyUI (set up by setup_engines.py in the engines folder) runs Pixal3D and
TRELLIS.2, which make a textured 3D model from one picture or from four views,
and Wan 2.2, which turns one picture into a short video for effects.
SkinTokens adds bones and skin weights to a model, and NVIDIA Kimodo makes a
motion from words. Nothing leaves this PC.

engines.py starts the jobs; each runner here gets the job dict and a set()
function for its progress. Python standard library only.
"""
import json
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SETTINGS = os.path.join(os.path.abspath(os.environ.get("STUDIO_DATA") or HERE), "settings.json")
WORKFLOWS = os.path.join(HERE, "workflows")
COMFY = os.environ.get("STUDIO_COMFY_URL", "http://127.0.0.1:8188").rstrip("/")
COMFY_DIR = "ComfyUI_windows_portable"
WIN = os.name == "nt"
MAC = sys.platform == "darwin"
SYSTEM = "windows" if WIN else "mac" if MAC else "linux"
# The free engines are Windows builds for NVIDIA cards (ComfyUI's portable build among them): on a Mac
# or Linux they are not offered, and nothing is downloaded. The rest of the studio runs there.
CAN_INSTALL = WIN
# One engine runs on Apple Silicon anyway: an MLX build of Pixal3D, set up outside this plugin
# (its own folder with scripts/pixal3d.py, its own Python environment and weights).
MLX_KEY = "pixal3d-mlx"

COMMON_3D = ["vae/trellis_2_shape_vae_bf16.safetensors", "vae/trellis_2_texture_vae_bf16.safetensors",
             "clip_vision/dino_v3_L_naf_fp32.safetensors", "geometry_estimation/moge_2_vitl_normal_fp16.safetensors",
             "background_removal/birefnet.safetensors"]
MODELS = {
    # the one-picture workflow holds both, with a switch between them
    "pixal3d": ["diffusion_models/pixal3d_int8_convrot.safetensors", "diffusion_models/trellis_2_int8_convrot.safetensors"] + COMMON_3D,
    "trellis": ["diffusion_models/pixal3d_int8_convrot.safetensors", "diffusion_models/trellis_2_int8_convrot.safetensors"] + COMMON_3D,
    "views": ["diffusion_models/pixal3d_multiview_int8_convrot.safetensors"] + COMMON_3D,
    "video": ["diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors",
              "vae/wan2.2_vae.safetensors"],
    "pictures": ["diffusion_models/flux-2-klein-4b.safetensors", "text_encoders/qwen_3_4b.safetensors", "vae/flux2-vae.safetensors"],
}
SKIN_WEIGHTS = ["experiments/skin_vae_2_10_32768/last.ckpt",
                "experiments/articulation_xl_quantization_256_token_4/grpo_1400.ckpt"]
NAMES = {"pixal3d": "Pixal3D", "trellis": "TRELLIS.2", "views": "Pixal3D four views", "video": "Wan 2.2",
         "pictures": "FLUX.2 klein", "skintokens": "SkinTokens", "kimodo": "Kimodo", "llama": "Llama 3 (reads Kimodo's words)",
         "pixal3d-mlx": "Pixal3D (MLX)"}
# Motions from words: NVIDIA Kimodo, with Llama 3 (through LLM2Vec) reading the words. Its models live in <engines>/hf-cache.
KIMODO_MODEL = "nvidia/Kimodo-SOMA-RP-v1.2"
LLAMA_REPO = "meta-llama/Meta-Llama-3-8B-Instruct"
LLAMA_FILES = ["config.json"] + [f"model-0000{i}-of-00004.safetensors" for i in range(1, 5)]
KIMODO_GPU_MB = 19000  # Llama 3 8B (about 16 GB) and Kimodo together on the graphics card; with less free, Llama runs on the processor
# What the picture maker adds to the words, so the picture suits the next step.
PICTURE_STYLE = {
    "character": ". One character, full body from head to feet, standing straight in an A-pose, seen from the front, "
                 "on a plain light grey background, soft even light, no shadow on the ground, game character concept art.",
    "effect": ". A game visual effect, centred, on a pure black background with nothing else in the picture.",
    "free": "",
}


# What setup_engines.py can download (sizes from its --list on 2026-12-02), shown before anything starts.
# Licences read 2026-12-03 on each project's Hugging Face and GitHub pages (links in the README); they may change.
SETUP_PARTS = {
    "3d": {"title": "3D models: Pixal3D and TRELLIS.2", "gb": 20.8,
           "licence": "MIT, except its picture reader, Meta DINOv3: DINOv3 License (no military or weapons use)"},
    "rig": {"title": "Auto-rig: SkinTokens", "gb": 8.7, "licence": "MIT (Qwen3 0.6B inside: Apache-2.0; Blender module: GPL-3.0)"},
    "video": {"title": "Effects video: Wan 2.2 5B", "gb": 18.1, "licence": "Apache-2.0"},
    "pictures": {"title": "Picture maker: FLUX.2 klein 4B", "gb": 16.1, "licence": "Apache-2.0 (with its Qwen3 4B text reader)"},
    # sizes read 2026-12-02: Kimodo 1.13 GB, LLM2Vec 0.35 GB, Llama 3 8B 16.07 GB, Python packages about 3 GB
    "motion": {"title": "Motions from words: NVIDIA Kimodo, with Llama 3 reading the words", "gb": 20.5,
               "licence": "NVIDIA Open Model License (Kimodo); Meta Llama 3 Community License (needs your free Hugging Face access to Llama 3)"},
}
COMFY_GB = 2.1  # ComfyUI itself (GPL-3.0), downloaded once with the first part that needs it


class LocalError(Exception):
    pass


# ---------------------------------------------------------------- where things are
def engines_dir():
    try:
        with open(SETTINGS, "r", encoding="utf-8") as f:
            d = json.load(f).get("engines_dir")
    except (OSError, ValueError, AttributeError):
        d = None
    d = d or os.environ.get("STUDIO_ENGINES_DIR")
    if not d:
        d = r"C:\3DStudio" if WIN else os.path.join(os.path.expanduser("~"), "3DStudio")
    return os.path.abspath(d)


def _p(*parts):
    return os.path.join(engines_dir(), *parts)


# ---------------------------------------------------------------- Pixal3D on Apple Silicon (MLX)
# The ComfyUI engines above are Windows builds for NVIDIA cards. On a Mac, the model engine runs
# anyway: an MLX build of Pixal3D kept in its own project folder, with its own Python environment
# and weights (nothing is downloaded by this studio; the setup skill knows how it is installed).
# The one stable entry point there is scripts/pixal3d.py: one picture in, a textured GLB out.
def mlx_dir():
    """The folder of the MLX Pixal3D pipeline (settings mlx_dir, then STUDIO_MLX_DIR, then the usual place)."""
    try:
        with open(SETTINGS, "r", encoding="utf-8") as f:
            d = json.load(f).get("mlx_dir")
    except (OSError, ValueError, AttributeError):
        d = None
    d = d or os.environ.get("STUDIO_MLX_DIR") or os.path.join(os.path.expanduser("~"), "Development", "hub", "flux")
    return os.path.abspath(os.path.expanduser(d))


MLX_CKPTS = ["ss_flow_img_dit_1_3B_64_bf16.safetensors",
             "slat_flow_img2shape_dit_1_3B_512_bf16.safetensors",
             "slat_flow_img2shape_dit_1_3B_1024_bf16.safetensors",
             "slat_flow_imgshape2tex_dit_1_3B_1024_bf16.safetensors",
             "shape_dec_next_dc_f16c32_fp16.safetensors",
             "tex_dec_next_dc_f16c32_fp16.safetensors",
             "ss_dec_conv3d_16l8_fp16.safetensors"]

_mlx = {}


def mlx_ready():
    """What the MLX pipeline needs, checked on disk only (no model loads): {"ready", "missing", "dir"}."""
    if "v" not in _mlx:
        root = mlx_dir()
        repo = os.path.join(root, "tools", "pixal3d-mlx-m3")
        hf = os.path.join(os.path.expanduser("~"), ".cache", "huggingface", "hub",
                          "models--TencentARC--Pixal3D", "snapshots")
        ckpt = None
        try:
            for snap in sorted(os.listdir(hf), reverse=True):
                c = os.path.join(hf, snap, "ckpts")
                if all(os.path.isfile(os.path.join(c, f)) for f in MLX_CKPTS):
                    ckpt = c
                    break
        except OSError:
            pass
        checks = {
            "pipeline": os.path.isfile(os.path.join(root, "scripts", "pixal3d.py")),
            "code": os.path.isfile(os.path.join(repo, "generate_pixal3d.py")),
            "python": os.path.isfile(os.path.join(root, "tools", "pixal3d-mlx", ".venv-3d", "bin", "python")),
            "checkpoints": ckpt is not None,
            "dinov3": os.path.isfile(os.path.join(repo, "weights", "conditioners", "dinov3", "model.safetensors")),
            "naf": os.path.isfile(os.path.join(repo, "weights", "conditioners", "naf", "model.safetensors")),
        }
        _mlx["v"] = {"ready": not [k for k, v in checks.items() if not v],
                     "missing": [k for k, v in checks.items() if not v], "dir": root}
    return _mlx["v"]


def _comfy_python():
    return _p(COMFY_DIR, "python_embeded", "python.exe")


def _rig_python():
    return _p("SkinTokens", ".venv", "Scripts" if WIN else "bin", "python.exe" if WIN else "python")


def _kimodo_python():
    return _p("Kimodo", ".venv", "Scripts" if WIN else "bin", "python.exe" if WIN else "python")


def _hf_cache():
    return _p("hf-cache")


def _cached(repo, files):
    """Whether a Hugging Face model page's files are all in the engines' download cache."""
    base = os.path.join(_hf_cache(), "models--" + repo.replace("/", "--"), "snapshots")
    try:
        snaps = [os.path.join(base, d) for d in os.listdir(base)]
    except OSError:
        return False
    return any(all(os.path.isfile(os.path.join(s, f)) for f in files) for s in snaps)


def has(key):
    if key == "skintokens":
        return os.path.exists(_rig_python()) and all(os.path.exists(_p("SkinTokens", *w.split("/"))) for w in SKIN_WEIGHTS)
    if key == "kimodo":
        return os.path.exists(_kimodo_python()) and _cached(KIMODO_MODEL, ["config.yaml", "model.safetensors"])
    if key == "llama":
        return _cached(LLAMA_REPO, LLAMA_FILES)
    if key == MLX_KEY:
        return mlx_ready()["ready"]
    return os.path.exists(_comfy_python()) and all(os.path.exists(_p("models", *m.split("/"))) for m in MODELS[key])


def setup_progress():
    """What setup_engines.py is doing, from its status files (None when it never ran)."""
    out = []
    try:
        names = sorted(n for n in os.listdir(engines_dir()) if n.startswith("setup-status") and n.endswith(".json"))
    except OSError:
        names = []
    for name in names:
        try:
            with open(_p(name), "r", encoding="utf-8") as f:
                s = json.load(f)
        except (OSError, ValueError):
            continue
        files = s.get("files") or {}
        done = sum(v.get("done") or 0 for v in files.values())
        total = sum(v.get("total") or 0 for v in files.values())
        out.append({"parts": s.get("parts"), "state": s.get("state"), "error": s.get("error"),
                    "done": done, "total": total, "fresh": time.time() - (s.get("updated") or 0) < 30})
    return out or None


def setup_running():
    return any(x["fresh"] and x["state"] not in ("done", "failed", "error") for x in setup_progress() or [])


def start_setup(parts):
    """Starts setup_engines.py in the background (the person has seen the sizes and licences and said yes)."""
    if not CAN_INSTALL:
        raise ValueError(gpu_note() + " Nothing was downloaded.")
    parts = [p for p in dict.fromkeys(str(x).lower().strip() for x in parts or []) if p in SETUP_PARTS]
    if not parts:
        raise ValueError("Choose what to set up: " + ", ".join(SETUP_PARTS))
    if setup_running():
        raise ValueError("A setup is already running.")
    root = engines_dir()
    os.makedirs(root, exist_ok=True)
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
    with open(os.path.join(root, "setup.log"), "ab") as log:
        subprocess.Popen([sys.executable, "-I", os.path.join(HERE, "setup_engines.py"), "--dir", root, "--parts", ",".join(parts)],
                         cwd=root, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=flags)
    return {"started": parts, "dir": root}


_card = {}


def gpu():
    """The NVIDIA graphics card as nvidia-smi names it, {"name", "mb"} (the largest when there are several), or None
    when none is found. Asked once: the answer does not change while the studio runs."""
    if "v" not in _card:
        if not CAN_INSTALL:
            _card["v"] = None  # a card here could not run the engines' Windows builds
            return None
        try:
            r = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], capture_output=True,
                               text=True, timeout=8, creationflags=subprocess.CREATE_NO_WINDOW if WIN else 0)
            cards = [line.rsplit(",", 1) for line in r.stdout.strip().splitlines() if "," in line]
            name, mb = max(cards, key=lambda c: int(c[1]))
            _card["v"] = {"name": name.strip(), "mb": int(mb)}
        except (OSError, ValueError, subprocess.SubprocessError):
            _card["v"] = None
    return _card["v"]


# Words in a graphics card's Windows name, by maker. NVIDIA comes first: a card of theirs that nvidia-smi does not
# see has no working driver, and that the person can fix. AMD comes before Intel, whose chip is often beside it.
CARD_KINDS = (("driver", ("nvidia", "geforce", "quadro")), ("amd", ("amd", "radeon")), ("intel", ("intel",)))


def pick_card(names):
    """The card that matters among Windows' names: {"name", "kind"}, or None when no name tells."""
    for kind, words in CARD_KINDS:
        for name in names:
            if any(w in name.lower() for w in words):
                return {"name": name, "kind": kind}
    return None


def mac_chip():
    """The Mac's chip as macOS names it ("Apple M2"); "" on an Intel Mac, or when macOS does not say."""
    try:
        r = subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True, timeout=5)
        name = r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        name = ""
    return name if name.startswith("Apple") else ""


def other_card():
    """When no NVIDIA card answers: the graphics card Windows names, {"name", "kind"} with kind "amd", "intel" or
    "driver" (an NVIDIA card whose driver does not answer). None when an NVIDIA card answers or nothing tells.
    On a Mac or Linux, where the engines cannot be installed: kind "mac" (name: its chip, or "") or "linux".
    Asked once."""
    if "o" not in _card and not CAN_INSTALL:
        _card["o"] = {"name": mac_chip() if MAC else "", "kind": "mac" if MAC else "linux"}
    if "o" not in _card:
        names = []
        if gpu() is None and WIN:
            try:
                r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_VideoController).Name"],
                                   capture_output=True, text=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
                names = [n.strip() for n in r.stdout.splitlines() if n.strip()]
            except (OSError, subprocess.SubprocessError):
                names = []
        _card["o"] = pick_card(names)
    return _card["o"]


def gpu_note():
    """In plain words, why the free engines will not run on this PC; None when an NVIDIA card answers."""
    if gpu():
        return None
    card = other_card()
    if card and card["kind"] == "mac":
        mac = f"This is a Mac ({card['name']})" if card["name"] else "This is a Mac"
        return mac + ". The free engines only run on a Windows PC with an NVIDIA graphics card, so they will not run on it."
    if card and card["kind"] == "linux":
        return ("This computer runs Linux. The free engines are only set up for a Windows PC with an NVIDIA graphics "
                "card, so they will not run on it.")
    if card and card["kind"] == "driver":
        return (f"Windows shows an NVIDIA graphics card in this PC ({card['name']}), but its driver does not answer. "
                "The free engines need that driver: install it from nvidia.com/drivers and restart the PC.")
    if card:
        maker = "an AMD" if card["kind"] == "amd" else "an Intel"
        return f"This PC has {maker} graphics card ({card['name']}). The free engines only run on NVIDIA cards, so they will not run on it."
    return "No NVIDIA graphics card was found on this PC, and the free engines need one."


def status():
    return {
        "dir": engines_dir(),
        "parts": SETUP_PARTS,
        "comfy_gb": COMFY_GB,
        "comfy": {"installed": os.path.exists(_comfy_python()), "running": comfy_running()},
        **{k: {"installed": has(k), "name": NAMES[k]} for k in ("pixal3d", "trellis", "views", "video", "pictures", "skintokens", "kimodo", "llama", MLX_KEY)},
        "mlx": mlx_ready(),
        "setup": setup_progress(),
        "gpu": gpu(),
        "other_card": other_card(),
        "gpu_note": gpu_note(),
        "system": SYSTEM,
        "can_install": CAN_INSTALL,
    }


# ---------------------------------------------------------------- ComfyUI
_comfy = {"proc": None}
_comfy_lock = threading.Lock()
_gpu = threading.Lock()  # one job at a time: they share the graphics card
_last_use = {"t": time.time()}
IDLE_STOP = 15 * 60


def comfy_running():
    try:
        with urllib.request.urlopen(COMFY + "/system_stats", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def _log_tail(path, n=12):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 6000))
            return "\n".join(f.read().decode("utf-8", "replace").splitlines()[-n:])
    except OSError:
        return ""


def ensure_comfy(job=None, set_=None):
    """Starts ComfyUI in the background if it is not running yet (the first start takes a minute)."""
    if comfy_running():
        return
    with _comfy_lock:
        if comfy_running():
            return
        py = _comfy_python()
        if not os.path.exists(py):
            raise LocalError("ComfyUI is not installed yet. Ask Claude in chat to set up the free engines.")
        base = _p(COMFY_DIR)
        logpath = _p("comfyui.log")
        if set_:
            set_(step="Starting ComfyUI (about a minute the first time)", progress=1)
        args = [py, "-s", os.path.join(base, "ComfyUI", "main.py"), "--windows-standalone-build",
                "--listen", "127.0.0.1", "--port", str(urllib.parse.urlparse(COMFY).port or 8188),
                "--extra-model-paths-config", _p("extra_model_paths.yaml"), "--disable-auto-launch"]
        flags = 0
        if WIN:
            flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
        log = open(logpath, "ab")
        _comfy["proc"] = subprocess.Popen(args, cwd=base, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                          creationflags=flags)
        log.close()
        _last_use["t"] = time.time()
        threading.Thread(target=_idle_watch, daemon=True).start()
        start = time.time()
        while time.time() - start < 240:
            if job and job.get("cancel"):
                raise LocalError("Stopped.")
            if comfy_running():
                return
            if _comfy["proc"].poll() is not None:
                raise LocalError("ComfyUI stopped while starting:\n" + _log_tail(logpath))
            time.sleep(1.5)
        raise LocalError("ComfyUI did not start within 4 minutes. Its log: " + logpath)


def _idle_watch():
    """Stops the ComfyUI this studio started after it sat unused for a while, so the graphics card is free again."""
    me = _comfy.get("proc")
    while True:
        time.sleep(30)
        p = _comfy.get("proc")
        if p is not me or not p or p.poll() is not None:
            return
        if not _gpu.locked() and time.time() - _last_use["t"] > IDLE_STOP:
            stop_comfy()
            return


def comfy_free():
    """Asks ComfyUI to let go of the graphics card memory (before SkinTokens, which needs most of it)."""
    if comfy_running():
        try:
            _comfy_call("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=30)
            time.sleep(1)
        except LocalError:
            pass


def stop_comfy():
    """Stops ComfyUI if this studio started it."""
    p = _comfy.get("proc")
    if p and p.poll() is None:
        try:
            if WIN:
                subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
            else:
                p.terminate()
        except OSError:
            pass
    _comfy["proc"] = None


def _comfy_call(method, path, body=None, raw=None, ctype=None, timeout=60):
    headers = {}
    data = None
    if raw is not None:
        data, headers["Content-Type"] = raw, ctype
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode("utf-8"), "application/json"
    req = urllib.request.Request(COMFY + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            txt = r.read()
    except urllib.error.HTTPError as e:
        txt = e.read() or b""
        try:
            j = json.loads(txt)
        except ValueError:
            j = {}
        raise LocalError("ComfyUI: " + _explain(j) if j else f"ComfyUI answered {e.code}.")
    except urllib.error.URLError as e:
        raise LocalError(f"Could not reach ComfyUI ({e.reason}).")
    return json.loads(txt) if txt else {}


def _explain(j):
    """ComfyUI's error answer, in one short line."""
    err = j.get("error") if isinstance(j.get("error"), dict) else {}
    parts = [err.get("message") or str(j.get("error") or "")]
    for node in (j.get("node_errors") or {}).values():
        for e in node.get("errors") or []:
            parts.append(f"{node.get('class_type', '')}: {e.get('message', '')} {e.get('details', '')}".strip())
    return "; ".join(p for p in parts if p)[:600] or "it could not run the job."


def comfy_upload(path):
    """Copies a picture into ComfyUI's input folder; returns the name its nodes use."""
    if not os.path.isfile(path):
        raise LocalError("File not found: " + path)
    ext = os.path.splitext(path)[1].lower()
    ctype = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(ext, "image/png")
    name = "3dstudio_" + uuid.uuid4().hex[:10] + ext
    boundary = "----studio" + uuid.uuid4().hex
    with open(path, "rb") as f:
        blob = f.read()
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n").encode("utf-8") + blob + (
        f'\r\n--{boundary}\r\nContent-Disposition: form-data; name="overwrite"\r\n\r\ntrue'
        f"\r\n--{boundary}--\r\n").encode("utf-8")
    j = _comfy_call("POST", "/upload/image", raw=body, ctype="multipart/form-data; boundary=" + boundary, timeout=120)
    return (j.get("subfolder") + "/" if j.get("subfolder") else "") + j.get("name", name)


def comfy_run(job, set_, prompt, step, lo, hi, expect=120, limit=1800):
    """Queues one prompt and waits for it; returns its outputs. Progress is estimated from the time it usually takes."""
    r = _comfy_call("POST", "/prompt", {"prompt": prompt, "client_id": "3dstudio-" + job["id"][:8]})
    pid = r.get("prompt_id")
    if not pid:
        raise LocalError("ComfyUI: " + _explain(r))
    job["comfy_prompt"] = pid
    start = time.time()
    while True:
        if job.get("cancel"):
            try:
                _comfy_call("POST", "/queue", {"delete": [pid]})
                _comfy_call("POST", "/interrupt", {"prompt_id": pid})
            except LocalError:
                pass
            raise LocalError("Stopped.")
        h = _comfy_call("GET", "/history/" + urllib.parse.quote(pid))
        entry = h.get(pid)
        if entry:
            st = entry.get("status") or {}
            if st.get("status_str") == "error" or (st.get("completed") is False and st.get("status_str")):
                msgs = [m[1] for m in st.get("messages", []) if m and m[0] == "execution_error"]
                why = msgs[0].get("exception_message", "").strip() if msgs else ""
                raise LocalError(f"{step} failed in ComfyUI" + (f": {why[:400]}" if why else "."))
            return entry.get("outputs") or {}
        el = time.time() - start
        if el > limit:
            raise LocalError(f"{step} took longer than {limit // 60} minutes.")
        frac = 1 - pow(2.71828, -2.3 * el / max(5, expect))  # 90% at the usual time, then creeps; never claims the end
        set_(step=f"{step} ({int(el // 60)}:{int(el % 60):02d})", progress=round(lo + (hi - lo) * frac))
        time.sleep(1.5)


def _output_files(outputs):
    """Every file the prompt saved, as (filename, subfolder, type)."""
    found = []

    def walk(v):
        if isinstance(v, dict):
            if isinstance(v.get("filename"), str) and v.get("type") in ("output", "temp"):
                found.append((v["filename"], v.get("subfolder", ""), v.get("type", "output")))
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                if isinstance(x, str) and re.search(r"\.(glb|gltf|mp4|webm|webp|png)$", x, re.I):
                    sub, _, fn = x.replace("\\", "/").rpartition("/")
                    found.append((fn, sub, "output"))
                else:
                    walk(x)

    walk(outputs)
    return found


def comfy_fetch(fileinfo, folder, stem):
    fn, sub, typ = fileinfo
    ext = os.path.splitext(fn)[1].lower() or ".bin"
    q = urllib.parse.urlencode({"filename": fn, "subfolder": sub, "type": typ})
    os.makedirs(folder, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9 _()-]+", "_", stem).strip()[:80] or "model"
    path = os.path.join(folder, stem + ext)
    n = 2
    while os.path.exists(path):
        path = os.path.join(folder, f"{stem} ({n}){ext}")
        n += 1
    with urllib.request.urlopen(COMFY + "/view?" + q, timeout=300) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f)
    return path


def workflow(name):
    with open(os.path.join(WORKFLOWS, name + ".json"), "r", encoding="utf-8") as f:
        return json.load(f)


def _nodes(prompt, cls):
    return [(k, v) for k, v in prompt.items() if v.get("class_type") == cls]


def _title(node):
    return str((node.get("_meta") or {}).get("title", ""))


def _set_prefix(prompt, prefix):
    for node in prompt.values():
        if "filename_prefix" in node.get("inputs", {}):
            node["inputs"]["filename_prefix"] = prefix


def _load_images(prompt):
    return sorted(_nodes(prompt, "LoadImage"), key=lambda kv: int(kv[0]) if str(kv[0]).isdigit() else 0)


SAVE_CLASSES = ("Save3DAdvanced", "Save3D", "SaveGLB", "SaveVideo", "SaveWEBM", "SaveAnimatedWEBP", "SaveImage")
VIEW_ORDER = ("front", "left", "back", "right")  # Pixal3D takes the first one given as the front


def _links(node):
    return [v for v in (node.get("inputs") or {}).values() if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str)]


def _prune(prompt):
    """Keeps only what the save step needs, so the workflow's preview-only steps do not run. Returns the save nodes."""
    saves = [k for k, v in prompt.items() if v.get("class_type") in SAVE_CLASSES]
    if not saves:
        raise LocalError("The workflow has no save step.")
    need, todo = set(), list(saves)
    while todo:
        i = todo.pop()
        if i in need or i not in prompt:
            continue
        need.add(i)
        todo.extend(l[0] for l in _links(prompt[i]))
    for k in [k for k in prompt if k not in need]:
        del prompt[k]
    return saves


def _seed(prompt, seed):
    """Every sampler gets a seed from the one given (a random one by default), so a run can be repeated."""
    n = 0
    for key in sorted(prompt, key=lambda k: int(k) if str(k).isdigit() else 0):
        ins = prompt[key].get("inputs", {})
        for name in ("seed", "noise_seed"):
            if isinstance(ins.get(name), int):
                ins[name] = (seed + n) % (2 ** 31)
                n += 1


def _views_prompt(prompt, uploads):
    """Feeds separate view pictures into the four-view workflow where it cuts up its example sheet."""
    cond = next((n for _, n in _nodes(prompt, "Pixal3DMultiViewConditioning")), None)
    if not cond:
        raise LocalError("The four-view workflow has changed: it has no Pixal3D Multi-View Conditioning.")
    for view in VIEW_ORDER:
        link = cond["inputs"].get(view)
        if not isinstance(link, list):
            continue
        if view not in uploads:
            del cond["inputs"][view]  # the prune drops the rest of its chain
            continue
        if str(prompt.get(link[0], {}).get("class_type", "")).startswith("SaveImage"):
            link = cond["inputs"][view] = prompt[link[0]]["inputs"]["images"]  # skip saving the cut-out view
        i = link[0]
        for _ in range(8):  # back along the chain to the crop of the example sheet
            node = prompt.get(i) or {}
            if node.get("class_type") == "ImageCropV2":
                break
            nxt = (node.get("inputs") or {}).get("images") or (node.get("inputs") or {}).get("image")
            if not isinstance(nxt, list):
                break
            i = nxt[0]
        if (prompt.get(i) or {}).get("class_type") != "ImageCropV2":
            raise LocalError(f"The four-view workflow has changed: could not find where the {view} view goes in.")
        prompt[i] = {"class_type": "LoadImage", "inputs": {"image": uploads[view]}, "_meta": {"title": view + " view"}}


def _quality(prompt, a):
    """Texture size and how many triangles the model keeps (the workflow's own 4096 and 700,000 are more than a game needs)."""
    try:
        tex = int(a.get("texture") or 2048)
        faces = int(a.get("faces") or 200000)
    except (TypeError, ValueError):
        tex, faces = 2048, 200000
    tex = 1024 if tex <= 1024 else 2048 if tex <= 2048 else 4096
    faces = max(5000, min(1000000, faces))
    for node in prompt.values():
        if node.get("class_type") == "PrimitiveInt" and "texture" in _title(node).lower():
            node["inputs"]["value"] = tex
        elif node.get("class_type") == "DecimateMesh":
            node["inputs"]["target_face_count"] = faces
    return tex, faces


# ---------------------------------------------------------------- jobs
def _int(v, default):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def generate(job, a, inbox, set_):
    """One picture (or several views of one thing) in, a textured GLB out."""
    engine = a.get("engine") or "pixal3d"
    name = str(a.get("name") or "model")
    views = a.get("views") if isinstance(a.get("views"), dict) else {}
    views = {k: views[k] for k in VIEW_ORDER if views.get(k)}
    use_views = engine == "pixal3d" and len(views) >= 2
    key = "views" if use_views else engine
    if not has(key):
        raise LocalError(f"{NAMES[key]} is not installed yet. Ask Claude in chat to set up the free engines.")
    ensure_comfy(job, set_)
    if use_views:
        prompt = workflow("pixal3d_views")
        uploads = {}
        for n, (k, v) in enumerate(views.items()):
            set_(step=f"Sending the {k} view", progress=2 + n)
            uploads[k] = comfy_upload(v)
        _views_prompt(prompt, uploads)
    else:
        images = a.get("images") or ([views.get("front") or next(iter(views.values()))] if views else [])
        if not images:
            raise LocalError("No picture to make a model from.")
        prompt = workflow("pixal3d_trellis")
        loads = _load_images(prompt)
        if not loads:
            raise LocalError("The workflow has no picture input.")
        set_(step="Sending the picture", progress=4)
        loads[0][1]["inputs"]["image"] = comfy_upload(images[0])
        for _, node in _nodes(prompt, "PrimitiveBoolean"):
            if "trellis" in _title(node).lower():
                node["inputs"]["value"] = engine == "trellis"
    tex, faces = _quality(prompt, a)
    seed = _int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    _seed(prompt, seed)
    _set_prefix(prompt, "3dstudio/" + re.sub(r"[^A-Za-z0-9_-]+", "_", name)[:40])
    saves = _prune(prompt)
    out = comfy_run(job, set_, prompt, f"Making the model with {NAMES[key]}", 8, 95, expect=45)
    files = [f for f in _output_files({k: v for k, v in out.items() if k in saves}) if f[0].lower().endswith((".glb", ".gltf"))]
    if not files:
        raise LocalError("ComfyUI finished but saved no model.")
    set_(step="Bringing the model in", progress=97)
    path = comfy_fetch(files[-1], inbox, name)
    return {"path": path, "file": os.path.basename(path), "engine": "pixal3d" if use_views else engine,
            "views": list(views) if use_views else None, "seed": seed, "texture": tex, "faces": faces}


# The MLX pipeline prints these as it goes; each stands for a step of the studio's job.
MLX_STEPS = (("=== Multi-view mode", "Preparing the views", 4),
             ("=== MoGe-2 Camera Estimation", "Estimating the camera", 6),
             ("=== Loading DINOv3 backbone", "Reading the picture", 12),
             ("=== Stage 1: Sparse Structure", "Sampling the structure", 22),
             ("=== Stage 2a", "Sampling the shape (coarse)", 38),
             ("=== Stage 2b", "Upsampling the shape", 46),
             ("=== Stage 2c", "Sampling the shape (fine)", 54),
             ("=== Stage 3: Decode Shape", "Decoding the shape", 62),
             ("=== Mesh Extraction", "Extracting the mesh", 68),
             ("=== Stage 4: Texture", "Sampling the texture", 74),
             ("=== Stage 5: Texture Decode", "Decoding the texture", 82),
             ("=== Stage 6: Texture Bake", "Baking the texture", 88),
             ("  Saved:", "Saving the model", 96))


# The four-view camera rig the MLX pipeline's multi-view mode expects (upstream
# Pixal3D's shipped example rig): cameras orbit at eye level 90 degrees apart,
# 20 degrees FOV, distance 3.119, Z-up world, camera looks at the origin. The
# studio's slots map onto it front/left/back/right; "left" is the view showing
# the character's own left side (the camera in world +X, since the front camera
# sits in -Y and the character faces it).
MLX_FOV = 0.3490658503988659
MLX_RIG = {
    "front": [[1.0, 0.0, 0.0, 0.0], [0.0, 0.0, -1.0, -3.1192049980163574], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
    "left": [[0.0, 0.0, 1.0, 3.1192049980163574], [1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
    "back": [[-1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0, 3.1192049980163574], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
    "right": [[0.0, 0.0, -1.0, -3.1192049980163574], [-1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 0.0, 1.0]],
}


def _mlx_views_dir(job, views):
    """Writes the four-view input the MLX pipeline's --views-dir mode reads:
    one transforms.json with the rig's cameras plus the pictures as views."""
    work = os.path.join(os.path.dirname(SETTINGS), "cache", "mv-" + job["id"][:8])
    os.makedirs(work, exist_ok=True)
    frames = []
    for i, (slot, path) in enumerate(views.items()):
        ext = os.path.splitext(path)[1].lower() or ".png"
        dst = os.path.join(work, f"view{i:02d}{ext}")
        shutil.copyfile(path, dst)
        frames.append({"file_path": os.path.basename(dst), "name": slot,
                       "transform_matrix": MLX_RIG.get(slot, MLX_RIG["front"])})
    with open(os.path.join(work, "transforms.json"), "w", encoding="utf-8") as f:
        json.dump({"camera_angle_x": MLX_FOV, "mesh_scale": 1.0, "frames": frames}, f, indent=1)
    return work


def mlx_generate(job, a, inbox, set_):
    """One picture in (or four views of one thing), a textured GLB out
    (Pixal3D's MLX build, on Apple Silicon)."""
    ready = mlx_ready()
    if not ready["ready"]:
        raise LocalError(f"{NAMES[MLX_KEY]} is not ready yet (missing: {', '.join(ready['missing'])}). "
                         "Ask Claude in chat to set it up.")
    views = a.get("views") if isinstance(a.get("views"), dict) else {}
    views = {k: views[k] for k in VIEW_ORDER if views.get(k)}
    use_views = len(views) >= 2
    if use_views:
        inputs = ["--views-dir", _mlx_views_dir(job, views)]
    else:
        image = views.get("front")
        if not image:
            images = a.get("images") or []
            image = images[0] if images else None
            if views and not image:  # a view other than the front was given
                image = next(iter(views.values()), None)
        if not image or not os.path.isfile(image):
            raise LocalError("No picture to make a model from.")
        inputs = ["--image", os.path.abspath(image)]
    try:
        tex = int(a.get("texture") or 2048)
    except (TypeError, ValueError):
        tex = 2048
    tex = 1024 if tex <= 1024 else 2048 if tex <= 2048 else 4096
    try:
        faces = max(5000, min(1000000, int(a.get("faces") or 200000)))
    except (TypeError, ValueError):
        faces = 200000
    seed = _int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    name = str(a.get("name") or "model")
    stem = re.sub(r"[^A-Za-z0-9 _()-]+", "_", name).strip()[:80] or "model"
    out = os.path.join(inbox, stem + ".glb")
    n = 2
    while os.path.exists(out):
        out = os.path.join(inbox, f"{stem} ({n}).glb")
        n += 1
    cmd = [sys.executable, os.path.join(ready["dir"], "scripts", "pixal3d.py"),
           *inputs, "--out", out, "--texture-size", str(tex),
           "--target-faces", str(faces), "--seed", str(seed), "--no-preview"]
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    logpath = os.path.join(os.path.dirname(SETTINGS), "pixal3d-mlx.log")
    set_(step="Starting Pixal3D (MLX)", progress=2)
    code, start = None, time.time()
    with open(logpath, "w", encoding="utf-8") as log:
        proc = subprocess.Popen(cmd, cwd=ready["dir"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, text=True, bufsize=1, env=env)
        step = "Starting Pixal3D (MLX)"
        prognow = 4
        try:
            for line in proc.stdout:
                log.write(line)
                log.flush()
                for head, text, prog in MLX_STEPS:  # the steps only ever move forward
                    if line.startswith(head) and prog > 2:
                        step, prognow = text, prog
                        break
                el = time.time() - start
                set_(step=f"{step} ({int(el // 60)}:{int(el % 60):02d})", progress=prognow)
                if job.get("cancel"):
                    raise LocalError("Stopped.")
            code = proc.wait()
        finally:
            if proc.poll() is None:
                _kill(proc)
    if job.get("cancel"):
        raise LocalError("Stopped.")
    if code != 0 or not os.path.exists(out):
        raise LocalError("The MLX model engine could not make this model:\n" + _log_tail(logpath, 8))
    return {"path": out, "file": os.path.basename(out), "engine": MLX_KEY, "seed": seed, "texture": tex,
            "faces": faces, "views": list(views) if views else None, "seconds": round(time.time() - start, 1)}


def video(job, a, inbox, set_):
    """One picture in, a short video out, for an effect flipbook (Wan 2.2 starts from the picture)."""
    if not has("video"):
        raise LocalError("Wan 2.2 is not installed yet. Ask Claude in chat to set up the free engines.")
    image = a.get("image")
    if not image:
        raise LocalError("No picture to animate.")
    ensure_comfy(job, set_)
    prompt = workflow("wan22_i2v")
    lat = next((n for _, n in _nodes(prompt, "Wan22ImageToVideoLatent")), None)
    if not lat:
        raise LocalError("The effects video workflow has changed: it has no Wan22ImageToVideoLatent.")
    set_(step="Sending the picture", progress=3)
    prompt["9001"] = {"class_type": "LoadImage", "inputs": {"image": comfy_upload(image)}, "_meta": {"title": "Start picture"}}
    lat["inputs"]["start_image"] = ["9001", 0]
    frames = max(17, min(121, (_int(a.get("frames"), 49) - 1) // 4 * 4 + 1))  # Wan wants 4n+1 frames
    size = max(320, min(1280, _int(a.get("size"), 704) // 32 * 32))
    lat["inputs"].update(length=frames, width=size, height=size)
    text = str(a.get("prompt") or "").strip() or "a burst of magic fire swirls out and fades away, game VFX"
    for _, node in _nodes(prompt, "CLIPTextEncode"):
        if "negative" not in _title(node).lower():
            node["inputs"]["text"] = text + ". Pure black background, the effect stays centered, the camera does not move."
            break
    seed = _int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    _seed(prompt, seed)
    _set_prefix(prompt, "3dstudio/fx")
    saves = _prune(prompt)
    out = comfy_run(job, set_, prompt, "Making the moving picture with Wan 2.2", 5, 95, expect=35)
    files = [f for f in _output_files({k: v for k, v in out.items() if k in saves})
             if f[0].lower().endswith((".mp4", ".webm", ".webp", ".mov"))]
    if not files:
        raise LocalError("ComfyUI finished but saved no video.")
    set_(step="Bringing the video in", progress=97)
    path = comfy_fetch(files[-1], inbox, str(a.get("name") or "effect"))
    return {"path": path, "file": os.path.basename(path), "frames": frames, "size": size, "seed": seed}


def rig(job, a, inbox, set_):
    """A model in, the same model with bones and skin weights out (SkinTokens)."""
    if not has("skintokens"):
        raise LocalError("SkinTokens is not installed yet. Ask Claude in chat to set up the free engines.")
    src = a.get("path")
    if not src or not os.path.isfile(src):
        raise LocalError("Nothing to rig: no model file.")
    name = str(a.get("name") or "model")
    stem = re.sub(r"[^A-Za-z0-9 _()-]+", "_", name + " rigged").strip()[:80]
    out = os.path.join(inbox, stem + ".glb")
    n = 2
    while os.path.exists(out):
        out = os.path.join(inbox, f"{stem} ({n}).glb")
        n += 1
    st = _p("SkinTokens")
    set_(step="Freeing the graphics card", progress=2)
    comfy_free()
    cmd = [_rig_python(), "demo.py", "--input", os.path.abspath(src), "--output", out, "--use_transfer", "--use_postprocess"]
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    set_(step="Loading SkinTokens", progress=3)
    logpath = _p("skintokens.log")
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
    with open(logpath, "wb") as log:
        proc = subprocess.Popen(cmd, cwd=st, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env,
                                creationflags=flags)
        start, step = time.time(), "Loading SkinTokens"
        while proc.poll() is None:
            if job.get("cancel"):
                _kill(proc)
                raise LocalError("Stopped.")
            el = time.time() - start
            if el > 1800:
                _kill(proc)
                raise LocalError("SkinTokens took longer than 30 minutes.")
            if step == "Loading SkinTokens" and re.search(r"bpy_server|it/s|s/it", _log_tail(logpath, 3)):
                step = "Adding bones"  # only ever moves forward
            set_(step=f"{step} ({int(el // 60)}:{int(el % 60):02d})", progress=round(5 + 90 * (1 - pow(2.71828, -el * 2.3 / 75))))
            time.sleep(1.5)
    if proc.returncode != 0 or not os.path.exists(out):
        raise LocalError("SkinTokens could not rig this model:\n" + _log_tail(logpath, 8))
    set_(step="Naming the bones", progress=97)
    try:
        named = name_humanoid(out)
    except Exception:  # the rig is still good; its bones just keep their numbers
        named = 0
    carry_ai_label(src, out, "SkinTokens")
    return {"path": out, "file": os.path.basename(out), "rig_type": "skintokens" if named else "skintokens-other", "humanoid": named}


# ---------------------------------------------------------------- the AI label
# Tripo's terms forbid removing the label that marks its models as AI-made. A GLB made from a labelled
# one (the bones step) says so too: "Tripo, then SkinTokens (...)". The studio page does the same on export.
def ai_label(doc):
    """The AI service a glTF document says made it ("Tripo"), or None."""
    asset = doc.get("asset") if isinstance(doc.get("asset"), dict) else {}
    extras = asset.get("extras") if isinstance(asset.get("extras"), dict) else {}
    if extras.get("ai_generated") and isinstance(extras.get("ai_source"), str) and extras["ai_source"]:
        return extras["ai_source"]
    names = [str(x.get("name", "")) for k in ("nodes", "meshes", "materials") for x in doc.get(k, []) if isinstance(x, dict)]
    return "Tripo" if any(re.search(r"tripo(?![a-z])", t, re.I) for t in [str(asset.get("generator", ""))] + names) else None


def carry_ai_label(src, out, step):
    try:
        if not src.lower().endswith(".glb"):
            return
        label = ai_label(_read_glb(src)[0])
        if not label:
            return
        doc, rest = _read_glb(out)
        asset = doc.setdefault("asset", {"version": "2.0"})
        asset["generator"] = f"{label}, then {step} ({asset.get('generator') or 'no generator named'})"
        extras = asset.get("extras") if isinstance(asset.get("extras"), dict) else {}
        asset["extras"] = {**extras, "ai_generated": True, "ai_source": label}
        _write_glb(out, doc, rest)
    except Exception:  # the rigged model is still good
        pass


# ---------------------------------------------------------------- bone names
# SkinTokens numbers its bones (bone_0, bone_1, ...). For a body with two arms and two legs,
# name the main ones the way Mixamo does, so Mixamo animations and game engines know them.
def _read_glb(path):
    import struct
    with open(path, "rb") as f:
        b = f.read()
    if b[:4] != b"glTF":
        raise ValueError("not a GLB file")
    chunks, off = [], 12
    while off + 8 <= len(b):
        n, kind = struct.unpack("<II", b[off:off + 8])
        chunks.append([kind, b[off + 8:off + 8 + n]])
        off += 8 + n
    return json.loads(chunks[0][1]), chunks[1:]


def _write_glb(path, doc, rest):
    import struct
    js = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    js += b" " * (-len(js) % 4)
    parts = [struct.pack("<II", len(js), 0x4E4F534A), js]
    for kind, data in rest:
        data = data + b"\0" * (-len(data) % 4)
        parts += [struct.pack("<II", len(data), kind), data]
    body = b"".join(parts)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + len(body)) + body)
    os.replace(tmp, path)


def _local_matrix(n):
    if "matrix" in n:
        m = n["matrix"]
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    x, y, z, w = n.get("rotation", [0, 0, 0, 1])
    sx, sy, sz = n.get("scale", [1, 1, 1])
    tx, ty, tz = n.get("translation", [0, 0, 0])
    return [[(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y - w * z) * sy, 2 * (x * z + w * y) * sz, tx],
            [2 * (x * y + w * z) * sx, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z - w * x) * sz, ty],
            [2 * (x * z - w * y) * sx, 2 * (y * z + w * x) * sy, (1 - 2 * (x * x + y * y)) * sz, tz],
            [0, 0, 0, 1]]


def _mul(a, b):
    return [[sum(a[r][k] * b[k][c] for k in range(4)) for c in range(4)] for r in range(4)]


def name_humanoid(path):
    """Gives the main bones of a two-armed, two-legged skeleton Mixamo's names. Returns how many it named (0: left as is)."""
    doc, rest = _read_glb(path)
    nodes, skins = doc.get("nodes") or [], doc.get("skins") or []
    if not skins:
        return 0
    joints = list(dict.fromkeys(j for s in skins for j in s.get("joints", [])))
    jset = set(joints)
    parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
    world = {}

    def walk(i, m):
        world[i] = _mul(m, _local_matrix(nodes[i]))
        for c in nodes[i].get("children", []):
            walk(c, world[i])

    eye = [[1 if r == c else 0 for c in range(4)] for r in range(4)]
    for i in range(len(nodes)):
        if i not in parent:
            walk(i, eye)
    P = {j: (world[j][0][3], world[j][1][3], world[j][2][3]) for j in joints if j in world}
    if len(P) != len(joints):
        return 0
    kids = {j: [c for c in nodes[j].get("children", []) if c in jset] for j in joints}
    below = {}

    def sub(j):  # the joint and everything under it
        if j not in below:
            below[j] = [j] + [d for c in kids[j] for d in sub(c)]
        return below[j]

    ys = [p[1] for p in P.values()]
    floor, height = min(ys), max(ys) - min(ys)
    if height <= 0:
        return 0
    roots = [j for j in joints if parent.get(j) not in jset]
    if len(roots) != 1:
        return 0
    hips = roots[0]
    while len(kids[hips]) == 1:
        hips = kids[hips][0]
    H = P[hips]
    legs = sorted((c for c in kids[hips] if min(P[d][1] for d in sub(c)) < H[1] - 0.25 * height),
                  key=lambda c: min(P[d][1] for d in sub(c)))[:2]
    ups = [c for c in kids[hips] if max(P[d][1] for d in sub(c)) > H[1] + 0.3 * height]
    if len(legs) != 2 or len(ups) != 1 or any(min(P[d][1] for d in sub(c)) > floor + 0.15 * height for c in legs):
        return 0

    def chain(j, score):  # follow the child whose branch scores highest
        out = [j]
        while kids[out[-1]]:
            out.append(max(kids[out[-1]], key=score))
        return out

    low = lambda c: -min(P[d][1] for d in sub(c))
    lchains = [chain(c, low) for c in legs]
    # Which way it faces: toes point forward; without toes, glTF's usual +Z.
    fx = fz = 0.0
    for ch in lchains:
        if len(ch) >= 4:
            fx += P[ch[3]][0] - P[ch[2]][0]
            fz += P[ch[3]][2] - P[ch[2]][2]
    norm = (fx * fx + fz * fz) ** 0.5
    fx, fz = (fx / norm, fz / norm) if norm > 1e-6 else (0.0, 1.0)
    left = (fz, 0.0, -fx)  # up × forward
    side = lambda j, o=H: (P[j][0] - o[0]) * left[0] + (P[j][2] - o[2]) * left[2]
    names = {hips: "Hips"}
    for ch in lchains:
        s = "Left" if side(ch[0]) > 0 else "Right"
        for j, n in zip(ch, ("UpLeg", "Leg", "Foot", "ToeBase")):
            names[j] = s + n
    if len({names[lchains[0][0]][:4], names[lchains[1][0]][:4]}) != 2:
        return 0
    # Up the spine to the joint the arms hang from: two branches that reach far out to opposite sides.
    spine, chest, arms = [ups[0]], None, None
    while True:
        j = spine[-1]
        wide = [c for c in kids[j] if max(abs(side(d, P[j])) for d in sub(c)) > 0.2 * height]
        lefts = [c for c in wide if max(side(d, P[j]) for d in sub(c)) > 0.2 * height]
        rights = [c for c in wide if min(side(d, P[j]) for d in sub(c)) < -0.2 * height]
        if lefts and rights and set(lefts).isdisjoint(rights):
            far = lambda c, sgn: max(sgn * side(d, P[j]) for d in sub(c))
            chest, arms = j, (max(lefts, key=lambda c: far(c, 1)), max(rights, key=lambda c: far(c, -1)))
            break
        upper = [c for c in kids[j] if max(P[d][1] for d in sub(c)) > P[j][1]]
        if not upper or len(spine) > 8:
            return 0
        spine.append(max(upper, key=lambda c: max(P[d][1] for d in sub(c))))
    names[spine[0]] = "Spine"
    if len(spine) >= 3:
        names[spine[1]] = "Spine1"
    names[chest] = "Spine2" if chest != spine[0] else "Spine"
    rest_up = [c for c in kids[chest] if c not in arms and max(P[d][1] for d in sub(c)) > P[chest][1] + 0.05 * height]
    if rest_up:
        neck = chain(max(rest_up, key=lambda c: max(P[d][1] for d in sub(c))), lambda c: max(P[d][1] for d in sub(c)))
        if len(neck) >= 2:
            names[neck[0]], names[neck[1]] = "Neck", "Head"
        else:
            names[neck[0]] = "Head"
    for arm, s in zip(arms, ("Left", "Right")):
        sgn = 1 if s == "Left" else -1
        ch = chain(arm, lambda c, sgn=sgn: max(sgn * side(d, P[chest]) for d in sub(c)))
        hand = next((j for j in ch if len(kids[j]) >= 2), ch[-1])
        k = ch.index(hand)
        if k < 2:
            return 0
        names[hand], names[ch[k - 1]], names[ch[k - 2]] = s + "Hand", s + "ForeArm", s + "Arm"
        if k >= 3:
            names[ch[k - 3]] = s + "Shoulder"
        if len(kids[hand]) == 5:  # thumb sits furthest forward, the little finger furthest back
            fwd = lambda c: (P[c][0] - P[hand][0]) * fx + (P[c][2] - P[hand][2]) * fz
            for c, finger in zip(sorted(kids[hand], key=fwd, reverse=True), ("Thumb", "Index", "Middle", "Ring", "Pinky")):
                for n, j in enumerate(chain(c, lambda x: len(sub(x)))[:3]):
                    names[j] = f"{s}Hand{finger}{n + 1}"
    for j, n in names.items():
        nodes[j]["name"] = n
    _write_glb(path, doc, rest)
    return len(names)


def _kill(proc):
    try:
        if WIN:
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        else:
            proc.kill()
    except OSError:
        pass


def run(fn, job, a, inbox, set_):
    """Runs one local job; jobs wait for each other because they share the graphics card."""
    waited = False
    while not _gpu.acquire(timeout=1):
        if job.get("cancel"):
            raise LocalError("Stopped.")
        if not waited:
            set_(step="Waiting for the job before it", progress=0)
            waited = True
    try:
        return fn(job, a, inbox, set_)
    finally:
        _last_use["t"] = time.time()
        _gpu.release()


def picture(job, a, inbox, set_):
    """Words in, a picture out (FLUX.2 klein, about 10 seconds): for people without Codex or another image tool."""
    if not has("pictures"):
        raise LocalError("The picture maker is not installed yet. Ask Claude in chat to set it up.")
    text = str(a.get("prompt") or "").strip()[:800]
    if not text:
        raise LocalError("Describe the picture first.")
    kind = a.get("kind") if a.get("kind") in PICTURE_STYLE else "character"
    ensure_comfy(job, set_)
    prompt = workflow("flux2_klein_t2i")
    size = max(512, min(1536, _int(a.get("size"), 1024) // 64 * 64))
    for node in prompt.values():
        ct, ins = node.get("class_type"), node.get("inputs", {})
        if ct == "PrimitiveStringMultiline":
            ins["value"] = text + PICTURE_STYLE[kind]
        elif ct == "UNETLoader":
            ins["unet_name"] = "flux-2-klein-4b.safetensors"  # the fast (4-step) model setup_engines.py downloads
        elif ct == "Flux2Scheduler":
            ins["steps"] = 4
        elif ct == "CFGGuider":
            ins["cfg"] = 1
        elif ct == "PrimitiveInt" and _title(node).lower() in ("width", "height"):
            ins["value"] = size
    seed = _int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    _seed(prompt, seed)
    _set_prefix(prompt, "3dstudio/picture")
    saves = _prune(prompt)
    out = comfy_run(job, set_, prompt, "Making the picture with FLUX.2 klein", 5, 95, expect=12)
    files = [f for f in _output_files({k: v for k, v in out.items() if k in saves}) if f[0].lower().endswith(".png")]
    if not files:
        raise LocalError("ComfyUI finished but saved no picture.")
    name = re.sub(r"[^A-Za-z0-9 _-]+", "", text)[:40].strip() or "picture"
    path = comfy_fetch(files[-1], inbox, name)
    return {"path": path, "file": os.path.basename(path), "seed": seed, "kind": kind}


def _gpu_free_mb():
    try:
        r = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"], capture_output=True,
                           text=True, timeout=15, creationflags=subprocess.CREATE_NO_WINDOW if WIN else 0)
        return int(r.stdout.split()[0])
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return 0


def _motion_name(text, name=None):
    """The animation's name: the one given, else the words without "A person", ending on a whole word."""
    words = " ".join(re.sub(r"[^A-Za-z0-9 _-]+", " ", str(name or text)).split())
    if not name:
        words = re.sub(r"^(a|an|the)\s+(person|man|woman|character|figure|guy|someone)\s+", "", words, flags=re.I) or words
    if len(words) > 40:
        cut = words[:41].rsplit(" ", 1)[0] if " " in words[:41] else ""
        words = cut if len(cut) >= 12 else words[:40]
    return words.strip(" _-") or "motion"


def motion(job, a, inbox, set_):
    """Words in, a motion out (NVIDIA Kimodo): a .bvh for the character on screen, up to 10 seconds."""
    if not has("kimodo"):
        raise LocalError("Kimodo is not set up yet. Set it up in the Animate tab (a free download), or ask Claude in chat.")
    if not has("llama"):
        raise LocalError("Kimodo needs Llama 3 to read the words, and Llama 3 is not downloaded yet. It needs your free "
                         "Hugging Face access to Llama 3: ask Claude in chat to finish the Kimodo setup.")
    text = " ".join(str(a.get("text") or "").split()).lstrip("-")[:300]
    if not text:
        raise LocalError('Describe the motion first, for example "a tired zombie walk".')
    try:
        secs = float(a.get("duration") or 5)
    except (TypeError, ValueError):
        secs = 5.0
    secs = round(max(1.0, min(10.0, secs)), 1)
    seed = _int(a.get("seed"), 0) or random.randint(1, 2 ** 31 - 1)
    name = _motion_name(text, a.get("name"))
    out = os.path.join(inbox, name + ".bvh")
    n = 2
    while os.path.exists(out):
        out = os.path.join(inbox, f"{name} ({n}).bvh")
        n += 1
    work = _p("Kimodo", "out")
    os.makedirs(work, exist_ok=True)
    stem = os.path.join(work, uuid.uuid4().hex)

    set_(step="Freeing the graphics card", progress=2)
    comfy_free()
    gpu = _gpu_free_mb() >= KIMODO_GPU_MB
    # Offline: everything is downloaded already, so nothing goes out and no sign-in is needed here.
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8", HF_HUB_CACHE=_hf_cache(), HF_HUB_OFFLINE="1",
               HF_HUB_DISABLE_TELEMETRY="1", LOCAL_CACHE="true", TEXT_ENCODER_MODE="local",
               TEXT_ENCODER_DEVICE="cuda" if gpu else "cpu")
    # --no-postprocess: Kimodo's foot clean-up is a C++ part that needs a compiler to install; Just Add Z runs without it.
    cmd = [_kimodo_python(), "-m", "kimodo.scripts.generate", text, "--model", "Kimodo-SOMA-RP-v1.2",
           "--duration", f"{secs:g}", "--output", stem, "--bvh", "--bvh_standard_tpose", "--no-postprocess", "--seed", str(seed)]
    loading = "Loading Kimodo and Llama 3" + ("" if gpu else " (on the processor: the graphics card is busy)")
    set_(step=loading, progress=4)
    logpath = _p("kimodo.log")
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if WIN else 0
    with open(logpath, "wb") as log:
        proc = subprocess.Popen(cmd, cwd=work, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env,
                                creationflags=flags)
        start = time.time()
        while proc.poll() is None:
            if job.get("cancel"):
                _kill(proc)
                raise LocalError("Stopped.")
            el = time.time() - start
            if el > 1200:
                _kill(proc)
                raise LocalError("Kimodo took longer than 20 minutes.")
            tail = _log_tail(logpath, 4)
            steps = re.findall(r"(\d+)/(\d+) \[", tail)
            if "Saving the" in tail:
                set_(step="Saving the motion", progress=96)
            elif steps:
                i, t = (int(x) for x in steps[-1])
                set_(step="Making the motion", progress=40 + round(55 * i / max(1, t)))
            else:
                set_(step=f"{loading} ({int(el // 60)}:{int(el % 60):02d})", progress=round(4 + 34 * (1 - pow(2.71828, -el / 40))))
            time.sleep(1)
    made = stem + ".bvh"
    if proc.returncode != 0 or not os.path.exists(made):
        raise LocalError("Kimodo could not make this motion:\n" + _log_tail(logpath, 8))
    shutil.move(made, out)
    try:
        os.remove(stem + ".npz")
    except OSError:
        pass
    return {"path": out, "file": os.path.basename(out), "text": text, "seconds": secs, "seed": seed,
            "on": "graphics card" if gpu else "processor"}


RUNNERS = {("generate", "pixal3d"): generate, ("generate", "trellis"): generate, ("generate", MLX_KEY): mlx_generate,
           ("video", "wan"): video, ("rig", "skintokens"): rig, ("picture", "flux"): picture,
           ("motion", "kimodo"): motion}


def runner(kind, engine):
    fn = RUNNERS.get((kind, engine))
    if not fn:
        raise ValueError(f"No local engine '{engine}' for '{kind}'.")
    return fn
