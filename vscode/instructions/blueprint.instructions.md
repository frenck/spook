---
name: Home Assistant · Blueprints
description: Use when authoring a Home Assistant blueprint definition or changing its public inputs.
applyTo: "**/*.yaml,**/*.yml"
---

Identify the blueprint domain and minimum Home Assistant version. Preserve existing input keys and check affected instances before changing defaults, selectors or required inputs. Match each selector’s output shape to its consumer, including lists and targets.

Use `!input` for YAML substitution. Bind an input to a variable before referencing it in Jinja where the domain supports variables. Check a minimal instance and one with optional inputs supplied. Keep the definition distinct from an instance using `use_blueprint`.
