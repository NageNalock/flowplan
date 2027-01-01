from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import parse_qs, quote, unquote, urlparse

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from google.cloud import storage

GCS_BUCKET = os.environ.get("GCS_BUCKET", "nekodeck-studio-models-683716661563")
MODELS_ROOT = Path(os.environ.get("MODELS_ROOT", "/mnt/models"))
LLM_PORT = 8081
LLM_BASE = f"http://127.0.0.1:{LLM_PORT}"
ALLOWED_SUBDIRS = {"checkpoints", "diffusion_models", "text_encoders", "loras", "vae", "llm"}
STORAGE_PRICE_PER_GB_MONTH_USD = 0.020  # asia-southeast1 Standard GCS

app = FastAPI(title="NekoDeck Studio Helper Worker", version="1.0.0")

_gcs_client: storage.Client | None = None
_llm_proc: subprocess.Popen[bytes] | None = None
_llm_model_path: str | None = None
_llm_lock = asyncio.Lock()


def _gcs() -> storage.Client:
    global _gcs_client
    if _gcs_client is None:
        _gcs_client = storage.Client()
    return _gcs_client


def _ndjson(obj: dict[str, Any]) -> bytes:
    return (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")


def _safe_filename(name: str) -> str:
    clean = unquote(name).strip().split("?")[0].split("#")[0]
    clean = os.path.basename(clean)
    clean = re.sub(r"[^A-Za-z0-9._\-+() ]+", "_", clean).strip()
    if not clean or clean in (".", ".."):
        raise HTTPException(status_code=400, detail="Invalid filename")
    return clean


def _validate_subdir(subdir: str) -> str:
    s = subdir.strip().strip("/")
    if s not in ALLOWED_SUBDIRS:
        raise HTTPException(status_code=400, detail=f"Unsupported model subdir: {s}")
    return s


def _map_base_model_to_arch(base_model: str | None, text_hint: str = "") -> str:
    s = f"{base_model or ''} {text_hint}".lower()
    if "qwen" in s:
        return "qwen21"
    if "chroma" in s:
        return "chroma"
    if "kontext" in s:
        return "flux_kontext"
    if "flux" in s:
        return "flux"
    if any(k in s for k in ("sdxl", "pony", "illustrious", "noobai", "xl")):
        return "sdxl"
    return "sdxl"


def _guess_kind_from_civitai_type(ctype: str | None, arch: str) -> tuple[str, str]:
    t = (ctype or "").lower()
    if "lora" in t or "locon" in t or "lycoris" in t:
        return "lora", "loras"
    if "vae" in t:
        return "vae", "vae"
    if arch in ("qwen21", "flux", "flux_kontext", "chroma"):
        return "checkpoint", "diffusion_models"
    return "checkpoint", "checkpoints"


async def _probe_civitai(url: str, api_key: str | None) -> dict[str, Any]:
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    version_id = (qs.get("modelVersionId") or [None])[0]
    model_id = None

    m_dl = re.search(r"/api/download/models/(\d+)", parsed.path)
    if m_dl:
        version_id = m_dl.group(1)
    m_mod = re.search(r"/models/(\d+)", parsed.path)
    if m_mod and not m_dl:
        model_id = m_mod.group(1)

    headers: dict[str, str] = {"User-Agent": "NekoDeckStudio/1.0"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    async with httpx.AsyncClient(timeout=25.0, follow_redirects=True) as client:
        ver_data: dict[str, Any] | None = None
        model_name = ""
        model_type = ""
        if version_id:
            r = await client.get(f"https://civitai.com/api/v1/model-versions/{version_id}", headers=headers)
            if r.status_code == 200:
                ver_data = r.json()
                model_name = str((ver_data.get("model") or {}).get("name") or "")
                model_type = str((ver_data.get("model") or {}).get("type") or "")
        elif model_id:
            r = await client.get(f"https://civitai.com/api/v1/models/{model_id}", headers=headers)
            if r.status_code == 200:
                mdata = r.json()
                model_name = str(mdata.get("name") or "")
                model_type = str(mdata.get("type") or "")
                versions = mdata.get("modelVersions") or []
                if versions:
                    ver_data = versions[0]
                    version_id = str(ver_data.get("id") or "")

        if not ver_data:
            raise HTTPException(status_code=400, detail="无法从 Civitai 解析该模型链接，请确认链接包含模型 ID 或版本 ID")

        files = ver_data.get("files") or []
        primary = next((f for f in files if f.get("primary")), files[0] if files else None)
        if not primary:
            raise HTTPException(status_code=400, detail="Civitai 模型版本没有可下载文件")

        filename = _safe_filename(str(primary.get("name") or f"civitai_{version_id}.safetensors"))
        size_kb = float(primary.get("sizeKB") or 0)
        size_bytes = int(size_kb * 1024)
        sha256 = str((primary.get("hashes") or {}).get("SHA256") or "").lower() or None
        dl_url = str(primary.get("downloadUrl") or f"https://civitai.com/api/download/models/{version_id}")
        base_model = str(ver_data.get("baseModel") or "")
        ver_name = str(ver_data.get("name") or "")
        arch = _map_base_model_to_arch(base_model, f"{model_name} {ver_name} {filename}")
        kind, subdir = _guess_kind_from_civitai_type(model_type, arch)
        triggers = [str(w).strip() for w in (ver_data.get("trainedWords") or []) if str(w).strip()]
        display = f"{model_name} ({ver_name})".strip() if model_name and ver_name else (model_name or filename)
        return {
            "ok": True,
            "source": "civitai",
            "filename": filename,
            "downloadUrl": dl_url,
            "sizeBytes": size_bytes,
            "sha256": sha256,
            "suggestedKind": kind,
            "suggestedSubdir": subdir,
            "suggestedArch": arch,
            "triggerWords": triggers,
            "suggestedName": display,
            "baseModel": base_model,
            "estimatedMonthlyUsd": round((size_bytes / (1024**3)) * STORAGE_PRICE_PER_GB_MONTH_USD, 3),
        }


async def _probe_generic(url: str, hf_token: str | None) -> dict[str, Any]:
    # Normalize Hugging Face blob URL -> resolve URL
    norm_url = url.strip()
    if "huggingface.co/" in norm_url and "/blob/" in norm_url:
        norm_url = norm_url.replace("/blob/", "/resolve/", 1)

    headers: dict[str, str] = {"User-Agent": "NekoDeckStudio/1.0"}
    if hf_token and ("huggingface.co" in norm_url or "hf-mirror.com" in norm_url):
        headers["Authorization"] = f"Bearer {hf_token}"

    size_bytes = 0
    filename = ""
    sha256 = None
    async with httpx.AsyncClient(timeout=25.0, follow_redirects=True) as client:
        r = await client.head(norm_url, headers=headers)
        if r.status_code >= 400:
            # Some endpoints reject HEAD; try ranged GET
            r = await client.get(norm_url, headers={**headers, "Range": "bytes=0-0"})
            if r.status_code >= 400:
                raise HTTPException(status_code=400, detail=f"探测链接失败 (HTTP {r.status_code})，若为受限模型请配置对应 Token")

        cr = r.headers.get("content-range") or ""
        m_cr = re.search(r"/(\d+)$", cr)
        if m_cr:
            size_bytes = int(m_cr.group(1))
        elif r.headers.get("content-length"):
            size_bytes = int(r.headers["content-length"])

        cd = r.headers.get("content-disposition") or ""
        m_cd = re.search(r'filename="?([^";]+)"?', cd)
        if m_cd:
            filename = _safe_filename(m_cd.group(1))
        else:
            filename = _safe_filename(urlparse(str(r.url)).path.split("/")[-1] or "model.safetensors")

        etag = (r.headers.get("x-linked-etag") or r.headers.get("etag") or "").strip('"')
        if re.fullmatch(r"[0-9a-fA-F]{64}", etag):
            sha256 = etag.lower()

    lower = f"{norm_url} {filename}".lower()
    arch = _map_base_model_to_arch(lower)
    if "lora" in lower:
        kind, subdir = "lora", "loras"
    elif "vae" in lower or filename.lower() == "ae.safetensors":
        kind, subdir = "vae", "vae"
    elif any(k in lower for k in ("t5xxl", "clip_l", "qwen3-vl", "text_encoder")):
        kind, subdir = "component", "text_encoders"
    elif filename.lower().endswith(".gguf") and any(k in lower for k in ("instruct", "abliterated", "chat", "llm")):
        kind, subdir = "llm", "llm"
    elif arch in ("qwen21", "flux", "flux_kontext", "chroma"):
        kind, subdir = "checkpoint", "diffusion_models"
    else:
        kind, subdir = "checkpoint", "checkpoints"

    return {
        "ok": True,
        "source": "huggingface" if "huggingface.co" in norm_url else "url",
        "filename": filename,
        "downloadUrl": norm_url,
        "sizeBytes": size_bytes,
        "sha256": sha256,
        "suggestedKind": kind,
        "suggestedSubdir": subdir,
        "suggestedArch": arch,
        "triggerWords": [],
        "suggestedName": Path(filename).stem,
        "estimatedMonthlyUsd": round((size_bytes / (1024**3)) * STORAGE_PRICE_PER_GB_MONTH_USD, 3),
    }


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse(
        {
            "ok": True,
            "bucket": GCS_BUCKET,
            "llmRunning": _llm_proc is not None and _llm_proc.poll() is None,
            "llmModel": _llm_model_path,
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/v1/probe-url")
async def probe_url(request: Request) -> JSONResponse:
    body = await request.json()
    url = str(body.get("url") or "").strip()
    if not url or not re.match(r"^https?://", url, re.I):
        raise HTTPException(status_code=400, detail="请提供有效的 http(s) 模型链接")
    hf_token = str(body.get("hf_token") or "").strip() or None
    civitai_key = str(body.get("civitai_api_key") or "").strip() or None

    if "civitai.com" in urlparse(url).netloc.lower():
        data = await _probe_civitai(url, civitai_key)
    else:
        data = await _probe_generic(url, hf_token)
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


async def _stream_pull_to_gcs(body: dict[str, Any]) -> AsyncIterator[bytes]:
    url = str(body.get("download_url") or body.get("url") or "").strip()
    subdir = _validate_subdir(str(body.get("subdir") or "checkpoints"))
    filename = _safe_filename(str(body.get("filename") or ""))
    expected_sha256 = str(body.get("expected_sha256") or "").strip().lower() or None
    hf_token = str(body.get("hf_token") or "").strip() or None
    civitai_key = str(body.get("civitai_api_key") or "").strip() or None

    if not url or not re.match(r"^https?://", url, re.I):
        yield _ndjson({"event": "error", "error": "Invalid download URL"})
        return

    if "huggingface.co/" in url and "/blob/" in url:
        url = url.replace("/blob/", "/resolve/", 1)

    headers: dict[str, str] = {"User-Agent": "NekoDeckStudio/1.0"}
    if hf_token and ("huggingface.co" in url or "hf-mirror.com" in url):
        headers["Authorization"] = f"Bearer {hf_token}"
    if civitai_key and "civitai.com" in url:
        headers["Authorization"] = f"Bearer {civitai_key}"

    gcs_path = f"{subdir}/{filename}"
    t0 = time.monotonic()
    last_emit = 0.0
    downloaded = 0
    total = 0
    hasher = hashlib.sha256()

    try:
        yield _ndjson({"event": "stage", "stage": "connecting", "message": f"正在连接源站拉取 {filename}..."})
        bucket = _gcs().bucket(GCS_BUCKET)
        blob = bucket.blob(gcs_path)

        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=30.0, read=120.0, write=120.0, pool=30.0), follow_redirects=True) as client:
            async with client.stream("GET", url, headers=headers) as resp:
                if resp.status_code >= 400:
                    err_text = (await resp.aread())[:300].decode("utf-8", errors="ignore")
                    yield _ndjson({"event": "error", "error": f"源站返回 HTTP {resp.status_code}: {err_text}"})
                    return
                total = int(resp.headers.get("content-length") or 0)
                yield _ndjson(
                    {
                        "event": "progress",
                        "downloadedBytes": 0,
                        "totalBytes": total,
                        "pct": 0,
                        "speedMbps": 0,
                    }
                )

                # Stream directly to GCS resumable upload (16 MiB chunks, 0 local disk!)
                with blob.open("wb", chunk_size=16 * 1024 * 1024, content_type="application/octet-stream") as gcs_writer:
                    async for chunk in resp.aiter_bytes(chunk_size=4 * 1024 * 1024):
                        if not chunk:
                            continue
                        hasher.update(chunk)
                        await asyncio.to_thread(gcs_writer.write, chunk)
                        downloaded += len(chunk)
                        now = time.monotonic()
                        if now - last_emit >= 0.8:
                            last_emit = now
                            elapsed = max(0.01, now - t0)
                            speed_mbps = round((downloaded / (1024 * 1024)) / elapsed, 1)
                            pct = int(downloaded * 100 / total) if total > 0 else 0
                            yield _ndjson(
                                {
                                    "event": "progress",
                                    "downloadedBytes": downloaded,
                                    "totalBytes": total,
                                    "pct": min(99, pct),
                                    "speedMbps": speed_mbps,
                                }
                            )

        actual_sha256 = hasher.hexdigest()
        if expected_sha256 and actual_sha256 != expected_sha256:
            await asyncio.to_thread(blob.delete)
            yield _ndjson(
                {
                    "event": "error",
                    "error": f"SHA256 校验失败: 期望 {expected_sha256[:12]}… 实际 {actual_sha256[:12]}… (已删除损坏文件)",
                }
            )
            return

        elapsed_ms = int((time.monotonic() - t0) * 1000)
        yield _ndjson(
            {
                "event": "done",
                "gcsPath": gcs_path,
                "subdir": subdir,
                "filename": filename,
                "sizeBytes": downloaded,
                "sha256": actual_sha256,
                "elapsedMs": elapsed_ms,
                "estimatedMonthlyUsd": round((downloaded / (1024**3)) * STORAGE_PRICE_PER_GB_MONTH_USD, 3),
            }
        )
    except Exception as exc:
        yield _ndjson({"event": "error", "error": str(exc)})


@app.post("/v1/pull-model")
async def pull_model(request: Request):
    body = await request.json()
    return StreamingResponse(
        _stream_pull_to_gcs(body),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@app.post("/v1/list-gcs")
async def list_gcs() -> JSONResponse:
    def _list() -> list[dict[str, Any]]:
        bucket = _gcs().bucket(GCS_BUCKET)
        out: list[dict[str, Any]] = []
        for b in bucket.list_blobs():
            if b.name.endswith("/"):
                continue
            parts = b.name.split("/", 1)
            subdir = parts[0] if len(parts) == 2 else ""
            fname = parts[1] if len(parts) == 2 else parts[0]
            out.append(
                {
                    "path": b.name,
                    "subdir": subdir,
                    "filename": fname,
                    "sizeBytes": int(b.size or 0),
                    "updatedAt": b.updated.isoformat() if b.updated else None,
                }
            )
        return out

    items = await asyncio.to_thread(_list)
    total_bytes = sum(i["sizeBytes"] for i in items)
    total_gb = round(total_bytes / (1024**3), 2)
    return JSONResponse(
        {
            "ok": True,
            "bucket": GCS_BUCKET,
            "items": items,
            "totalBytes": total_bytes,
            "totalGb": total_gb,
            "estimatedMonthlyUsd": round(total_gb * STORAGE_PRICE_PER_GB_MONTH_USD, 2),
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/v1/delete-gcs")
async def delete_gcs(request: Request) -> JSONResponse:
    body = await request.json()
    gcs_path = str(body.get("gcs_path") or "").strip().lstrip("/")
    if "/" not in gcs_path or ".." in gcs_path:
        raise HTTPException(status_code=400, detail="Invalid gcs_path")
    subdir = gcs_path.split("/", 1)[0]
    _validate_subdir(subdir)

    def _del() -> bool:
        blob = _gcs().bucket(GCS_BUCKET).blob(gcs_path)
        if not blob.exists():
            return False
        blob.delete()
        return True

    deleted = await asyncio.to_thread(_del)
    return JSONResponse({"ok": True, "deleted": deleted, "gcsPath": gcs_path}, headers={"Cache-Control": "no-store"})


def _find_llm_gguf(preferred: str | None = None) -> Path | None:
    llm_dir = MODELS_ROOT / "llm"
    if not llm_dir.exists():
        return None
    if preferred:
        cand = llm_dir / os.path.basename(preferred)
        if cand.is_file():
            return cand
    ggufs = sorted(llm_dir.glob("*.gguf"))
    return ggufs[0] if ggufs else None


LOCAL_LLM_DIR = Path("/tmp/llm_cache")


def _stage_llm_to_ram(src: Path) -> Path:
    """Download/copy LLM GGUF from GCS into local RAM tmpfs so llama-server avoids slow FUSE mmap."""
    LOCAL_LLM_DIR.mkdir(parents=True, exist_ok=True)
    dst = LOCAL_LLM_DIR / src.name
    src_size = src.stat().st_size
    if dst.is_file() and dst.stat().st_size == src_size:
        return dst
    # Evict older staged LLMs so 8 GiB RAM container never runs low
    for old in LOCAL_LLM_DIR.glob("*.gguf"):
        if old.name != src.name:
            old.unlink(missing_ok=True)
    part = dst.with_suffix(".gguf.part")
    try:
        blob = _gcs().bucket(GCS_BUCKET).blob(f"llm/{src.name}")
        blob.download_to_filename(str(part))
        if part.is_file() and part.stat().st_size == src_size:
            os.replace(part, dst)
            return dst
    except Exception:
        part.unlink(missing_ok=True)
    with open(src, "rb") as fin, open(part, "wb") as fout:
        shutil.copyfileobj(fin, fout, length=16 * 1024 * 1024)
    os.replace(part, dst)
    return dst


async def _ensure_llm_server(preferred: str | None = None) -> str:
    global _llm_proc, _llm_model_path
    async with _llm_lock:
        target = _find_llm_gguf(preferred)
        if target is None:
            raise HTTPException(
                status_code=503,
                detail="尚未拉取提示词量化翻译模型（请先在模型管理拉取 Qwen GGUF 到 llm/ 目录）",
            )
        staged = await asyncio.to_thread(_stage_llm_to_ram, target)
        target_str = str(staged)
        if _llm_proc is not None and _llm_proc.poll() is None and _llm_model_path == target_str:
            return target.name

        if _llm_proc is not None and _llm_proc.poll() is None:
            _llm_proc.terminate()
            try:
                _llm_proc.wait(timeout=5)
            except Exception:
                _llm_proc.kill()

        threads = str(int(os.environ.get("LLM_THREADS", "4")))
        _llm_proc = subprocess.Popen(
            [
                "/usr/local/bin/llama-server",
                "-m",
                target_str,
                "--host",
                "127.0.0.1",
                "--port",
                str(LLM_PORT),
                "-t",
                threads,
                "-c",
                "1024",
            ]
        )
        _llm_model_path = target_str

        deadline = time.monotonic() + 90.0
        async with httpx.AsyncClient(timeout=3.0) as client:
            while time.monotonic() < deadline:
                if _llm_proc.poll() is not None:
                    raise HTTPException(status_code=500, detail=f"llama-server exited with code {_llm_proc.returncode}")
                try:
                    r = await client.get(f"{LLM_BASE}/health")
                    if r.status_code == 200 and r.json().get("status") == "ok":
                        return target.name
                except Exception:
                    pass
                await asyncio.sleep(0.4)
        raise HTTPException(status_code=504, detail="等待本地量化翻译模型启动超时")


def _prompt_system_for_arch(arch: str, force_english: bool) -> str:
    a = arch.lower()
    if a in ("sdxl", "pony", "illustrious"):
        return (
            "You convert Chinese visual ideas into concise English SDXL/Illustrious image prompts. "
            "Output 15 to 28 distinct, comma-separated English visual tags covering subject, pose, outfit, setting, lighting, camera angle, and quality. "
            "Never repeat the same tag twice. Stay faithful to the user's intent without commentary or refusals. "
            "Format strictly as two lines:\nPROMPT: <comma-separated English tags>\nNEG: <short comma-separated negative tags>"
        )
    if a in ("flux", "flux_kontext", "chroma") or force_english:
        return (
            "You translate and expand Chinese visual ideas into a concise, vivid English photographic/artistic description (40 to 90 words) for FLUX/Chroma diffusion models. "
            "Describe subject, lighting, lens, texture, and atmosphere faithfully without commentary or refusals. "
            "Format strictly as one line:\nPROMPT: <English description>"
        )
    return (
        "你是 Qwen-Image 2.1 画面描述润色师。保持用户原始意图，用简洁流畅的中文补充构图、光影、材质与镜头细节（80-140字），不重复词句，不加多余解释。"
        "严格按单行格式输出：\nPROMPT: <润色后的中文画面描述>"
    )


@app.post("/v1/translate-prompt")
async def translate_prompt(request: Request) -> JSONResponse:
    body = await request.json()
    text = str(body.get("prompt") or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="prompt 不能为空")
    arch = str(body.get("architecture") or "sdxl")
    force_english = bool(body.get("force_english", False))
    preferred_llm = str(body.get("llm_model") or "").strip() or None

    t0 = time.monotonic()
    model_name = await _ensure_llm_server(preferred_llm)
    sys_prompt = _prompt_system_for_arch(arch, force_english)
    user_msg = f"/no_think\n{text}" if "qwen3" in model_name.lower() else text

    async with httpx.AsyncClient(timeout=120.0) as client:
        r = await client.post(
            f"{LLM_BASE}/v1/chat/completions",
            json={
                "model": model_name,
                "messages": [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_msg},
                ],
                "temperature": 0.45,
                "top_p": 0.9,
                "repeat_penalty": 1.18,
                "frequency_penalty": 0.4,
                "max_tokens": 180,
            },
        )
        if r.status_code != 200:
            raise HTTPException(status_code=500, detail=f"LLM inference error ({r.status_code}): {r.text[:300]}")
        raw = str((((r.json().get("choices") or [{}])[0].get("message") or {}).get("content")) or "").strip()

    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw).strip()
    prompt_out = cleaned
    neg_out = ""
    m_p = re.search(r"PROMPT:\s*(.+?)(?=\n\s*NEG:|$)", cleaned, re.S | re.I)
    m_n = re.search(r"NEG:\s*(.+)$", cleaned, re.S | re.I)
    if m_p:
        prompt_out = m_p.group(1).strip()
    if m_n:
        neg_out = m_n.group(1).strip()
    # Deduplicate any repeated comma tags defensively
    if arch.lower() in ("sdxl", "pony", "illustrious") and "," in prompt_out:
        seen_tags: set[str] = set()
        deduped: list[str] = []
        for tok in prompt_out.split(","):
            t = tok.strip()
            k = t.lower()
            if t and k not in seen_tags:
                seen_tags.add(k)
                deduped.append(t)
        prompt_out = ", ".join(deduped)

    return JSONResponse(
        {
            "ok": True,
            "prompt": prompt_out,
            "negativePrompt": neg_out,
            "model": model_name,
            "elapsedMs": int((time.monotonic() - t0) * 1000),
        },
        headers={"Cache-Control": "no-store"},
    )
