---
name: spook-diagnose
description: Explain from a trace or symptoms why a Home Assistant automation or script failed to run, ran twice or stopped unexpectedly. For read-only advice only. Use home-assistant for edits or live checks.
argument-hint: "Expected result, time and a redacted trace excerpt"
---

# Diagnose one run

Example: `/spook-diagnose Why did the 19:00 notification stop at the light condition?`

Work read-only. Never replay actions, fire events or call live services. Use the home-assistant skill's diagnosis workflow when available.

1. Anchor the incident to its time, expected outcome and target. Use spookTrace for the active recording when available. It provides outcomes and lines. Use supplied redacted evidence for values. Keep today's sensor readings and unpublished changes separate.
2. Locate the first divergence. Check trigger, condition, chosen branch, cancellation or queue, rendered target and observed result in order. A missing trace alone cannot establish that the trigger failed.
3. Explain the evidence for the most likely cause and distinguish it from guesses. If evidence is insufficient, ask for one specific redacted trace field or a narrow observation that separates the leading explanations.

End with a minimal proposed correction if warranted and a way to confirm it on the next natural run.
