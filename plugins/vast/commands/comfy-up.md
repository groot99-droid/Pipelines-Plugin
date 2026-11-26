---
description: Get ComfyUI running on a Vast instance you already rent (local-only, free-only)
---

Run `python "${CLAUDE_PLUGIN_ROOT}/scripts/comfy_up.py" <command> <instance_id>` with one of: `status`, `bootstrap`, `nodes`, `models --set video image audio 3d text`, `up`, `down`.

Each is a dry run that prints the exact shell until `--confirm`. Pass `--confirm` only after the author says yes to that step. It never rents, stops or destroys an instance. ComfyUI listens on 127.0.0.1 on the box and is reached through the ssh tunnel at `COMFY_URL=http://127.0.0.1:8188`. Models and nodes come from `comfy_models.json` (huggingface.co and github.com only; each is checked before use). Not yet run on a live box.
