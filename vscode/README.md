# Spook for Home Assistant

**Open an empty VS Code window and connect to a remote Home Assistant instance.**
Edit shared YAML files right in Explorer. Open automations, scripts, scenes and
dashboards created in the Home Assistant UI as YAML from the Home Assistant sidebar.
No SSH, Samba or local copy needed.

Already use YAML files? Link your configuration folder to edit the original files with suggestions from your home.

![Spook showing a hallway automation, its live light level of 12 lx and the passing condition in VS Code](showcase/hallway.png)

## Get started

1. Open the Command Palette with **Ctrl+Shift+P** or **⇧⌘P** on macOS and run **Spook: Open by Name…**.
2. Enter your Home Assistant address and sign in as an administrator. Connected editing requires the Spook integration. If it’s missing, Spook can guide you through setup.
3. Pick an automation, script, scene or dashboard by name. Edit your draft, then use **Spook: Compare with Saved** to review the changes. **Ctrl+S** or **⌘S** saves to Home Assistant. Auto Save keeps your draft local.

**Edit remote files without SSH or Samba.** Run **Spook: Open Remote Configuration…** to browse the actual YAML files your home shares in Explorer. Save writable files directly to your home, including through Auto Save. Use the Home Assistant sidebar for UI-managed items and the Spook sidebar for repairs, logs and runs.

Already in Home Assistant? Choose **Open in VS Code** in the full YAML editor to jump straight to the saved item.

## Why did the hallway light turn on?

Follow a recorded run to the exact line where a condition passed or stopped the automation. Hover over the light sensor to see its current reading. At 12 lx, the hallway is below the 20 lx threshold. Preview the brightness template to see how bright the light would be without turning it on.

- **Find entities by name.** Type a friendly name and let Spook fill in the entity ID.
- **Follow a script call.** Jump from an automation to the script it runs and check the inputs it expects.
- **Edit a dashboard.** Get suggestions for cards and review fixes for misspelled fields and broken view links.

## Use Copilot with Home Assistant

Open a Home Assistant automation in a trusted workspace and ask Copilot Chat “Could this leave the light on after sunrise?” No special agent or slash command is required. Spook offers editing instructions for Home Assistant YAML and Jinja templates. In VS Code 1.109 and newer, Copilot can also choose the **home-assistant** skill and guided workflows based on your question. These work without connecting to your home.

Select YAML and choose **Spook: Ask Copilot…** or choose **Explain with Copilot…** on a failed trace step. Review the question and any context VS Code includes before you send it.

Open a repair or log entry and choose **Fix with Copilot…** to put an editable draft directly in Chat. Review the excerpt and any attachments before sending. Refresh **Repairs and Logs** to check for changes.

For a proposed edit, choose **Spook: Ask Copilot…** → **Propose a fix for review**. Select the range to replace first, or leave the selection empty for a whole document. When Copilot uses `#spookStageProposal`, choose **Review** to compare the diff and local findings before applying. For a code block in Chat, use **Spook: Review YAML Proposal from Clipboard…**. Remote configuration files are preview-only.

To explore what happens if Home Assistant restarts during a delay, place the cursor in an automation and run **Spook: Simulate a Restart, Reload or Second Trigger…**. This works locally without Copilot.

Editor tools are enabled by default in trusted workspaces. Spook requests confirmation through VS Code before sharing a summary. Turn off `spook.ai.editorTools` in User Settings to disable them. Try “Check this proposed change without editing the file” with `#spookValidateProposal`, or open a recorded run and ask “Where did this stop?” with `#spookTrace`.

In sessions that support subagents, Copilot can ask **Home Assistant by Spook** for an independent review of a complex change or failure. You can also select the specialist directly in the agent picker. Run **Spook: AI Assistance…** to preview workflows such as `/spook-review`, check tool availability or set up live access through MCP. With a home connected, choose **Spook agent tools** to inspect what that home permits. MCP settings and Copilot tool selection can narrow the list further.

## Prefer your own YAML files?

Edit file-backed automations, scripts, scenes and dashboards in their original files.
Open the folder containing `configuration.yaml` and run **Spook: Link Configuration to Home Assistant…**
for live suggestions, or work offline. Saving writes to the file. You decide when to reload Home Assistant.

[Read the full guide](https://github.com/frenck/spook/blob/main/vscode/GUIDE.md?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode) · [Report an issue](https://github.com/frenck/spook/issues)
