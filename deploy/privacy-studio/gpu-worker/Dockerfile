FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_DISABLE_TELEMETRY=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    curl \
    ca-certificates \
    gcc \
    libc6-dev \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install PyTorch CUDA 12.6 runtime wheels (compatible with Cloud Run NVIDIA L4 Ada Lovelace)
RUN pip install --upgrade pip && \
    pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu126

# Clone ComfyUI + ComfyUI-GGUF (supports Qwen-Image 2.1, SDXL/Pony/Illustrious, FLUX/Kontext/Chroma + GGUF)
RUN git clone --depth 1 https://github.com/Comfy-Org/ComfyUI.git /app/ComfyUI && \
    pip install -r /app/ComfyUI/requirements.txt && \
    git clone --depth 1 https://github.com/leejet/ComfyUI-GGUF.git /app/ComfyUI/custom_nodes/ComfyUI-GGUF && \
    pip install -r /app/ComfyUI/custom_nodes/ComfyUI-GGUF/requirements.txt

# FastAPI + WebSocket wrapper deps
RUN pip install fastapi "uvicorn[standard]" httpx websockets pillow pyyaml

COPY extra_model_paths.yaml /app/extra_model_paths.yaml
COPY nekodeck_helpers /app/ComfyUI/custom_nodes/nekodeck_helpers
COPY workflows.py /app/workflows.py
COPY server.py /app/server.py

EXPOSE 8080

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8080", "--timeout-keep-alive", "300"]
