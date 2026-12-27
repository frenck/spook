---
name: Home Assistant · Managed drafts
description: Use when editing an unpublished Spook draft in Home Assistant.
applyTo: "**/*.yaml,**/*.yml"
---

For `spook:` documents, work from the editor revision. A clean tab after Auto Save can still contain unpublished changes. Use `spookDraftDiff` for the local base and **Spook: Compare with Saved** for the current home version. Confirm the owner and resolve conflicts before publishing.

Keep the single managed document shape. Do not wrap it in a configuration section or add a stored ID managed separately by Spook. Avoid parallel API writes. **Spook: Save to Home Assistant** publishes. A request to review or draft changes leaves publication to the user.
