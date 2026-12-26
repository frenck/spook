---
name: Home Assistant · Templates
description: Use when writing Home Assistant Jinja, macros or template entities.
applyTo: "**/*.yaml,**/*.yml,**/*.jinja"
---

Identify the rendering context and expected result type. Check which variables exist in that trigger, action or macro. Prefer `states()`, `state_attr()` and `is_state()` for state access. Handle missing attributes, `unknown`, `unavailable` and a genuine zero separately. Never let a fabricated fallback reading drive a device.

For template entities, check what schedules updates and what availability should mean. For macros, preserve imports and the public signature. Test representative inputs and missing values. Rendering a snippet in isolation cannot establish the variables present during a real run.
