from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import io
import json
import os
import shutil
import subprocess
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import quote

import httpx
import websockets
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from PIL import Image

from workflows import build_workflow, collect_workflow_files

COMFY_HOST = "127.0.0.1"
COMFY_PORT = 8188
COMFY_BASE = f"http://{COMFY_HOST}:{COMFY_PORT}"
COMFY_WS = f"ws://{COMFY_HOST}:{COMFY_PORT}/ws"
MODELS_ROOT = Path(os.environ.get("MODELS_ROOT", "/mnt/models"))
LOCAL_MODELS_ROOT = Path(os.environ.get("LOCAL_MODELS_ROOT", "/tmp/local_models"))
GCS_BUCKET = os.environ.get("GCS_BUCKET", "nekodeck-studio-models-683716661563")
# 17 GiB tmpfs budget inside 32 GiB Cloud Run L4 RAM leaves 15 GiB for Python/ComfyUI/PyTorch
LOCAL_CACHE_MAX_BYTES = int(os.environ.get("LOCAL_CACHE_MAX_BYTES", str(17 * 1024**3)))
STAGE_CHUNK_BYTES = 32 * 1024 * 1024
STAGE_CONCURRENCY = 16
MODEL_SUBDIRS = ("checkpoints", "diffusion_models", "text_encoders", "loras", "vae", "controlnet", "upscale_models")
IN_DIR = Path("/tmp/comfy_in")
OUT_DIR = Path("/tmp/comfy_out")
TMP_DIR = Path("/tmp/comfy_tmp")

app = FastAPI(title="NekoDeck Studio GPU Worker", version="1.1.0")

_started_at = time.monotonic()
_comfy_proc: subprocess.Popen[bytes] | None = None
_gen_lock = asyncio.Lock()
_last_model: str | None = None
_comfy_ready_event = asyncio.Event()
_meta_token: tuple[str, float] | None = None


def _gpu_info() -> dict[str, Any]:
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.used,memory.free",
                "--format=csv,noheader,nounits",
            ],
            text=True,
            timeout=3,
        ).strip()
        if out:
            parts = [p.strip() for p in out.splitlines()[0].split(",")]
            return {
                "gpuName": parts[0],
                "vramTotalMb": int(parts[1]),
                "vramUsedMb": int(parts[2]),
                "vramFreeMb": int(parts[3]),
            }
    except Exception:
        pass
    return {"gpuName": "unknown", "vramTotalMb": 0, "vramUsedMb": 0, "vramFreeMb": 0}


def _staged_cache_bytes() -> int:
    total = 0
    if LOCAL_MODELS_ROOT.exists():
        for p in LOCAL_MODELS_ROOT.rglob("*"):
            if p.is_file():
                try:
                    total += p.stat().st_size
                except OSError:
                    pass
    return total


async def _get_gcp_access_token() -> str | None:
    global _meta_token
    now = time.monotonic()
    if _meta_token and _meta_token[1] > now + 60:
        return _meta_token[0]
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            r = await client.get(
                "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
                headers={"Metadata-Flavor": "Google"},
            )
            if r.status_code == 200:
                data = r.json()
                tok = str(data.get("access_token") or "")
                exp = float(data.get("expires_in") or 300)
                if tok:
                    _meta_token = (tok, now + exp)
                    return tok
    except Exception:
        pass
    return None


async def _free_comfy_memory() -> None:
    if not _comfy_ready_event.is_set():
        return
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            await client.post(f"{COMFY_BASE}/api/free", json={"unload_models": True, "free_memory": True})
    except Exception:
        pass


async def _evict_local_cache_if_needed(needed_bytes: int, keep_keys: set[tuple[str, str]]) -> None:
    """Evict least-recently-used staged models from /tmp/local_models to stay within RAM budget."""
    candidates: list[tuple[float, int, Path]] = []
    cur_total = 0
    if LOCAL_MODELS_ROOT.exists():
        for sub in MODEL_SUBDIRS:
            d = LOCAL_MODELS_ROOT / sub
            if not d.exists():
                continue
            for p in d.rglob("*"):
                if not p.is_file():
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                cur_total += st.st_size
                rel = str(p.relative_to(d))
                if (sub, rel) not in keep_keys:
                    candidates.append((st.st_mtime, st.st_size, p))

    if cur_total + needed_bytes <= LOCAL_CACHE_MAX_BYTES:
        return

    # Unload ComfyUI models FIRST so open mmaps on evicted files release tmpfs RAM pages immediately
    await _free_comfy_memory()
    candidates.sort(key=lambda x: x[0])
    for _, sz, p in candidates:
        if cur_total + needed_bytes <= LOCAL_CACHE_MAX_BYTES:
            break
        try:
            p.unlink(missing_ok=True)
            cur_total -= sz
        except OSError:
            pass


