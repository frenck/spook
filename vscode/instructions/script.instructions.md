---
name: Home Assistant · Scripts
description: Use when writing or reviewing a Home Assistant script, its callers, inputs or response.
applyTo: "**/*.yaml,**/*.yml"
---

Check callers before changing a script’s fields, defaults, response or concurrency mode. Preserve field names and handle omitted values even when the editor marks a field required.

Use a direct script action when the caller must wait or capture a response. Use `script.turn_on` for independent execution and pass inputs under `data.variables`. Check what happens if the script is already running, a step fails or two callers share a target.

Distinguish a keyed script collection from one script body. A managed script takes one body with a sequence or blueprint reference.
