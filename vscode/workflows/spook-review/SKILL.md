---
name: spook-review
description: Review Home Assistant YAML in chat for bugs, edge cases or unintended behavior and suggest fixes. For read-only advice only. Use home-assistant for edits or live checks.
argument-hint: "Attach YAML and describe the intended behavior"
---

# Review configuration

Example: `/spook-review Could this leave the light on after sunrise?`

Work read-only. Never stage proposals. Do not edit files or call live services. Use the home-assistant skill's review and verification guidance if available.

1. Identify the revision under review. Prefer the selected draft over saved YAML. If only a status summary is visible, request the relevant redacted fragment. Never request secret values.
2. Compare intended behavior with actual branches, threshold boundaries, template fallbacks and overlapping runs. Use local validation only for the matching active buffer. Check dependencies before suggesting a change to shared logic.
3. Rank concrete defects by impact. For each, locate the field or line, give an input sequence that exposes the failure, propose the smallest correction and describe a regression check.

Explain the correction in prose unless asked for YAML. For a matching editor replacement, use spookValidateProposal on the exact correction with the current contextId from spookContext when available. Keep optional improvements separate. If no defect is evident, state what was covered and what remains uncertain.
