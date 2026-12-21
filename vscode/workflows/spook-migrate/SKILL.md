---
name: spook-migrate
description: Plan a Home Assistant upgrade, rename or replacement in chat, including affected references, compatibility and rollback. For read-only advice only. Use home-assistant for edits or live checks.
argument-hint: "Current item or version and proposed replacement"
---

# Plan a migration

Example: `/spook-migrate Replace my watt sensor with one that reports kilowatts.`

Work read-only. Do not rename, install, delete, write files or call live services. Use the home-assistant skill's change workflow when available.

1. Identify the current and target versions or objects. Separate a display-name change from an identity change. Compare supported fields, units, states, attributes and device capabilities.
2. Map consumers in the relevant configuration. Use indexed counts only for a matching cursor position. Explicitly consider generated template IDs, blueprint inputs, dashboards, external reports and historical statistics. Label unverified dependencies.
3. For each affected consumer, show the smallest proposed change and expected equivalent behavior. Preserve strict threshold comparisons and convert units consistently.

Provide an ordered cutover plan with a rollback point. Require evidence that fresh data reaches consumers before retiring a source. Treat historical deletion separately.
