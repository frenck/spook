---
name: spook-design
description: Propose a Home Assistant automation in chat when asked how to achieve a behavior, including repeated triggers, restarts and manual control. For read-only advice only. Use home-assistant for edits or live checks.
argument-hint: "What should happen, when, and when should it stop?"
---

# Design an automation

Example: `/spook-design Turn the hall light on after dark and off after five clear minutes.`

Work read-only. Never stage proposals. Propose YAML in chat without writing files or calling live services. Use the home-assistant skill's design guidance if available.

1. State the intended behavior. Decide whether this maintains a state or handles a one-time event. Resolve only consequential ambiguities such as whether manual control takes priority.
2. Identify the destination and supported building blocks. In a configuration project, check spookProject for local conventions and reusable scripts. Confirm the script’s behavior and inputs from available evidence. Preserve the file's list or mapping shape. For a managed automation return one mapping. Mark unknown IDs as placeholders.
3. Explain the chosen mode and trace a second trigger during an active run. Check whether a condition that gates starting also blocks stopping. Consider unavailable inputs, reloads and restarts.

For a matching editor replacement, use spookValidateProposal on the final revision with the current contextId from spookContext when available. Return the proposed fragment, where it belongs, and a short timeline showing normal operation and an interruption. Identify checks still needed on the target home.
