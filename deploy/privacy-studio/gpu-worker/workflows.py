from __future__ import annotations

import os
import random
from pathlib import Path
from typing import Any

MODELS_ROOT = Path(os.environ.get("MODELS_ROOT", "/mnt/models"))
QWEN21_TURBO_SIGMAS = "1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0"


def _resolve_default_qwen3vl() -> str:
    te_dir = MODELS_ROOT / "text_encoders"
    preferred = [
        "qwen3vl_8b_w4a8.safetensors",
        "qwen3vl_8b_int8_convrot.safetensors",
        "qwen3vl_8b_bf16.safetensors",
    ]
    for name in preferred:
        if (te_dir / name).is_file():
            return name
    if te_dir.is_dir():
        for p in sorted(te_dir.glob("*qwen3*")):
            if p.is_file() and p.suffix.lower() in (".safetensors", ".gguf"):
                return p.name
    return "qwen3vl_8b_w4a8.safetensors"


def collect_workflow_files(wf: dict[str, Any]) -> list[tuple[str, str]]:
    """Extract all (subdir, filename) model weights referenced by a ComfyUI workflow graph."""
    key_to_subdir = {
        "ckpt_name": "checkpoints",
        "unet_name": "diffusion_models",
        "clip_name": "text_encoders",
        "clip_name1": "text_encoders",
        "clip_name2": "text_encoders",
        "vae_name": "vae",
        "lora_name": "loras",
        "control_net_name": "controlnet",
        "model_name": "upscale_models",
    }
    seen: set[tuple[str, str]] = set()
    files: list[tuple[str, str]] = []
    for node in wf.values():
        if not isinstance(node, dict):
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        for k, subdir in key_to_subdir.items():
            val = inputs.get(k)
            if isinstance(val, str) and val.strip():
                pair = (subdir, val.strip())
                if pair not in seen:
                    seen.add(pair)
                    files.append(pair)
    return files


def _round_dim(v: int, step: int = 32, lo: int = 256, hi: int = 2048) -> int:
    return max(lo, min(hi, round(int(v) / step) * step))


def _resolve_seed(seed: int | None) -> int:
    if seed is None or int(seed) < 0:
        return random.randint(1, 2**31 - 1)
    return int(seed)


def _chain_loras_model_only(
    wf: dict[str, Any],
    next_id: int,
    model_ref: list[Any],
    loras: list[dict[str, Any]],
) -> tuple[list[Any], int]:
    cur = model_ref
    for lora in loras:
        name = str(lora.get("name") or "").strip()
        if not name:
            continue
        strength = float(lora.get("strength_model", lora.get("strength", 0.8)))
        if abs(strength) < 1e-4:
            continue
        nid = str(next_id)
        next_id += 1
        wf[nid] = {
            "class_type": "LoraLoaderModelOnly",
            "inputs": {
                "model": cur,
                "lora_name": name,
                "strength_model": strength,
            },
        }
        cur = [nid, 0]
    return cur, next_id


def _chain_loras_full(
    wf: dict[str, Any],
    next_id: int,
    model_ref: list[Any],
    clip_ref: list[Any],
    loras: list[dict[str, Any]],
) -> tuple[list[Any], list[Any], int]:
    cur_m = model_ref
    cur_c = clip_ref
    for lora in loras:
        name = str(lora.get("name") or "").strip()
        if not name:
            continue
        sm = float(lora.get("strength_model", lora.get("strength", 0.8)))
        sc = float(lora.get("strength_clip", sm))
        if abs(sm) < 1e-4 and abs(sc) < 1e-4:
            continue
        nid = str(next_id)
        next_id += 1
        wf[nid] = {
            "class_type": "LoraLoader",
            "inputs": {
                "model": cur_m,
                "clip": cur_c,
                "lora_name": name,
                "strength_model": sm,
                "strength_clip": sc,
            },
        }
        cur_m = [nid, 0]
        cur_c = [nid, 1]
    return cur_m, cur_c, next_id