def _download_gcs_parallel_sync(
    gcs_object: str,
    total_size: int,
    part_path: Path,
    token: str,
) -> tuple[bool, str]:
    """Download a GCS object into local RAM tmpfs via multi-threaded ranged HTTP GET across all 8 vCPUs."""
    url = f"https://storage.googleapis.com/storage/v1/b/{GCS_BUCKET}/o/{quote(gcs_object, safe='')}?alt=media"
    fd = os.open(str(part_path), os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    try:
        os.ftruncate(fd, total_size)
        ranges: list[tuple[int, int]] = []
        offset = 0
        while offset < total_size:
            end = min(total_size - 1, offset + STAGE_CHUNK_BYTES - 1)
            ranges.append((offset, end))
            offset = end + 1

        def fetch_range(rng: tuple[int, int]) -> None:
            start, end = rng
            for attempt in range(3):
                try:
                    req = urllib.request.Request(
                        url,
                        headers={
                            "Authorization": f"Bearer {token}",
                            "Range": f"bytes={start}-{end}",
                        },
                    )
                    with urllib.request.urlopen(req, timeout=120) as resp:
                        write_off = start
                        while True:
                            buf = resp.read(2 * 1024 * 1024)
                            if not buf:
                                break
                            os.pwrite(fd, buf, write_off)
                            write_off += len(buf)
                    return
                except Exception:
                    if attempt == 2:
                        raise
                    time.sleep(0.4 * (attempt + 1))

        workers = min(STAGE_CONCURRENCY, max(1, len(ranges)))
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(fetch_range, rng) for rng in ranges]
            for fut in concurrent.futures.as_completed(futs):
                fut.result()
        return True, "gcs-parallel"
    except Exception as exc:
        return False, str(exc)
    finally:
        os.close(fd)


async def _download_gcs_parallel(
    gcs_object: str,
    total_size: int,
    part_path: Path,
) -> tuple[bool, str]:
    tok = await _get_gcp_access_token()
    if not tok or not GCS_BUCKET or total_size <= 0:
        return False, "no-token"
    return await asyncio.to_thread(_download_gcs_parallel_sync, gcs_object, total_size, part_path, tok)


def _copy_sequential_fallback(src: Path, part_path: Path) -> None:
    with open(src, "rb") as fin, open(part_path, "wb") as fout:
        shutil.copyfileobj(fin, fout, length=16 * 1024 * 1024)


async def _stage_workflow_files(
    files: list[tuple[str, str]],
) -> AsyncIterator[dict[str, Any]]:
    """Stage all workflow weights into /tmp/local_models (RAM tmpfs) so ComfyUI loads at ~10 GB/s instead of slow GCS FUSE mmap."""
    keep_keys = set(files)
    to_stage: list[tuple[str, str, Path, Path, int]] = []

    for subdir, rel_name in files:
        if subdir not in MODEL_SUBDIRS:
            continue
        src = MODELS_ROOT / subdir / rel_name
        dst = LOCAL_MODELS_ROOT / subdir / rel_name
        if not src.is_file():
            continue
        src_size = src.stat().st_size
        if dst.is_file() and dst.stat().st_size == src_size:
            try:
                os.utime(dst, None)
            except OSError:
                pass
            continue
        to_stage.append((subdir, rel_name, src, dst, src_size))

    if not to_stage:
        return

    total_bytes = sum(item[4] for item in to_stage)
    await _evict_local_cache_if_needed(total_bytes, keep_keys)

    t0 = time.monotonic()
    completed_before = 0
    for idx, (subdir, rel_name, src, dst, src_size) in enumerate(to_stage, 1):
        dst.parent.mkdir(parents=True, exist_ok=True)
        part = dst.with_name(f".{dst.name}.{uuid.uuid4().hex[:6]}.part")
        gb_total = total_bytes / (1024**3)
        yield {
            "event": "stage",
            "stage": "staging_model",
            "message": f"极速预热权重 ({idx}/{len(to_stage)}): {Path(rel_name).name} ({src_size / (1024**3):.2f} GB)...",
        }
        try:
            f_t0 = time.monotonic()
            ok, reason = await _download_gcs_parallel(f"{subdir}/{rel_name}", src_size, part)
            if not ok or not part.is_file() or part.stat().st_size != src_size:
                print(f"[staging] parallel GCS download fallback ({reason}) for {subdir}/{rel_name}", flush=True)
                part.unlink(missing_ok=True)
                await asyncio.to_thread(_copy_sequential_fallback, src, part)
            else:
                f_sec = max(0.05, time.monotonic() - f_t0)
                print(f"[staging] parallel GCS OK {subdir}/{rel_name}: {src_size/(1024**2):.0f} MiB in {f_sec:.1f}s ({(src_size/(1024**2))/f_sec:.0f} MiB/s)", flush=True)
            os.replace(part, dst)
            completed_before += src_size
            elapsed = max(0.05, time.monotonic() - t0)
            mbps = (completed_before / (1024**2)) / elapsed
            yield {
                "event": "stage",
                "stage": "staging_model",
                "message": f"权重已就绪 {completed_before / (1024**3):.2f}/{gb_total:.2f} GB ({mbps:.0f} MB/s)",
            }
        finally:
            if part.exists():
                part.unlink(missing_ok=True)


