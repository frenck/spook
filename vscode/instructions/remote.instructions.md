---
name: Home Assistant · Configuration folder
description: Use when working in the configuration folder of a home, opened through Spook.
applyTo: "**/*.yaml,**/*.yml"
---

For `spook-config:` files, Auto Save may write directly to the connected home. For a requested editor fix, staging a diff is preview-only. For review or chat-only requests keep the answer in chat. Check the intended home and current file revision before an authorized edit.

Preserve includes and secret references. If the connection drops during a write, read back before retrying. Distinguish files written from configuration loaded. Do not reload or restart without authorization.
