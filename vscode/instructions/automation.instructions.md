---
name: Home Assistant · Automations
description: Use when designing, editing or debugging a Home Assistant automation.
applyTo: "**/*.yaml,**/*.yml"
---

Distinguish reacting to events from maintaining state. Check start, retrigger and cleanup separately. Can a condition block cleanup? Choose the mode by tracing a second trigger during a run. Consider manual overrides and unavailable inputs.

For timing, restarts or reloads, invoke the `home-assistant` skill and consult its design workflow before answering, even for a short question. Trace what survives the interruption, what can start a fresh interval and what happens if the deadline passes offline. If the skill is unavailable, remember that pending `for` intervals reset on restart or reload.

Preserve automation IDs and trigger IDs used by branches. Verify trigger data before templating.