async def _wait_comfy_ready(timeout_sec: float = 180.0) -> None:
    if _comfy_ready_event.is_set():
        return
    deadline = time.monotonic() + timeout_sec
    async with httpx.AsyncClient(timeout=3.0) as client:
        while time.monotonic() < deadline:
            if _comfy_proc is not None and _comfy_proc.poll() is not None:
                raise RuntimeError(f"ComfyUI exited unexpectedly with code {_comfy_proc.returncode}")
            try:
                r = await client.get(f"{COMFY_BASE}/api/system_stats")
                if r.status_code == 200:
                    _comfy_ready_event.set()
                    return
            except Exception:
                pass
            await asyncio.sleep(0.5)
    raise TimeoutError("Timed out waiting for ComfyUI to become ready")


def _start_comfy() -> None:
    global _comfy_proc
    IN_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    for sub in MODEL_SUBDIRS:
        (LOCAL_MODELS_ROOT / sub).mkdir(parents=True, exist_ok=True)
    cmd = [
        "python3",
        "/app/ComfyUI/main.py",
        "--listen",
        COMFY_HOST,
        "--port",
        str(COMFY_PORT),
        "--disable-auto-launch",
        "--extra-model-paths-config",
        "/app/extra_model_paths.yaml",
        "--input-directory",
        str(IN_DIR),
        "--output-directory",
        str(OUT_DIR),
        "--temp-directory",
        str(TMP_DIR),
        "--preview-method",
        "none",
        "--disable-metadata",
    ]
    _comfy_proc = subprocess.Popen(cmd)


@app.on_event("startup")
async def _on_startup() -> None:
    _start_comfy()
    asyncio.create_task(_background_wait())


async def _background_wait() -> None:
    try:
        await _wait_comfy_ready(180.0)
    except Exception:
        pass


@app.on_event("shutdown")
async def _on_shutdown() -> None:
    if _comfy_proc is not None and _comfy_proc.poll() is None:
        _comfy_proc.terminate()
        try:
            _comfy_proc.wait(timeout=5)
        except Exception:
            _comfy_proc.kill()


@app.get("/health")
async def health() -> JSONResponse:
    gpu = _gpu_info()
    return JSONResponse(
        {
            "ok": True,
            "comfyReady": _comfy_ready_event.is_set(),
            "busy": _gen_lock.locked(),
            "uptimeSec": round(time.monotonic() - _started_at, 1),
            "lastModel": _last_model,
            "stagedCacheGb": round(_staged_cache_bytes() / (1024**3), 2),
            **gpu,
        },
        headers={"Cache-Control": "no-store"},
    )


