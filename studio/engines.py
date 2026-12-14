"""3D engines for Just Add Z.

Tripo and Meshy (cloud): make a model from one picture or several views, add bones,
and puts preset animations on it. It uses the person's own API key, kept in
settings.json in the studio's data folder (STUDIO_DATA, else next to this
file) and never sent back to the page. Each paid
step is started by a click in the studio (after a price prompt) or by Claude
after the person said yes in chat.

Free engines that run on this PC (Pixal3D, TRELLIS.2, SkinTokens, Wan 2.2)
live in local.py; jobs for them go through the same list, view and cancel.

Python standard library only. STUDIO_TRIPO_BASE points it at a test server.
"""
import base64
import json
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

import local

ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION = "0.5.0"
SETTINGS = os.path.join(os.path.abspath(os.environ.get("STUDIO_DATA") or ROOT), "settings.json")
DEFAULT_BASE = "https://openapi.tripo3d.ai/v3"
TRIPO = os.environ.get("STUDIO_TRIPO_BASE", DEFAULT_BASE).rstrip("/")
MESHY = "https://api.meshy.ai/openapi/v2"
MESHY_AGENT = "just-add-z/" + VERSION
MESHY_MODELS = {"ai_model": "latest", "texture_model": "meshy-7"}
MESHY_PRICES = {"generate": 30, "rig": 5, "animation": 3}
MESHY_PRESETS = {"idle": 0, "walk": 1, "run": 14, "slash": 97}
CLOUD = {"tripo": "Tripo", "meshy": "Meshy"}
GEN_MODEL = "v3.1-20260211"
RIG_MODEL = "v3.0-20260909"
# US dollars per task with standard texture, from developers.tripo3d.ai/en/pricing (read 2026-11-30).
PRICES = {"generate": 0.30, "rig": 0.25, "animation": 0.10}
BIPED = ["idle", "walk", "run", "jump", "slash", "shoot", "hurt", "fall", "turn", "climb", "dive"]
ALIASES = {"attack": "slash", "sword": "slash", "melee": "slash", "hit": "hurt", "damage": "hurt", "death": "fall",
           "die": "fall", "dying": "fall", "walking": "walk", "running": "run", "jumping": "jump", "cast": "shoot",
           "spell": "shoot", "bow": "shoot", "fire": "shoot", "stand": "idle", "breathe": "idle", "swim": "dive"}
LOCAL = {"pixal3d", "trellis", "skintokens", "wan", "flux", "kimodo"}
OTHER_RIGS = {"quadruped": "preset:quadruped:walk", "hexapod": "preset:hexapod:walk", "octopod": "preset:octopod:walk",
              "serpentine": "preset:serpentine:march", "aquatic": "preset:aquatic:march"}

lock = threading.Lock()
jobs = {}


class EngineError(Exception):
    pass


# ---------------------------------------------------------------- settings
def load_settings():
    try:
        with open(SETTINGS, "r", encoding="utf-8") as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(d):
    tmp = SETTINGS + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=1)
    os.replace(tmp, SETTINGS)


def cloud_key(engine):
    return (load_settings().get(engine + "_key") or os.environ.get(engine.upper() + "_API_KEY") or "").strip()


def set_key(value, engine="tripo"):
    if engine not in CLOUD:
        raise ValueError("API key engine: tripo or meshy.")
    value = str(value or "").strip()
    d = load_settings()
    if not value:
        d.pop(engine + "_key", None)
    else:
        if len(value) < 12 or len(value) > 300 or re.search(r"\s", value):
            raise ValueError(f"That does not look like a {CLOUD[engine]} API key.")
        d[engine + "_key"] = value
    save_settings(d)
    return status()


def status():
    def key_status(engine, prices, presets):
        k = cloud_key(engine)
        return {"key": bool(k), "hint": ("…" + k[-4:]) if k else None, "prices": prices, "presets": presets}

    return {
        "tripo": {**key_status("tripo", PRICES, BIPED), "test": TRIPO != DEFAULT_BASE},
        "meshy": key_status("meshy", MESHY_PRICES, list(MESHY_PRESETS)),
        "local": local.status(),
    }


def estimate(models=1, rig=True, animations=0):
    total = models * PRICES["generate"] + (models * PRICES["rig"] if rig else 0) + models * animations * PRICES["animation"]
    return round(total, 2)


