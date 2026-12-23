---
name: Home Assistant · Recorded runs
description: Use when explaining a recorded Home Assistant automation or script run in Spook.
applyTo: "**/*.yaml,**/*.yml"
---

Use `spookTrace` for the selected run. Asked does not say it worked. Find the first unexpected step. A false branch can be intentional. Check later visits, timeouts, cancellation and nested script calls before blaming the selected line.

For an ambiguous run across scripts, the primary agent may ask `Home Assistant by Spook` for one read-only second opinion. Pass only relevant redacted steps and expected behavior. Verify its interpretation. Respect requests to avoid delegation and never delegate recursively.

For authorized checks on the verified home, the primary agent can use `spook__automation_runs` for other runs or `spook__diagnose_automation` for related failures. Otherwise request only missing evidence. Separate recorded inputs from current states and unpublished edits. Never replay actions. Suggest a check for the next natural occurrence.