def _build_qwen21(req: dict[str, Any], ref_filenames: list[str], prefix: str) -> tuple[dict[str, Any], int]:
    wf: dict[str, Any] = {}
    seed = _resolve_seed(req.get("seed"))
    model_name = str(req["model"])
    comps = req.get("components") or {}
    clip_name = str(comps.get("clip_name") or _resolve_default_qwen3vl())
    vae_name = str(comps.get("vae_name") or "qwen_image_2.1_vae_bf16.safetensors")

    if model_name.lower().endswith(".gguf"):
        wf["1"] = {
            "class_type": "UnetLoaderGGUF",
            "inputs": {"unet_name": model_name},
        }
    else:
        wf["1"] = {
            "class_type": "UNETLoader",
            "inputs": {"unet_name": model_name, "weight_dtype": str(comps.get("weight_dtype") or "default")},
        }

    if clip_name.lower().endswith(".gguf"):
        wf["2"] = {
            "class_type": "CLIPLoaderGGUF",
            "inputs": {"clip_name": clip_name, "type": "qwen_image"},
        }
    else:
        wf["2"] = {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": clip_name, "type": "qwen_image", "device": "default"},
        }

    wf["3"] = {
        "class_type": "VAELoader",
        "inputs": {"vae_name": vae_name},
    }

    next_id = 10
    model_ref, next_id = _chain_loras_model_only(wf, next_id, ["1", 0], req.get("loras") or [])

    width = _round_dim(int(req.get("width") or 832), 32)
    height = _round_dim(int(req.get("height") or 1216), 32)

    enc_inputs: dict[str, Any] = {
        "clip": ["2", 0],
        "vae": ["3", 0],
        "prompt": str(req.get("prompt") or ""),
        "negative_prompt": str(req.get("negative_prompt") or ""),
        "resolution": 0 if ref_filenames else max(width, height),
    }

    if ref_filenames:
        megapixels = float(comps.get("megapixels") or 0.75)
        for idx, fname in enumerate(ref_filenames[:3], 1):
            load_id = str(next_id)
            scale_id = str(next_id + 1)
            next_id += 2
            wf[load_id] = {"class_type": "LoadImage", "inputs": {"image": fname}}
            wf[scale_id] = {
                "class_type": "ImageScaleToTotalPixels",
                "inputs": {
                    "image": [load_id, 0],
                    "upscale_method": "lanczos",
                    "megapixels": megapixels,
                    "resolution_steps": 32,
                },
            }
            enc_inputs[f"images.image_{idx}"] = [scale_id, 0]

    enc_id = str(next_id)
    next_id += 1
    wf[enc_id] = {"class_type": "TextEncodeQwenImage21", "inputs": enc_inputs}

    if ref_filenames:
        latent_ref = [enc_id, 2]
    else:
        lat_id = str(next_id)
        next_id += 1
        wf[lat_id] = {
            "class_type": "EmptyQwen21LatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        }
        latent_ref = [lat_id, 0]

    is_turbo = "turbo" in model_name.lower() or bool(comps.get("sigmas"))
    sigmas = str(comps.get("sigmas") or (QWEN21_TURBO_SIGMAS if is_turbo else "")).strip()
    steps = int(req.get("steps") or (8 if is_turbo else 20))
    cfg = float(req.get("cfg") if req.get("cfg") is not None else (1.0 if is_turbo else 2.5))
    sampler_name = str(req.get("sampler") or ("euler" if is_turbo else "euler_ancestral"))
    scheduler = str(req.get("scheduler") or "simple")
    denoise = float(req.get("denoise") if req.get("denoise") is not None else 1.0)

    sampler_id = str(next_id)
    next_id += 1
    if sigmas and (steps == 8 or bool(comps.get("sigmas"))):
        sel_id = str(next_id)
        sig_id = str(next_id + 1)
        next_id += 2
        wf[sel_id] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": sampler_name}}
        wf[sig_id] = {"class_type": "ManualSigmas", "inputs": {"sigmas": sigmas}}
        wf[sampler_id] = {
            "class_type": "SamplerCustom",
            "inputs": {
                "model": model_ref,
                "add_noise": True,
                "noise_seed": seed,
                "cfg": cfg,
                "positive": [enc_id, 0],
                "negative": [enc_id, 1],
                "sampler": [sel_id, 0],
                "sigmas": [sig_id, 0],
                "latent_image": latent_ref,
            },
        }
    else:
        wf[sampler_id] = {
            "class_type": "KSampler",
            "inputs": {
                "model": model_ref,
                "positive": [enc_id, 0],
                "negative": [enc_id, 1],
                "latent_image": latent_ref,
                "seed": seed,
                "steps": steps,
                "cfg": cfg,
                "sampler_name": sampler_name,
                "scheduler": scheduler,
                "denoise": denoise,
            },
        }

    dec_id = str(next_id)
    save_id = str(next_id + 1)
    wf[dec_id] = {
        "class_type": "VAEDecode",
        "inputs": {"samples": [sampler_id, 0], "vae": ["3", 0]},
    }
    wf[save_id] = {
        "class_type": "SaveImage",
        "inputs": {"images": [dec_id, 0], "filename_prefix": prefix},
    }
    return wf, seed


def _build_sdxl(req: dict[str, Any], ref_filenames: list[str], prefix: str) -> tuple[dict[str, Any], int]:
    wf: dict[str, Any] = {}
    seed = _resolve_seed(req.get("seed"))
    model_name = str(req["model"])
    comps = req.get("components") or {}

    wf["1"] = {
        "class_type": "CheckpointLoaderSimple",
        "inputs": {"ckpt_name": model_name},
    }
    model_ref: list[Any] = ["1", 0]
    clip_ref: list[Any] = ["1", 1]
    vae_ref: list[Any] = ["1", 2]

    next_id = 10
    custom_vae = str(comps.get("vae_name") or "").strip()
    if custom_vae:
        vid = str(next_id)
        next_id += 1
        wf[vid] = {"class_type": "VAELoader", "inputs": {"vae_name": custom_vae}}
        vae_ref = [vid, 0]

    model_ref, clip_ref, next_id = _chain_loras_full(wf, next_id, model_ref, clip_ref, req.get("loras") or [])

    clip_skip = int(comps.get("clip_skip") or -2)
    if clip_skip < -1:
        cs_id = str(next_id)
        next_id += 1
        wf[cs_id] = {
            "class_type": "CLIPSetLastLayer",
            "inputs": {"clip": clip_ref, "stop_at_clip_layer": clip_skip},
        }
        clip_ref = [cs_id, 0]

    pos_id = str(next_id)
    neg_id = str(next_id + 1)
    next_id += 2
    wf[pos_id] = {
        "class_type": "CLIPTextEncode",
        "inputs": {"clip": clip_ref, "text": str(req.get("prompt") or "")},
    }
    wf[neg_id] = {
        "class_type": "CLIPTextEncode",
        "inputs": {"clip": clip_ref, "text": str(req.get("negative_prompt") or "")},
    }

    width = _round_dim(int(req.get("width") or 832), 8)
    height = _round_dim(int(req.get("height") or 1216), 8)

    mode = str(req.get("mode") or ("i2i" if ref_filenames else "t2i"))
    if mode == "i2i" and ref_filenames:
        load_id = str(next_id)
        scale_id = str(next_id + 1)
        v_enc_id = str(next_id + 2)
        next_id += 3
        wf[load_id] = {"class_type": "LoadImage", "inputs": {"image": ref_filenames[0]}}
        wf[scale_id] = {
            "class_type": "ImageScale",
            "inputs": {
                "image": [load_id, 0],
                "upscale_method": "lanczos",
                "width": width,
                "height": height,
                "crop": "center",
            },
        }
        wf[v_enc_id] = {
            "class_type": "VAEEncode",
            "inputs": {"pixels": [scale_id, 0], "vae": vae_ref},
        }
        latent_ref = [v_enc_id, 0]
        default_denoise = 0.65
    else:
        lat_id = str(next_id)
        next_id += 1
        wf[lat_id] = {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        }
        latent_ref = [lat_id, 0]
        default_denoise = 1.0

    steps = int(req.get("steps") or 24)
    cfg = float(req.get("cfg") if req.get("cfg") is not None else 6.0)
    sampler_name = str(req.get("sampler") or "dpmpp_2m")
    scheduler = str(req.get("scheduler") or "karras")
    denoise = float(req.get("denoise") if req.get("denoise") is not None else default_denoise)

    samp_id = str(next_id)
    dec_id = str(next_id + 1)
    save_id = str(next_id + 2)
    wf[samp_id] = {
        "class_type": "KSampler",
        "inputs": {
            "model": model_ref,
            "positive": [pos_id, 0],
            "negative": [neg_id, 0],
            "latent_image": latent_ref,
            "seed": seed,
            "steps": steps,
            "cfg": cfg,
            "sampler_name": sampler_name,
            "scheduler": scheduler,
            "denoise": denoise,
        },
    }
    wf[dec_id] = {
        "class_type": "VAEDecode",
        "inputs": {"samples": [samp_id, 0], "vae": vae_ref},
    }
    wf[save_id] = {
        "class_type": "SaveImage",
        "inputs": {"images": [dec_id, 0], "filename_prefix": prefix},
    }
    return wf, seed


def _build_flux(req: dict[str, Any], ref_filenames: list[str], prefix: str) -> tuple[dict[str, Any], int]:
    wf: dict[str, Any] = {}
    seed = _resolve_seed(req.get("seed"))
    arch = str(req.get("architecture") or "flux").lower()
    is_chroma = arch == "chroma"
    is_kontext = arch == "flux_kontext" or ("kontext" in str(req.get("model") or "").lower())
    model_name = str(req["model"])
    comps = req.get("components") or {}

    if model_name.lower().endswith(".gguf"):
        wf["1"] = {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": model_name}}
    else:
        wf["1"] = {
            "class_type": "UNETLoader",
            "inputs": {"unet_name": model_name, "weight_dtype": str(comps.get("weight_dtype") or "fp8_e4m3fn")},
        }

    t5_name = str(comps.get("clip_name") or "t5xxl_fp8_e4m3fn_scaled.safetensors")
    clip_l_name = str(comps.get("clip_name_2") or "clip_l.safetensors")
    vae_name = str(comps.get("vae_name") or "ae.safetensors")

    if is_chroma:
        if t5_name.lower().endswith(".gguf"):
            wf["2"] = {"class_type": "CLIPLoaderGGUF", "inputs": {"clip_name": t5_name, "type": "chroma"}}
        else:
            wf["2"] = {"class_type": "CLIPLoader", "inputs": {"clip_name": t5_name, "type": "chroma"}}
    else:
        wf["2"] = {
            "class_type": "DualCLIPLoader",
            "inputs": {"clip_name1": t5_name, "clip_name2": clip_l_name, "type": "flux"},
        }

    wf["3"] = {"class_type": "VAELoader", "inputs": {"vae_name": vae_name}}

    next_id = 10
    model_ref, next_id = _chain_loras_model_only(wf, next_id, ["1", 0], req.get("loras") or [])

    pos_id = str(next_id)
    neg_id = str(next_id + 1)
    next_id += 2
    wf[pos_id] = {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": str(req.get("prompt") or "")}}
    wf[neg_id] = {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": str(req.get("negative_prompt") or "")}}

    pos_ref: list[Any] = [pos_id, 0]
    neg_ref: list[Any] = [neg_id, 0]

    if not is_chroma:
        guid_id = str(next_id)
        next_id += 1
        wf[guid_id] = {
            "class_type": "FluxGuidance",
            "inputs": {"conditioning": pos_ref, "guidance": float(comps.get("guidance") or 3.5)},
        }
        pos_ref = [guid_id, 0]

    width = _round_dim(int(req.get("width") or 832), 16)
    height = _round_dim(int(req.get("height") or 1216), 16)

    if ref_filenames and is_kontext:
        for fname in ref_filenames[:3]:
            load_id = str(next_id)
            scale_id = str(next_id + 1)
            venc_id = str(next_id + 2)
            ref_id = str(next_id + 3)
            next_id += 4
            wf[load_id] = {"class_type": "LoadImage", "inputs": {"image": fname}}
            wf[scale_id] = {"class_type": "FluxKontextImageScale", "inputs": {"image": [load_id, 0]}}
            wf[venc_id] = {"class_type": "VAEEncode", "inputs": {"pixels": [scale_id, 0], "vae": ["3", 0]}}
            wf[ref_id] = {
                "class_type": "ReferenceLatent",
                "inputs": {"conditioning": pos_ref, "latent": [venc_id, 0]},
            }
            pos_ref = [ref_id, 0]
        lat_id = str(next_id)
        next_id += 1
        wf[lat_id] = {
            "class_type": "EmptySD3LatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        }
        latent_ref = [lat_id, 0]
        default_denoise = 1.0
    elif ref_filenames:
        load_id = str(next_id)
        scale_id = str(next_id + 1)
        venc_id = str(next_id + 2)
        next_id += 3
        wf[load_id] = {"class_type": "LoadImage", "inputs": {"image": ref_filenames[0]}}
        wf[scale_id] = {
            "class_type": "ImageScale",
            "inputs": {
                "image": [load_id, 0],
                "upscale_method": "lanczos",
                "width": width,
                "height": height,
                "crop": "center",
            },
        }
        wf[venc_id] = {"class_type": "VAEEncode", "inputs": {"pixels": [scale_id, 0], "vae": ["3", 0]}}
        latent_ref = [venc_id, 0]
        default_denoise = 0.72
    else:
        lat_id = str(next_id)
        next_id += 1
        wf[lat_id] = {
            "class_type": "EmptySD3LatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        }
        latent_ref = [lat_id, 0]
        default_denoise = 1.0

    steps = int(req.get("steps") or (24 if is_chroma else 20))
    cfg = float(req.get("cfg") if req.get("cfg") is not None else (4.0 if is_chroma else 1.0))
    sampler_name = str(req.get("sampler") or "euler")
    scheduler = str(req.get("scheduler") or "simple")
    denoise = float(req.get("denoise") if req.get("denoise") is not None else default_denoise)

    samp_id = str(next_id)
    dec_id = str(next_id + 1)
    save_id = str(next_id + 2)
    wf[samp_id] = {
        "class_type": "KSampler",
        "inputs": {
            "model": model_ref,
            "positive": pos_ref,
            "negative": neg_ref,
            "latent_image": latent_ref,
            "seed": seed,
            "steps": steps,
            "cfg": cfg,
            "sampler_name": sampler_name,
            "scheduler": scheduler,
            "denoise": denoise,
        },
    }
    wf[dec_id] = {"class_type": "VAEDecode", "inputs": {"samples": [samp_id, 0], "vae": ["3", 0]}}
    wf[save_id] = {"class_type": "SaveImage", "inputs": {"images": [dec_id, 0], "filename_prefix": prefix}}
    return wf, seed


def build_workflow(req: dict[str, Any], ref_filenames: list[str], prefix: str) -> tuple[dict[str, Any], int]:
    arch = str(req.get("architecture") or "sdxl").lower()
    if arch == "raw_workflow":
        raw = req.get("workflow")
        if not isinstance(raw, dict):
            raise ValueError("raw_workflow requires a workflow object")
        return raw, _resolve_seed(req.get("seed"))
    if arch in ("qwen21", "qwen", "qwen_image"):
        return _build_qwen21(req, ref_filenames, prefix)
    if arch in ("sdxl", "pony", "illustrious"):
        return _build_sdxl(req, ref_filenames, prefix)
    if arch in ("flux", "flux_kontext", "chroma"):
        return _build_flux(req, ref_filenames, prefix)
    raise ValueError(f"Unsupported architecture: {arch}")