# ---------------------------------------------------------------- Tripo calls
def _call(method, path, body=None, raw=None, ctype=None, timeout=90):
    k = cloud_key("tripo")
    if not k:
        raise EngineError("No Tripo API key yet. Add yours in Just Add Z: Model tab, engine Tripo.")
    headers = {"Authorization": "Bearer " + k, "Accept": "application/json"}
    data = None
    if raw is not None:
        data, headers["Content-Type"] = raw, ctype
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode("utf-8"), "application/json"
    req = urllib.request.Request(TRIPO + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            j = json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read() or b"{}")
        except ValueError:
            j = {}
        msg = j.get("message") or j.get("error") or f"HTTP {e.code}"
        if e.code == 401:
            msg = "it did not accept the API key (401). Check the key in Just Add Z."
        elif e.code in (402, 403) and "credit" in str(msg).lower() or j.get("code") == 2010:
            msg = "there is not enough credit. Top up at developers.tripo3d.ai."
        elif e.code == 429:
            msg = "too many requests right now (429). Wait a minute and try again."
        raise EngineError(f"Tripo: {msg}")
    except urllib.error.URLError as e:
        raise EngineError(f"Could not reach Tripo ({e.reason}). Check the internet connection.")
    if not isinstance(j, dict):
        raise EngineError("Tripo sent an answer Just Add Z does not understand.")
    if j.get("code", 0) != 0:
        raise EngineError(f"Tripo: {j.get('message') or 'error ' + str(j.get('code'))}")
    return j.get("data") or {}


def _upload(path):
    if not os.path.isfile(path):
        raise EngineError("File not found: " + path)
    name = os.path.basename(path)
    ext = os.path.splitext(name)[1].lower()
    ctype = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
             ".glb": "model/gltf-binary"}.get(ext, "application/octet-stream")
    if os.path.getsize(path) > (20 if ctype.startswith("image/") else 150) * 1024 * 1024:
        raise EngineError(f"{name} is too large for Tripo (pictures up to 20 MB, models up to 150 MB).")
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", name) or "file" + ext
    boundary = "----studio" + uuid.uuid4().hex
    with open(path, "rb") as f:
        blob = f.read()
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{ascii_name}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n").encode("utf-8") + blob + f"\r\n--{boundary}--\r\n".encode("utf-8")
    d = _call("POST", "/files", raw=body, ctype="multipart/form-data; boundary=" + boundary, timeout=240)
    token = d.get("file_token")
    if not token:
        raise EngineError("Tripo: the upload gave no file token.")
    return token


def _create(path, body):
    d = _call("POST", path, body)
    tid = d.get("task_id")
    if not tid:
        raise EngineError("Tripo: no task id came back.")
    return tid


def _set(job, **kw):
    with lock:
        job.update(kw)


def _wait(job, tid, step, lo, hi, limit=1500):
    start = time.time()
    while True:
        if job.get("cancel"):
            raise EngineError("Stopped.")
        d = _call("GET", "/tasks/" + urllib.parse.quote(tid))
        st = d.get("status")
        prog = max(0, min(100, int(d.get("progress") or 0)))
        _set(job, step=step, progress=round(lo + (hi - lo) * prog / 100))
        if st == "success":
            with lock:
                job["credits"] = round(job["credits"] + float(d.get("credits_consumed") or 0), 2)
            return d.get("output") or {}
        if st in ("failed", "cancelled", "banned", "expired"):
            why = d.get("error_message")
            raise EngineError(f"Tripo: {step.lower()} {st}" + (f": {why}" if why else "."))
        if time.time() - start > limit:
            raise EngineError("Tripo took longer than 25 minutes. Try again later.")
        time.sleep(2.5)


def _download(url, folder, stem, engine="tripo"):
    local_test = engine == "tripo" and TRIPO.startswith("http://127.0.0.1") and str(url).startswith("http://127.0.0.1")
    if not isinstance(url, str) or not (url.startswith("https://") or local_test):
        raise EngineError(f"{CLOUD[engine]} returned no model to download.")
    ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower()
    ext = ext if ext in (".glb", ".fbx", ".gltf") else ".glb"
    stem = re.sub(r"[^A-Za-z0-9 _()-]+", "_", stem).strip()[:80] or "model"
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, stem + ext)
    n = 2
    while os.path.exists(path):
        path = os.path.join(folder, f"{stem} ({n}){ext}")
        n += 1
    req = urllib.request.Request(url, headers={"User-Agent": MESHY_AGENT if engine == "meshy" else "3DStudio"})
    with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f)
    return path


