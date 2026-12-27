---
name: Home Assistant · Scenes
description: Use when editing a Home Assistant scene or planning state restoration.
applyTo: "**/*.yaml,**/*.yml"
---

Describe desired entity states and supported attributes in `entities`. Check the target’s capabilities and preserve quoted state strings. Keep delays, conditions and ordered actions in a script or automation. Activating a scene does not create an automatic undo.

For temporary changes, identify which entities need a snapshot and when to restore them. Consider overlapping runs, manual changes and restarts before promising restoration. Avoid copying read-only attributes or transient unavailable states into a permanent scene.
