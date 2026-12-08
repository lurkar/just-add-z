#!/usr/bin/env python3
"""Downloads the free local engines Just Add Z can use, and sets them up.

    python setup_engines.py --list                          what each part is, its size and licence
    python setup_engines.py --dir C:/3DStudio --parts 3d,video
    python setup_engines.py --vulkan --dir C:/3DStudio --parts 3d,pixal3d,pictures   (AMD cards)

Every file comes from its official page (a GitHub release or a Hugging Face model
page) and is checked against the size and SHA-256 that page publishes. A download
that breaks off carries on from where it stopped the next time. Progress is written
to <dir>/setup-status.json, which Just Add Z reads to show it.
"""
import argparse
import concurrent.futures as cf
import fnmatch
import hashlib
import json
import re
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile

COMFY_TAG = "v0.47.0"  # the ComfyUI release this studio was tested with
COMFY_ASSET = "ComfyUI_windows_portable_nvidia.7z"
COMFY_DIR = "ComfyUI_windows_portable"
UA = "just-add-z-setup/1.0"

PARTS = {
    "3d": {
        "title": "3D models: Pixal3D (one picture or four views) and TRELLIS.2, run by ComfyUI",
        "licence": "MIT (ComfyUI itself: GPL-3.0)",
        "comfy": True,
        "files": [
            ("Comfy-Org/Pixal3D", "diffusion_models/pixal3d_int8_convrot.safetensors", "diffusion_models"),
            ("Comfy-Org/Pixal3D", "diffusion_models/pixal3d_multiview_int8_convrot.safetensors", "diffusion_models"),
            ("Comfy-Org/TRELLIS.2", "diffusion_models/trellis_2_int8_convrot.safetensors", "diffusion_models"),
            ("Comfy-Org/Pixal3D", "vae/trellis_2_shape_vae_bf16.safetensors", "vae"),
            ("Comfy-Org/Pixal3D", "vae/trellis_2_texture_vae_bf16.safetensors", "vae"),
            ("Comfy-Org/Pixal3D", "clip_vision/dino_v3_L_naf_fp32.safetensors", "clip_vision"),
            ("Comfy-Org/MoGe", "geometry_estimation/moge_2_vitl_normal_fp16.safetensors", "geometry_estimation"),
            ("Comfy-Org/BiRefNet", "background_removal/birefnet.safetensors", "background_removal"),
        ],
    },
    "pictures": {
        "title": "Picture maker: FLUX.2 klein 4B (pictures for people without Codex)",
        "licence": "Apache-2.0",
        "comfy": True,
        "files": [
            ("Comfy-Org/Flux-2-Klein-4B", "split_files/diffusion_models/flux-2-klein-4b.safetensors", "diffusion_models"),
            ("Comfy-Org/Flux-2-Klein-4B", "split_files/text_encoders/qwen_3_4b.safetensors", "text_encoders"),
            ("Comfy-Org/Flux-2-Klein-4B", "split_files/vae/flux2-vae.safetensors", "vae"),
        ],
    },
    "video": {
        "title": "Effects video: Wan 2.2 5B (one picture of fire or smoke becomes a flipbook)",
        "licence": "Apache-2.0",
        "comfy": True,
        "files": [
            ("Comfy-Org/Wan-2.2", "split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", "diffusion_models"),
            ("Comfy-Org/Wan-2.2", "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", "text_encoders"),
            ("Comfy-Org/Wan-2.2", "split_files/vae/wan2.2_vae.safetensors", "vae"),
        ],
    },
}

# On AMD cards (--vulkan): trellis.cpp and stable-diffusion.cpp, which run the same models on Vulkan, with GGUF weights.
# Each release is the one this studio was tested with; vulkan.py names the files it needs.
TRELLIS_RELEASE = ("pwilkin/trellis.cpp", "v0.8.1", "trellis-vulkan-windows-x64.zip", "trellis.cpp")
SD_RELEASE = ("leejet/stable-diffusion.cpp", "master-1206-baf0da0", "sd-master-baf0da0-bin-win-vulkan-x64.zip", "sd.cpp/bin")
TRELLIS_GGUF = ["dinov3.gguf", "birefnet.gguf", "ss_dec.gguf", "shape_dec.gguf", "tex_dec.gguf",
                "ss_flow.gguf", "shape_flow_512.gguf", "shape_flow_1024.gguf", "tex_flow_512.gguf", "tex_flow_1024.gguf"]