def balance(engine="tripo"):
    if engine == "meshy":
        d, _ = _meshy_call("GET", "/balance")
        return {"balance": d.get("balance"), "currency": "credits"}
    if engine != "tripo":
        raise EngineError("Balance engine: tripo or meshy.")
    d = _call("GET", "/account/balance")
    return {"balance": d.get("balance"), "amount": d.get("balance_amount"), "currency": d.get("currency", "USD")}


# ---------------------------------------------------------------- jobs
def _generate(job, a, inbox):
    name = str(a.get("name") or "model")
    views = a.get("views") if isinstance(a.get("views"), dict) else None
    if views:
        views = {k: v for k, v in views.items() if k in ("front", "left", "back", "right") and v}
        if "front" not in views or len(views) < 2:
            raise EngineError("Several views need at least the front and one more.")
        inputs = []
        for i, (k, v) in enumerate(views.items()):
            _set(job, step=f"Sending the {k} view", progress=1 + i)
            inputs.append({k: _upload(v)})
        tid = _create("/generation/multiview-to-model", {"inputs": inputs, "model": GEN_MODEL, "texture": True, "pbr": True})
    else:
        images = a.get("images") or []
        if not images:
            raise EngineError("No picture to make a model from.")
        _set(job, step="Sending the picture", progress=2)
        tid = _create("/generation/image-to-model", {"input": _upload(images[0]), "model": GEN_MODEL, "texture": True, "pbr": True})
    out = _wait(job, tid, "Making the model", 5, 92)
    url = out.get("model_url") or out.get("pbr_model_url") or out.get("model")
    _set(job, step="Downloading the model", progress=95)
    path = _download(url, inbox, name)
    return {"path": path, "file": os.path.basename(path), "task_id": tid}


def _rig(job, a, inbox):
    name = str(a.get("name") or "model")
    source = a.get("task_id")
    if not source:
        if not a.get("path"):
            raise EngineError("Nothing to rig: no model.")
        _set(job, step="Sending the model", progress=2)
        source = _upload(a["path"])
    check = _create("/animations/rig-check", {"input": source})
    out = _wait(job, check, "Checking the shape", 4, 15)
    if out.get("riggable") is False:
        raise EngineError("Tripo says this model cannot be rigged.")
    rig_type = out.get("rig_type") or "biped"
    body = {"input": source, "model": RIG_MODEL, "rig_type": rig_type, "out_format": "glb"}
    if rig_type == "biped":
        body["spec"] = "mixamo"  # Mixamo bone names, so Mixamo animations fit it too
    tid = _create("/animations/rig", body)
    out = _wait(job, tid, "Adding bones", 16, 92)
    _set(job, step="Downloading the rigged model", progress=95)
    path = _download(out.get("model_url"), inbox, name + " rigged")
    return {"path": path, "file": os.path.basename(path), "task_id": tid, "rig_type": rig_type}


def preset_names(names, rig_type="biped"):
    if rig_type != "biped":
        return [OTHER_RIGS[rig_type]] if rig_type in OTHER_RIGS else []
    out = []
    for n in names or []:
        k = re.sub(r"[^a-z]", "", str(n).lower().replace("preset:", ""))
        k = ALIASES.get(k, k)
        if k in BIPED and k not in out:
            out.append(k)
    return out


def _animate(job, a, inbox):
    rig = a.get("rig_task_id")
    if not rig:
        raise EngineError("Tripo animations need a model rigged by Tripo.")
    rig_type = a.get("rig_type") or "biped"
    names = preset_names(a.get("animations"), rig_type)
    if not names:
        raise EngineError("No animation Tripo knows. Choose from: " + ", ".join(BIPED))
    name = str(a.get("name") or "model")
    results = []
    chunks = [names[i:i + 5] for i in range(0, len(names), 5)]
    for ci, chunk in enumerate(chunks):
        presets = chunk if rig_type != "biped" else ["preset:" + n for n in chunk]
        body = {"input": rig, "out_format": "glb", "animate_in_place": bool(a.get("in_place", True))}
        if len(presets) == 1:
            body["animation"] = presets[0]
        else:
            body["animations"] = presets
        tid = _create("/animations/retarget", body)
        lo = 2 + 95 * ci / len(chunks)
        out = _wait(job, tid, "Animating: " + ", ".join(chunk), lo, lo + 90 / len(chunks))
        path = _download(out.get("model_url"), inbox, f"{name} {' '.join(chunk)}")
        results.append({"path": path, "file": os.path.basename(path), "names": chunk, "task_id": tid})
    return {"files": results}


