---
name: spook-dashboard
description: Suggest a Home Assistant dashboard layout or explain why a card, resource or navigation link fails. For read-only advice only. Use home-assistant for edits or live checks.
argument-hint: "View or card, device and desired result or error"
---

# Build or troubleshoot a dashboard

Example: `/spook-dashboard Why does this Mushroom card work on desktop but fail on my phone?`

Work read-only. Give proposals in chat. Do not install resources, edit files, activate controls or call live services. Consult the home-assistant skill's dashboard and card guidance if available.

1. Identify the destination (card, view, dashboard or generated strategy), device and primary task. Preserve paths, layout and visibility rules.
2. For an error, distinguish an unregistered element from an empty entity state. Check the exact card type, installed version, resource registration and client loading evidence before suggesting reinstallation. For navigation, compare the dashboard URL and view path.
3. For a new layout, prefer existing supported cards. Label additional dependencies. Return only the fragment appropriate for the destination.

Give a narrow-screen check, an unavailable-state check and a way to verify navigation without triggering devices. Distinguish YAML review from actual rendering.