SHARED_GGUF = TRELLIS_GGUF[:5]  # the same bytes for TRELLIS.2 and Pixal3D, so Pixal3D needs them beside its own files
VULKAN_PARTS = {
    "3d": {
        "title": "3D models: TRELLIS.2 on trellis.cpp (Vulkan)",
        "licence": "MIT; its picture reader, Meta DINOv3: DINOv3 License",
        "release": TRELLIS_RELEASE,
        "files": [("ilintar/trellis2-gguf", f, "trellis.cpp/models") for f in TRELLIS_GGUF],
    },
    "pixal3d": {
        "title": "Pixal3D for trellis.cpp (one picture; adds five files to the 3D models)",
        "licence": "MIT",
        "shared": True,
        "files": [("vegax87/Pixal3D", f"pixal3d_{f}.gguf", "trellis.cpp/models")
                  for f in ("naf", "ss_flow", "shape_flow_512", "shape_flow_1024", "tex_flow_1024")],
    },
    "pictures": {
        "title": "Picture maker: FLUX.2 klein 4B on stable-diffusion.cpp (Vulkan)",
        "licence": "Apache-2.0 (stable-diffusion.cpp: MIT)",
        "release": SD_RELEASE,
        "files": [("leejet/FLUX.2-klein-4B-GGUF", "flux-2-klein-4b-Q4_0.gguf", "sd.cpp/models"),
                  ("unsloth/Qwen3-4B-GGUF", "Qwen3-4B-Q4_K_M.gguf", "sd.cpp/models"),
                  ("Comfy-Org/Flux-2-Klein-4B", "split_files/vae/flux2-vae.safetensors", "sd.cpp/models")],
    },
}

# ---------------------------------------------------------------- status file
_lock = threading.Lock()
status = {"state": "starting", "parts": [], "files": {}, "error": None, "updated": 0}
status_path = None


def save_status():
    with _lock:
        status["updated"] = time.time()
        data = json.dumps(status, indent=1)
    tmp = status_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(data)
    os.replace(tmp, status_path)


def set_file(name, **kw):
    with _lock:
        status["files"].setdefault(name, {}).update(kw)


def say(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- web helpers
def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def hf_files(repo):
    """{path: (size, sha256)} for every file of a Hugging Face model page."""
    j = get_json(f"https://huggingface.co/api/models/{repo}?blobs=true")
    out = {}
    for s in j.get("siblings", []):
        lfs = s.get("lfs") or {}
        out[s["rfilename"]] = (lfs.get("size") or s.get("size"), lfs.get("sha256"))
    return out


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(8 << 20)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def fetch(name, url, dest, size, sha256):
    """Downloads url to dest, carrying on from a partial file, then checks it."""
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.exists(dest) and (not size or os.path.getsize(dest) == size):
        set_file(name, state="checking", done=size, total=size)
        if not sha256 or file_sha256(dest) == sha256:
            set_file(name, state="done")
            return
        os.remove(dest)
    part = dest + ".part"
    for attempt in range(1, 7):
        have = os.path.getsize(part) if os.path.exists(part) else 0
        if size and have > size:
            os.remove(part)
            have = 0
        set_file(name, state="downloading", done=have, total=size)
        try:
            headers = {"User-Agent": UA}
            if have:
                headers["Range"] = f"bytes={have}-"
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=60) as r:
                if have and r.status != 206:
                    have = 0  # the server sent the whole file again
                with open(part, "ab" if have else "wb") as f:
                    done = have
                    while True:
                        b = r.read(1 << 20)
                        if not b:
                            break
                        f.write(b)
                        done += len(b)
                        set_file(name, done=done)
            if size and os.path.getsize(part) != size:
                raise IOError(f"got {os.path.getsize(part)} of {size} bytes")
            break
        except Exception as e:  # network trouble: wait and carry on from where it stopped
            if attempt == 6:
                set_file(name, state="error", error=str(e))
                raise
            say(f"{name}: {e}; trying again ({attempt}/5)")
            time.sleep(min(60, 5 * attempt))
    set_file(name, state="checking")
    if sha256:
        got = file_sha256(part)
        if got != sha256:
            os.remove(part)
            set_file(name, state="error", error="checksum does not match; the file was removed")
            raise IOError(f"{name}: checksum does not match")
    os.replace(part, dest)
    set_file(name, state="done", done=size, total=size)