def _scan_models() -> dict[str, list[dict[str, Any]]]:
    subdirs = ["checkpoints", "diffusion_models", "text_encoders", "loras", "vae"]
    out: dict[str, list[dict[str, Any]]] = {}
    for sub in subdirs:
        d = MODELS_ROOT / sub
        items: list[dict[str, Any]] = []
        if d.exists():
            for p in sorted(d.rglob("*")):
                if p.is_file() and p.suffix.lower() in (".safetensors", ".gguf", ".ckpt", ".pt", ".pth", ".bin"):
                    rel = str(p.relative_to(d))
                    st = p.stat()
                    items.append({"name": rel, "sizeBytes": st.st_size})
        out[sub] = items
    return out


@app.get("/v1/models")
async def list_models() -> JSONResponse:
    if _comfy_ready_event.is_set():
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                await client.post(f"{COMFY_BASE}/nekodeck/refresh_models")
        except Exception:
            pass
    return JSONResponse(
        {"ok": True, "models": _scan_models()},
        headers={"Cache-Control": "no-store"},
    )


@app.post("/v1/free")
async def free_vram() -> JSONResponse:
    await _free_comfy_memory()
    return JSONResponse({"ok": True, **_gpu_info()}, headers={"Cache-Control": "no-store"})


def _ndjson(obj: dict[str, Any]) -> bytes:
    return (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")


def _cleanup_paths(paths: list[Path]) -> None:
    for p in paths:
        try:
            if p.exists():
                p.unlink()
        except Exception:
            pass


async def _run_generation_stream(payload: dict[str, Any]) -> AsyncIterator[bytes]:
    global _last_model
    req_id = uuid.uuid4().hex[:12]
    prefix = f"nd_{req_id}"
    ref_paths: list[Path] = []
    out_paths: list[Path] = []
    t0 = time.monotonic()

    async with _gen_lock:
        try:
            if not _comfy_ready_event.is_set():
                yield _ndjson({"event": "stage", "stage": "waking_comfy", "message": "唤醒 ComfyUI 渲染引擎..."})
                await _wait_comfy_ready(180.0)

            # Save any reference images to /tmp/comfy_in
            ref_filenames: list[str] = []
            for idx, ref in enumerate((payload.get("ref_images") or [])[:3], 1):
                raw_b64 = str(ref.get("data_base64") or "").strip()
                if not raw_b64:
                    continue
                if "," in raw_b64 and raw_b64.startswith("data:"):
                    raw_b64 = raw_b64.split(",", 1)[1]
                raw = base64.b64decode(raw_b64)
                img = Image.open(io.BytesIO(raw)).convert("RGB")
                fname = f"{prefix}_ref_{idx}.png"
                fpath = IN_DIR / fname
                img.save(fpath, format="PNG")
                ref_paths.append(fpath)
                ref_filenames.append(fname)

            wf, seed = build_workflow(payload, ref_filenames, prefix)
            target_model = str(payload.get("model") or "")

            # Free old VRAM if switching to a different model family/file to prevent OOM on 24GB L4
            if _last_model and target_model and _last_model != target_model:
                yield _ndjson({"event": "stage", "stage": "switching_model", "message": f"切换底模 {target_model}..."})
                await _free_comfy_memory()

            # Stage all referenced weights from GCS into /tmp/local_models RAM cache (600+ MB/s parallel GCS read)
            wf_files = collect_workflow_files(wf)
            async for ev in _stage_workflow_files(wf_files):
                yield _ndjson(ev)

            # Refresh model list so ComfyUI resolves the newly staged /tmp/local_models paths first
            async with httpx.AsyncClient(timeout=10.0) as client:
                try:
                    await client.post(f"{COMFY_BASE}/nekodeck/refresh_models")
                except Exception:
                    pass

            yield _ndjson({"event": "stage", "stage": "loading_model", "message": "加载模型权重与编码提示词..."})

            client_id = f"nd-{req_id}"
            ws_url = f"{COMFY_WS}?clientId={client_id}"

            async with websockets.connect(ws_url, max_size=8 * 1024 * 1024, ping_interval=20, ping_timeout=60) as ws:
                async with httpx.AsyncClient(timeout=30.0) as client:
                    q_resp = await client.post(
                        f"{COMFY_BASE}/api/prompt",
                        json={"prompt": wf, "client_id": client_id},
                    )
                    if q_resp.status_code != 200:
                        detail = q_resp.text[:800]
                        yield _ndjson({"event": "error", "error": f"ComfyUI refused workflow ({q_resp.status_code}): {detail}"})
                        return
                    prompt_id = q_resp.json()["prompt_id"]

                done = False
                last_pct = -1
                while not done:
                    raw_msg = await asyncio.wait_for(ws.recv(), timeout=600.0)
                    if isinstance(raw_msg, bytes):
                        continue
                    msg = json.loads(raw_msg)
                    mtype = msg.get("type")
                    data = msg.get("data") or {}

                    if mtype == "progress" and data.get("prompt_id") in (None, prompt_id):
                        step = int(data.get("value") or 0)
                        total = max(1, int(data.get("max") or 1))
                        pct = int(step * 100 / total)
                        if pct != last_pct:
                            last_pct = pct
                            yield _ndjson(
                                {
                                    "event": "progress",
                                    "step": step,
                                    "total": total,
                                    "pct": pct,
                                    "message": f"采样中 {step}/{total}",
                                }
                            )
                    elif mtype == "executing" and data.get("prompt_id") == prompt_id:
                        node_id = data.get("node")
                        if node_id is None:
                            done = True
                        else:
                            ctype = str((wf.get(str(node_id)) or {}).get("class_type") or "")
                            if "VAE" in ctype and "Decode" in ctype:
                                yield _ndjson({"event": "stage", "stage": "decoding", "message": "VAE 解码图像..."})
                    elif mtype == "execution_error" and data.get("prompt_id") == prompt_id:
                        err_msg = str(data.get("exception_message") or "ComfyUI execution error")
                        node_type = str(data.get("node_type") or "")
                        yield _ndjson({"event": "error", "error": f"{node_type}: {err_msg}"})
                        return

            # Fetch output info from history
            async with httpx.AsyncClient(timeout=20.0) as client:
                h_resp = await client.get(f"{COMFY_BASE}/api/history/{prompt_id}")
                h_data = h_resp.json().get(prompt_id) or {}
                outputs = h_data.get("outputs") or {}

            image_file: Path | None = None
            for node_out in outputs.values():
                for img_meta in node_out.get("images") or []:
                    fname = img_meta.get("filename")
                    sub = img_meta.get("subfolder") or ""
                    if fname:
                        cand = (OUT_DIR / sub / fname) if sub else (OUT_DIR / fname)
                        if cand.exists():
                            out_paths.append(cand)
                            if image_file is None:
                                image_file = cand

            if image_file is None:
                for cand in sorted(OUT_DIR.glob(f"{prefix}*")):
                    out_paths.append(cand)
                    if image_file is None:
                        image_file = cand

            if image_file is None:
                yield _ndjson({"event": "error", "error": "ComfyUI completed without producing an output image"})
                return

            with Image.open(image_file) as im:
                width, height = im.size
                out_format = str(payload.get("output_format") or "png").lower()
                buf = io.BytesIO()
                if out_format == "webp":
                    im.save(buf, format="WEBP", quality=92, method=4)
                    mime = "image/webp"
                else:
                    im.save(buf, format="PNG", optimize=True)
                    mime = "image/png"
                img_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

            _last_model = target_model or _last_model
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            gpu = _gpu_info()
            yield _ndjson(
                {
                    "event": "done",
                    "image_base64": img_b64,
                    "mime": mime,
                    "width": width,
                    "height": height,
                    "seed": seed,
                    "elapsed_ms": elapsed_ms,
                    "stagedCacheGb": round(_staged_cache_bytes() / (1024**3), 2),
                    **gpu,
                }
            )
        except Exception as exc:
            yield _ndjson({"event": "error", "error": str(exc)})
        finally:
            _cleanup_paths(ref_paths)
            _cleanup_paths(out_paths)


@app.post("/v1/generate")
async def generate(request: Request):
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid JSON: {exc}")
    if not isinstance(payload, dict) or not payload.get("model"):
        raise HTTPException(status_code=400, detail="Missing required field: model")

    if payload.get("stream", True):
        return StreamingResponse(
            _run_generation_stream(payload),
            media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    last_done: dict[str, Any] | None = None
    last_err: str | None = None
    async for line in _run_generation_stream(payload):
        ev = json.loads(line.decode("utf-8"))
        if ev.get("event") == "done":
            last_done = ev
        elif ev.get("event") == "error":
            last_err = str(ev.get("error") or "Unknown error")
    if last_err or not last_done:
        raise HTTPException(status_code=500, detail=last_err or "Generation failed")
    return JSONResponse(last_done, headers={"Cache-Control": "no-store"})