# ---------------------------------------------------------------- Meshy calls
def _meshy_call(method, path, body=None, base=MESHY):
    key = cloud_key("meshy")
    if not key:
        raise EngineError("No Meshy API key yet. Add yours in Just Add Z: Model tab, engine Meshy.")
    headers = {"Authorization": "Bearer " + key, "Accept": "application/json", "User-Agent": MESHY_AGENT}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=240) as r:
            result = json.load(r)
            retry = r.headers.get("Retry-After", "5")
    except urllib.error.HTTPError as e:
        try:
            err = json.load(e)
        except ValueError:
            err = {}
        msg = (err.get("message") if isinstance(err, dict) else None) or f"HTTP {e.code}"
        if e.code == 401:
            msg = "it did not accept the API key (401). Check the key in Just Add Z."
        elif e.code == 402:
            msg = "there is not enough credit. Check your balance at meshy.ai/developers."
        raise EngineError("Meshy: " + str(msg).replace(key, "[hidden]"))
    except urllib.error.URLError as e:
        raise EngineError(f"Could not reach Meshy ({e.reason}). Check the internet connection.")
    except ValueError:
        raise EngineError("Meshy sent an answer Just Add Z does not understand.")
    if not isinstance(result, dict):
        raise EngineError("Meshy sent an answer Just Add Z does not understand.")
    return result, int(retry) if retry.isdecimal() else 5


def _meshy_task(job, endpoint, body, step, lo=5, hi=92):
    if job.get("cancel"):
        raise EngineError("Stopped.")
    task, retry = _meshy_call("POST", endpoint, body)
    tid = task.get("id")
    if not tid:
        raise EngineError("Meshy: no task id came back.")
    deadline = time.monotonic() + 1500
    while True:
        if job.get("cancel"):
            raise EngineError("Stopped locally. A submitted Meshy task may still use credits.")
        prog = max(0, min(100, int(task.get("progress") or 0)))
        _set(job, step=step, progress=round(lo + (hi - lo) * prog / 100))
        state = task.get("status")
        if state == "SUCCEEDED":
            with lock:
                job["credits"] += task.get("consumed_credits") or 0
            return tid, task.get("output") or {}
        if state not in ("PENDING", "IN_PROGRESS"):
            why = (task.get("task_error") or {}).get("message") or state or "no status"
            raise EngineError(f"Meshy: {why}")
        wait_until = time.monotonic() + max(1, retry)
        while time.monotonic() < wait_until:
            if job.get("cancel"):
                raise EngineError("Stopped locally. A submitted Meshy task may still use credits.")
            if time.monotonic() >= deadline:
                raise EngineError("Meshy took longer than 25 minutes. Check the task on Meshy before retrying.")
            time.sleep(min(1, max(0, wait_until - time.monotonic())))
        task, retry = _meshy_call("GET", "/tasks/" + urllib.parse.quote(tid, safe=""))


