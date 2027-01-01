import folder_paths
import torch
import comfy.model_management
from aiohttp import web
from server import PromptServer


class EmptyQwen21LatentImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "width": ("INT", {"default": 1024, "min": 256, "max": 2048, "step": 32}),
                "height": ("INT", {"default": 1024, "min": 256, "max": 2048, "step": 32}),
                "batch_size": ("INT", {"default": 1, "min": 1, "max": 4}),
            }
        }

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "generate"
    CATEGORY = "latent/qwen"

    def generate(self, width, height, batch_size=1):
        w = max(256, round(int(width) / 32) * 32)
        h = max(256, round(int(height) / 32) * 32)
        latent = torch.zeros(
            [int(batch_size), 64, h // 16, w // 16],
            device=comfy.model_management.intermediate_device(),
        )
        return ({"samples": latent},)


@PromptServer.instance.routes.post("/nekodeck/refresh_models")
async def _refresh_models(_request):
    folder_paths.filename_list_cache.clear()
    return web.json_response({"ok": True})


NODE_CLASS_MAPPINGS = {
    "EmptyQwen21LatentImage": EmptyQwen21LatentImage,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "EmptyQwen21LatentImage": "Empty Qwen 2.1 Latent Image",
}