# ---------------------------------------------------------------- ComfyUI
def comfy_job(root):
    """(name, url, dest, size, sha256) for the ComfyUI portable build, or None if it is there."""
    if os.path.exists(os.path.join(root, COMFY_DIR, "python_embeded", "python.exe")):
        set_file(COMFY_ASSET, state="done", done=1, total=1)
        return None
    rel = get_json(f"https://api.github.com/repos/comfyanonymous/ComfyUI/releases/tags/{COMFY_TAG}")
    asset = next(a for a in rel["assets"] if a["name"] == COMFY_ASSET)
    digest = asset.get("digest") or ""
    sha = digest.split(":", 1)[1] if digest.startswith("sha256:") else None
    return (COMFY_ASSET, asset["browser_download_url"], os.path.join(root, "downloads", COMFY_ASSET), asset["size"], sha)


def unpack_comfy(root):
    archive = os.path.join(root, "downloads", COMFY_ASSET)
    target = os.path.join(root, COMFY_DIR)
    if os.path.exists(os.path.join(target, "python_embeded", "python.exe")):
        return
    set_file(COMFY_ASSET, state="unpacking")
    say("Unpacking ComfyUI...")
    r = subprocess.run(["tar", "-xf", archive, "-C", root], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.exists(os.path.join(target, "python_embeded", "python.exe")):
        raise RuntimeError("Could not unpack ComfyUI: " + (r.stderr or r.stdout).strip()[:400])
    os.remove(archive)
    set_file(COMFY_ASSET, state="done")


def write_model_paths(root):
    """ComfyUI finds the models in <root>/models, so they stay put when ComfyUI is updated."""
    base = os.path.join(root, "models").replace("\\", "/") + "/"
    folders = ["diffusion_models", "vae", "clip_vision", "text_encoders", "geometry_estimation", "background_removal", "loras"]
    lines = ["3dstudio:", f"    base_path: {base}"] + [f"    {d}: {d}/" for d in folders]
    with open(os.path.join(root, "extra_model_paths.yaml"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


# ---------------------------------------------------------------- Vulkan programs (AMD cards)
def release_job(root, release):
    """(name, url, dest, size, sha256) for a GitHub release's zip, or None when its program is unpacked already."""
    repo, tag, asset_name, folder = release
    exe = "trellis-server.exe" if repo.endswith("trellis.cpp") else "sd-cli.exe"
    if any(os.path.exists(os.path.join(root, folder, sub, exe)) for sub in ("", "release", "bin")):
        set_file(asset_name, state="done", done=1, total=1)
        return None
    rel = get_json(f"https://api.github.com/repos/{repo}/releases/tags/{tag}")
    asset = next(a for a in rel["assets"] if a["name"] == asset_name)
    digest = asset.get("digest") or ""
    sha = digest.split(":", 1)[1] if digest.startswith("sha256:") else None
    return (asset_name, asset["browser_download_url"], os.path.join(root, "downloads", asset_name), asset["size"], sha)


def unpack_release(root, release):
    _, _, asset_name, folder = release
    archive = os.path.join(root, "downloads", asset_name)
    if not os.path.exists(archive):
        return  # unpacked before
    set_file(asset_name, state="unpacking")
    say(f"Unpacking {asset_name}...")
    with zipfile.ZipFile(archive) as z:
        z.extractall(os.path.join(root, *folder.split("/")))
    os.remove(archive)
    set_file(asset_name, state="done")


def copy_shared(root, source):
    """Pixal3D reads the five shared files from its own folder. When TRELLIS.2 lives in a trellis.cpp the person had
    already, they are copied from there (about 3.5 GB of disk): the studio never writes into a folder it did not make."""
    dest = os.path.join(root, "trellis.cpp", "models")
    if not source or os.path.abspath(source) == os.path.abspath(dest):
        return
    for f in SHARED_GGUF:
        target = os.path.join(dest, f)
        if os.path.exists(target) and os.path.getsize(target) == os.path.getsize(os.path.join(source, f)):
            continue
        set_file(f + " (copy)", state="copying", done=0, total=os.path.getsize(os.path.join(source, f)))
        say(f"Copying {f} from {source}")
        shutil.copyfile(os.path.join(source, f), target + ".part")
        os.replace(target + ".part", target)
        set_file(f + " (copy)", state="done", done=os.path.getsize(target))


# ---------------------------------------------------------------- auto-rig (SkinTokens)
SKINTOKENS_GIT = "https://github.com/VAST-AI-Research/SkinTokens.git"
SKINTOKENS_COMMIT = "273b691d35989d71cd17ff2895fdc735097b92d1"  # the version this studio was tested with
SKINTOKENS_WEIGHTS = [
    "experiments/skin_vae_2_10_32768/last.ckpt",
    "experiments/articulation_xl_quantization_256_token_4/grpo_1400.ckpt",
]
WIN = os.name == "nt"
# flash-attn has no official Windows build; PyTorch's own attention does the same sum.
_HAS_FLASH = '__import__("importlib.util").util.find_spec("flash_attn")'
SKINTOKENS_PATCHES = [
    ("src/model/skin_vae_model.py",
     "except Exception as e:\n    from flash_attn.flash_attn_interface import flash_attn_func as _flash_attn_func\n"
     "    def flash_attn_func(*args, **kwargs):\n        res = _flash_attn_func(*args, **kwargs)\n        return res, None\n",
     "except Exception as e:\n    try:\n        from flash_attn.flash_attn_interface import flash_attn_func as _flash_attn_func\n"
     "        def flash_attn_func(*args, **kwargs):\n            res = _flash_attn_func(*args, **kwargs)\n            return res, None\n"
     "    except Exception:  # no flash-attn here, so PyTorch's attention does it\n"
     "        def flash_attn_func(q, k, v):\n"
     "            q, k, v = q.transpose(1, 2), k.transpose(1, 2).to(q.dtype), v.transpose(1, 2).to(q.dtype)\n"
     "            return F.scaled_dot_product_attention(q, k, v).transpose(1, 2).contiguous(), None\n"),
    ("src/model/tokenrig.py",
     "except Exception as e:\n    from flash_attn.flash_attn_interface import flash_attn_func as _flash_attn_func\n"
     "    def flash_attn_func(*args, **kwargs):\n        res = _flash_attn_func(*args, **kwargs)\n        return res, None\n",
     "except Exception as e:\n    try:\n        from flash_attn.flash_attn_interface import flash_attn_func as _flash_attn_func\n"
     "        def flash_attn_func(*args, **kwargs):\n            res = _flash_attn_func(*args, **kwargs)\n            return res, None\n"
     "    except Exception:  # no flash-attn here, so PyTorch's attention does it\n"
     "        def flash_attn_func(q, k, v):\n"
     "            q, k, v = q.transpose(1, 2), k.transpose(1, 2).to(q.dtype), v.transpose(1, 2).to(q.dtype)\n"
     "            return torch.nn.functional.scaled_dot_product_attention(q, k, v).transpose(1, 2).contiguous(), None\n"),
    ("src/model/tokenrig.py",
     'attn_implementation="flash_attention_2"',
     f'attn_implementation=("flash_attention_2" if {_HAS_FLASH} else "sdpa")'),
    ("src/server/spec.py",
     '_attn_implementation="flash_attention_2"',
     f'_attn_implementation=("flash_attention_2" if {_HAS_FLASH} else "sdpa")'),
    ("demo.py", "num_workers=1,", "num_workers=0,"),  # no worker processes: simpler and safe on Windows
]


def run(cmd, **kw):
    say("> " + " ".join(cmd))
    r = subprocess.run(cmd, **kw)
    if r.returncode != 0:
        raise RuntimeError(f"{os.path.basename(cmd[0])} stopped with code {r.returncode}")


def _code(s):
    """The text without end-of-line comments: a patch whose comment was reworded is still the same patch."""
    return re.sub(r"[ \t]+#[^\n]*", "", s)


def patch_skintokens(st):
    for rel, old, new in SKINTOKENS_PATCHES:
        p = os.path.join(st, rel)
        with open(p, encoding="utf-8") as f:
            text = f.read()
        if new in text or _code(new) in _code(text):
            continue
        if old not in text:
            raise RuntimeError(f"SkinTokens changed: {rel} no longer has the line this setup fixes.")
        with open(p, "w", encoding="utf-8", newline="\n") as f:
            f.write(text.replace(old, new, 1))


def python_env(root, folder):
    """uv, its settings and the Python of <folder>/.venv (Python 3.11, made if missing); all of it stays in <root>."""
    tools = os.path.join(root, "tools")
    uv = os.path.join(tools, "Scripts" if WIN else "bin", "uv.exe" if WIN else "uv")
    if not os.path.exists(uv):
        run([sys.executable, "-m", "venv", tools])
        run([os.path.join(tools, "Scripts" if WIN else "bin", "python"), "-m", "pip", "install", "--disable-pip-version-check", "uv"])
    env = dict(os.environ, UV_PYTHON_INSTALL_DIR=os.path.join(root, "python"), UV_CACHE_DIR=os.path.join(root, "uv-cache"))
    venv = os.path.join(folder, ".venv")
    py = os.path.join(venv, "Scripts" if WIN else "bin", "python.exe" if WIN else "python")
    if not os.path.exists(py):
        run([uv, "venv", "--python", "3.11", venv], env=env)
    return uv, env, py


def git_at(url, folder, commit):
    """A copy of a GitHub project at one tested version."""
    if not os.path.isdir(os.path.join(folder, ".git")):
        run(["git", "clone", "--depth", "1", url, folder])
    head = subprocess.run(["git", "-C", folder, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    if head != commit:
        run(["git", "-C", folder, "fetch", "--depth", "1", "origin", commit])
        run(["git", "-C", folder, "checkout", "--force", commit])


def setup_rig(root):
    name = "SkinTokens (auto-rig)"
    set_file(name, state="downloading", done=0, total=0)
    st = os.path.join(root, "SkinTokens")
    git_at(SKINTOKENS_GIT, st, SKINTOKENS_COMMIT)
    patch_skintokens(st)

    uv, env, py = python_env(root, st)
    set_file(name, state="installing")
    run([uv, "pip", "install", "--python", py, "torch==2.7.0", "torchvision==0.22.0",
         "--index-url", "https://download.pytorch.org/whl/cu128"], env=env)
    # scipy is used by SkinTokens but missing from its requirements.txt (commit 273b691, May 2026), and
    # newer diffusers (no more models.normalization.LayerNorm) and transformers 5 break it.
    run([uv, "pip", "install", "--python", py, "-r", os.path.join(st, "requirements.txt"), "scipy",
         "diffusers>=0.35,<0.36", "transformers>=4.57,<4.58"], env=env)

    page = hf_files("VAST-AI/SkinTokens")
    for path in SKINTOKENS_WEIGHTS:
        size, sha = page[path]
        fetch(os.path.basename(os.path.dirname(path)), f"https://huggingface.co/VAST-AI/SkinTokens/resolve/main/{path}",
              os.path.join(st, *path.split("/")), size, sha)
    # Only the Qwen3-0.6B settings files (no weights): the rig model brings its own.
    run([py, "-c", "from huggingface_hub import snapshot_download; snapshot_download(repo_id='Qwen/Qwen3-0.6B', "
         "local_dir='models/Qwen3-0.6B', ignore_patterns=['*.bin', '*.safetensors'])"], cwd=st, env=env)
    set_file(name, state="done")


# ---------------------------------------------------------------- motions from words (NVIDIA Kimodo)
KIMODO_GIT = "https://github.com/nv-tlabs/kimodo.git"
KIMODO_COMMIT = "e1c219c99b4b94ba48be1fb6a1cbc64ecee4c954"  # 2026-10-15, the version this studio was tested with
KIMODO_PAGES = ["nvidia/Kimodo-SOMA-RP-v1.2", "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp",
                "McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised"]
LLAMA_REPO = "meta-llama/Meta-Llama-3-8B-Instruct"
LLAMA_FILES = ["*.json", "model-*.safetensors"]  # what transformers loads; the page's original/ folder (16 GB more) is not needed
LLAMA_PAGE = "https://huggingface.co/meta-llama/Meta-Llama-3-8B-Instruct"
# Runs in Kimodo's Python. Llama 3 is gated: it needs the person's own Hugging Face sign-in (hf auth login), which
# huggingface_hub reads by itself; this never prints or passes the token. Exit 4: not signed in; 3: no access yet.
HF_FETCH = """import sys
from huggingface_hub import get_token, snapshot_download
from huggingface_hub.errors import RepositoryNotFoundError
repo, gated, patterns = sys.argv[1], sys.argv[2] == "gated", sys.argv[3:] or None
if gated and not get_token():
    print("Not signed in to Hugging Face."); sys.exit(4)
try:
    snapshot_download(repo_id=repo, allow_patterns=patterns, token=None if gated else False)
except RepositoryNotFoundError as e:  # also a gated page the account has no access to
    print(e); sys.exit(3)
"""


def fetch_hf(py, env, root, repo, label, gated=False, patterns=()):
    """Downloads a Hugging Face model page into <root>/hf-cache with Kimodo's Python, showing the progress."""
    folder = os.path.join(root, "hf-cache", "models--" + repo.replace("/", "--"))
    try:
        total = sum(s or 0 for p, (s, _) in hf_files(repo).items() if not patterns or any(fnmatch.fnmatch(p, x) for x in patterns))
    except Exception:  # the size is only for the progress bar
        total = 0
    set_file(label, state="downloading", done=0, total=total)
    stop = threading.Event()

    def watch():
        while not stop.wait(1.0):
            got = 0
            for dp, _, fs in os.walk(folder):
                for f in fs:
                    try:
                        got += os.path.getsize(os.path.join(dp, f))
                    except OSError:
                        pass
            set_file(label, done=min(got, total) if total else got)

    threading.Thread(target=watch, daemon=True).start()
    try:
        r = subprocess.run([py, "-c", HF_FETCH, repo, "gated" if gated else "open", *patterns], env=env)
    finally:
        stop.set()
    if r.returncode == 0:
        set_file(label, state="done", done=total, total=total)
        return
    if r.returncode == 4:
        msg = (f"Llama 3 needs your free Hugging Face sign-in on this PC. Ask for access at {LLAMA_PAGE}, then sign in "
               f"with: {os.path.join(os.path.dirname(py), 'hf')} auth login, and set up Kimodo again.")
    elif r.returncode == 3:
        msg = (f"Your Hugging Face account has no access to Llama 3 yet. Ask for it at {LLAMA_PAGE} (Meta answers by hand), "
               "then set up Kimodo again.")
    else:
        msg = f"{repo} did not download (code {r.returncode})."
    set_file(label, state="error", error=msg)
    raise RuntimeError(msg)


def setup_motion(root):
    name = "Kimodo (motions from words)"
    set_file(name, state="downloading", done=0, total=0)
    km = os.path.join(root, "Kimodo")
    git_at(KIMODO_GIT, km, KIMODO_COMMIT)
    uv, env, py = python_env(root, km)
    set_file(name, state="installing")
    run([uv, "pip", "install", "--python", py, "torch==2.7.0", "--index-url", "https://download.pytorch.org/whl/cu128"], env=env)
    # Kimodo's foot clean-up is a C++ part that needs CMake and a compiler; Just Add Z runs Kimodo without it.
    run([uv, "pip", "install", "--python", py, "-e", km], env=dict(env, SKIP_MOTION_CORRECTION_IN_SETUP="1"))
    set_file(name, state="done")
    hf = dict(env, HF_HUB_CACHE=os.path.join(root, "hf-cache"), HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_SYMLINKS_WARNING="1")
    for repo in KIMODO_PAGES:
        fetch_hf(py, hf, root, repo, repo.split("/")[1])
    fetch_hf(py, hf, root, LLAMA_REPO, "Llama 3 8B Instruct (reads the words)", gated=True, patterns=LLAMA_FILES)


# ---------------------------------------------------------------- main
def listing(parts=PARTS):
    for key, p in parts.items():
        total = 0
        for repo, path, _ in p["files"]:
            total += hf_files(repo).get(path, (0, None))[0] or 0
        print(f"{key:9} {total / 1e9:6.2f} GB  {p['licence']:28} {p['title']}")
    if parts is VULKAN_PARTS:
        return
    print(f"{'comfyui':9} about 2.1 GB  GPL-3.0                      ComfyUI {COMFY_TAG}, the program that runs the models")
    print(f"{'rig':9} about 8.7 GB  MIT                          Auto-rig: SkinTokens 1.6 GB plus its Python packages (about 7 GB)")
    print(f"{'motion':9} about 20.5 GB NVIDIA Open Model, Llama 3       Motions from words: Kimodo 1.1 GB, LLM2Vec 0.35 GB, "
          "Llama 3 8B 16.1 GB (gated: needs your Hugging Face access), Python packages about 3 GB")


def main():
    global status_path
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", default=os.path.join(os.path.expanduser("~"), "3DStudio"))
    ap.add_argument("--parts", default="3d")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--vulkan", action="store_true", help="the AMD parts: trellis.cpp and stable-diffusion.cpp")
    ap.add_argument("--trellis-models", help="the models folder of a trellis.cpp the person already has (Pixal3D's shared files)")
    a = ap.parse_args()
    if a.list:
        return listing(VULKAN_PARTS if a.vulkan else PARTS)
    if a.vulkan:
        return main_vulkan(a)
    parts = [p.strip() for p in a.parts.split(",") if p.strip()]
    rig, motion = "rig" in parts, "motion" in parts  # set up by their own steps, not as files for ComfyUI
    parts = [p for p in parts if p not in ("rig", "motion")]
    unknown = [p for p in parts if p not in PARTS]
    if unknown:
        sys.exit(f"Unknown part(s): {', '.join(unknown)}. Parts: {', '.join(PARTS)}, rig, motion")
    root = os.path.abspath(a.dir)
    os.makedirs(root, exist_ok=True)
    own = [p for p, on in (("rig", rig), ("motion", motion)) if on]
    status_path = os.path.join(root, "setup-status.json" if parts else f"setup-status-{'-'.join(own)}.json")
    status["parts"] = parts + own
    status["state"] = "downloading"
    save_status()

    jobs = []
    need_comfy = any(PARTS[p]["comfy"] for p in parts)
    cj = comfy_job(root) if need_comfy else None
    if cj:
        jobs.append(cj)
    pages = {}
    for p in parts:
        for repo, path, folder in PARTS[p]["files"]:
            if repo not in pages:
                pages[repo] = hf_files(repo)
            size, sha = pages[repo].get(path, (None, None))
            if size is None:
                raise SystemExit(f"{repo}/{path} is no longer on its page.")
            name = os.path.basename(path)
            dest = os.path.join(root, "models", folder, name)
            jobs.append((name, f"https://huggingface.co/{repo}/resolve/main/{path}", dest, size, sha))
    for name, _, _, size, _ in jobs:
        set_file(name, state="waiting", done=0, total=size)
    total = sum(j[3] or 0 for j in jobs)
    say(f"{len(jobs)} files, {total / 1e9:.2f} GB, into {root}")

    stop = threading.Event()

    def ticker():
        while not stop.wait(1.0):
            save_status()

    t = threading.Thread(target=ticker, daemon=True)
    t.start()
    try:
        with cf.ThreadPoolExecutor(max_workers=max(1, a.workers)) as ex:
            futures = {ex.submit(fetch, *j): j[0] for j in jobs}
            for fu in cf.as_completed(futures):
                fu.result()
                say(f"done: {futures[fu]}")
        if need_comfy:
            unpack_comfy(root)
            write_model_paths(root)
        if rig:
            setup_rig(root)
        if motion:
            setup_motion(root)
        status["state"] = "done"
        say("All done.")
    except BaseException as e:
        status["state"] = "error"
        status["error"] = str(e)[:500]
        say(f"Stopped: {e}")
        raise
    finally:
        stop.set()
        save_status()


def main_vulkan(a):
    """The AMD parts: the same download, check and status file as main(), with no ComfyUI."""
    global status_path
    parts = [p.strip() for p in a.parts.split(",") if p.strip()]
    unknown = [p for p in parts if p not in VULKAN_PARTS]
    if unknown:
        sys.exit(f"Unknown part(s): {', '.join(unknown)}. Parts on AMD cards: {', '.join(VULKAN_PARTS)}")
    root = os.path.abspath(a.dir)
    os.makedirs(root, exist_ok=True)
    status_path = os.path.join(root, "setup-status.json")
    status["parts"] = parts
    status["state"] = "downloading"
    save_status()
    own = os.path.join(root, "trellis.cpp", "models")
    source = a.trellis_models if a.trellis_models and os.path.isdir(a.trellis_models) else own
    jobs, releases, pages = [], [], {}
    for p in parts:
        part = VULKAN_PARTS[p]
        if part.get("release") and not (p == "3d" and source != own):
            rj = release_job(root, part["release"])
            releases.append(part["release"])
            if rj:
                jobs.append(rj)
        for repo, path, folder in part["files"]:
            name = os.path.basename(path)
            if p == "3d" and source != own and os.path.exists(os.path.join(source, name)):
                continue  # TRELLIS.2 is in the trellis.cpp the person already has
            if repo not in pages:
                pages[repo] = hf_files(repo)
            size, sha = pages[repo].get(path, (None, None))
            if size is None:
                raise SystemExit(f"{repo}/{path} is no longer on its page.")
            jobs.append((name, f"https://huggingface.co/{repo}/resolve/main/{path}", os.path.join(root, *folder.split("/"), name), size, sha))
    for name, _, _, size, _ in jobs:
        set_file(name, state="waiting", done=0, total=size)
    say(f"{len(jobs)} files, {sum(j[3] or 0 for j in jobs) / 1e9:.2f} GB, into {root}")
    stop = threading.Event()

    def ticker():
        while not stop.wait(1.0):
            save_status()

    threading.Thread(target=ticker, daemon=True).start()
    try:
        with cf.ThreadPoolExecutor(max_workers=max(1, a.workers)) as ex:
            futures = {ex.submit(fetch, *j): j[0] for j in jobs}
            for fu in cf.as_completed(futures):
                fu.result()
                say(f"done: {futures[fu]}")
        for r in releases:
            unpack_release(root, r)
        if "pixal3d" in parts:
            copy_shared(root, source)
        status["state"] = "done"
        say("All done.")
    except BaseException as e:
        status["state"] = "error"
        status["error"] = str(e)[:500]
        say(f"Stopped: {e}")
        raise
    finally:
        stop.set()
        save_status()


if __name__ == "__main__":
    main()