def _meshy_data_uri(path, model=False):
    mime = ({".glb": "model/gltf-binary"} if model else
            {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"})
    ctype = mime.get(os.path.splitext(path)[1].lower())
    if not ctype:
        raise EngineError("Meshy needs a GLB model." if model else "Meshy needs a PNG, JPEG or WebP picture.")
    limit = 100 if model else 20
    with open(path, "rb") as f:
        data = f.read(limit * 1024 * 1024 + 1)
    if len(data) > limit * 1024 * 1024:
        raise EngineError(f"{os.path.basename(path)} is too large for Meshy (up to {limit} MB).")
    return "data:" + ctype + ";base64," + base64.b64encode(data).decode("ascii")


def _meshy_generate(job, a, inbox):
    name = str(a.get("name") or "model")
    views = a.get("views") if isinstance(a.get("views"), dict) else None
    body = {**MESHY_MODELS, "should_texture": True, "enable_pbr": True,
            "should_remesh": True, "target_polycount": 100000, "target_formats": ["glb"]}
    if views:
        pictures = [views[k] for k in ("front", "left", "back", "right") if views.get(k)]
        if not views.get("front") or len(pictures) < 2:
            raise EngineError("Several views need at least the front and one more.")
        endpoint, field, value = "/multi-image-to-3d", "image_urls", [_meshy_data_uri(p) for p in pictures]
    else:
        images = a.get("images") or []
        if not images:
            raise EngineError("No picture to make a model from.")
        endpoint, field, value = "/image-to-3d", "image_url", _meshy_data_uri(images[0])
    tid, out = _meshy_task(job, endpoint, {**body, field: value}, "Making the model")
    _set(job, step="Downloading the model", progress=95)
    path = _download((out.get("model_urls") or {}).get("glb"), inbox, name, "meshy")
    return {"path": path, "file": os.path.basename(path), "task_id": tid}


def _meshy_rig(job, a, inbox):
    name = str(a.get("name") or "model")
    if a.get("task_id"):
        body = {"input_task_id": a["task_id"]}
    elif a.get("path"):
        body = {"model_url": _meshy_data_uri(a["path"], model=True)}
    else:
        raise EngineError("Nothing to rig: no model.")
    tid, out = _meshy_task(job, "/rigging", {**body, "animation_type": "biped"}, "Adding bones")
    _set(job, step="Downloading the rigged model", progress=95)
    path = _download(out.get("rigged_character_glb_url"), inbox, name + " rigged", "meshy")
    return {"path": path, "file": os.path.basename(path), "task_id": tid, "rig_type": "biped"}


def _meshy_animate(job, a, inbox):
    rig = a.get("rig_task_id")
    if not rig:
        raise EngineError("Meshy animations need a model rigged by Meshy.")
    names = [n for n in preset_names(a.get("animations")) if n in MESHY_PRESETS]
    if not names:
        raise EngineError("No animation Meshy knows. Choose from: " + ", ".join(MESHY_PRESETS))
    name = str(a.get("name") or "model")
    body = {"rig_task_id": rig, "action_ids": [MESHY_PRESETS[n] for n in names]}
    tid, out = _meshy_task(job, "/animations", body, "Animating: " + ", ".join(names))
    _set(job, step="Downloading animations", progress=95)
    path = _download(out.get("animation_glb_url"), inbox, f"{name} {' '.join(names)}", "meshy")
    return {"files": [{"path": path, "file": os.path.basename(path), "names": names, "task_id": tid}]}


def _run(job, kind, a, inbox, local_fn=None):
    try:
        if local_fn:
            result = local.run(local_fn, job, a, inbox, lambda **kw: _set(job, **kw))
        elif job["engine"] == "meshy":
            result = {"generate": _meshy_generate, "rig": _meshy_rig, "animate": _meshy_animate}[kind](job, a, inbox)
        else:
            result = {"generate": _generate, "rig": _rig, "animate": _animate}[kind](job, a, inbox)
        _set(job, status="done", progress=100, step="Done", result=result)
    except (EngineError, local.LocalError) as e:
        _set(job, status="failed", error=str(e))
    except Exception as e:  # report anything else instead of dying quietly
        _set(job, status="failed", error=f"{type(e).__name__}: {e}")


def start(kind, args, inbox):
    args = args or {}
    if kind not in ("generate", "rig", "animate", "video", "picture", "motion"):
        raise ValueError("job kinds: generate, rig, animate, video, picture, motion")
    engine = str(args.get("engine") or {"video": "wan", "picture": "flux", "motion": "kimodo"}.get(kind, "tripo")).lower()
    local_fn = None
    if engine in LOCAL:
        local_fn = local.runner(kind, engine)
        args = dict(args, engine=engine)  # the runner reads which engine from its arguments
    elif engine not in CLOUD:
        raise ValueError(f"Unknown engine '{engine}'. Engines: pixal3d, trellis, tripo, meshy (models); skintokens, tripo, meshy (bones); wan (effect video); kimodo (motions from words).")
    elif kind in ("video", "picture", "motion"):
        raise ValueError("Effect videos, pictures and motions from words are made on this PC: engine wan, flux or kimodo.")
    elif not cloud_key(engine):
        raise ValueError(f"No {CLOUD[engine]} API key yet. Add yours in Just Add Z: Model tab, engine {CLOUD[engine]}.")
    job = {"id": uuid.uuid4().hex, "kind": kind, "engine": engine, "local": bool(local_fn), "status": "running",
           "step": "Starting", "progress": 0, "error": None, "result": None, "credits": 0.0, "cancel": False,
           "started": time.time()}
    with lock:
        jobs[job["id"]] = job
        for old in [k for k, j in jobs.items() if j["status"] != "running" and time.time() - j["started"] > 6 * 3600]:
            jobs.pop(old, None)
    threading.Thread(target=_run, args=(job, kind, args, inbox, local_fn), daemon=True).start()
    return job["id"]


def view(job_id):
    with lock:
        j = jobs.get(job_id)
        return None if j is None else {k: v for k, v in j.items() if k != "cancel"}


def cancel(job_id):
    with lock:
        j = jobs.get(job_id)
        if j and j["status"] == "running":
            j["cancel"] = True
            return True
    return False
