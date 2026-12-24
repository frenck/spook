# Spook for Home Assistant

**Open an empty VS Code window and connect to a remote Home Assistant instance.**
Edit the files of its configuration folder right in Explorer. Open automations, scripts, scenes and
dashboards created in the Home Assistant UI as YAML from the Home Assistant sidebar.
No SSH, Samba or local copy needed.

Already use YAML files? Link your configuration folder to edit the original files with suggestions from your home.

![Spook showing a hallway automation, its live light level of 12 lx and the passing condition in VS Code](showcase/hallway.png)

AI can write your automations. Spook shows whether they are right: in your home, next to the line, before you save. It works just as well when you write them yourself.

## Get started

1. Open the Command Palette with **Ctrl+Shift+P** or **⇧⌘P** on macOS and run **Spook: Open by Name…**.
2. Enter your Home Assistant address and sign in as an administrator. Connected editing requires the Spook integration. If it’s missing, Spook can guide you through setup.
3. Pick an automation, script, scene or dashboard by name. Edit your draft, then use **Spook: Compare with Saved** to review the changes. **Ctrl+S** or **⌘S** saves to Home Assistant. Auto Save keeps your draft local.

**Edit the files on your home without SSH or Samba.** Run **Spook: Open Configuration Folder** for the whole configuration folder of your home in Explorer. Open, create, rename, upload and download files. Saving writes directly to your home, also through Auto Save. Use the Home Assistant sidebar for UI-managed items and the Spook sidebar for repairs, logs and runs.

No home at hand? Run **Spook: Try the Hallway** to find the mistake in a practice automation, with a live check and a recorded run. It connects to nothing and saves nothing.

Already in Home Assistant? Choose **Open in VS Code** in the menu of an automation, script, scene or dashboard, in the full YAML editor, on a finding of Spook or on the X-ray of an automation or script, to jump straight to the saved item. In the template tool it takes your template to the scratchpad. **Open in Home Assistant** takes you back.

## Why did the hallway light turn on?

Follow a recorded run to the exact line where a condition passed or stopped the automation. Hover over the light sensor to see its current reading. At 12 lx, the hallway is below the 20 lx threshold. Preview the brightness template to see how bright the light would be without turning it on.

- **Find entities by name.** Type a friendly name and let Spook fill in the entity ID.
- **Ask why.** Right-click an entity and choose **Why Is It Like This?**, or an automation and choose **Why Did This Not Run?**. The answer comes from the records of your home, with **Show Line** to the action, trigger or condition.
- **Try it before it counts.** Right-click in an automation or script and choose **What Would This Do Now?** to read what it would do, step by step, with your home as it is or with values you make up. Nothing is switched.
- **Follow a script call.** Jump from an automation to the script it runs and check the inputs it expects.
- **See who uses it.** Above a script, a blueprint or a macro stands who uses it, by name when you select it. Change it so that one of them no longer fits, and Spook says so before you save.
- **See what a restart does.** Place the cursor in an automation and run **Spook: Simulate a Restart, Reload or Second Trigger…** to explore what happens halfway through a delay. Nothing runs.
- **Run it for real.** Right-click an automation or script, saved or in your own YAML files, and choose **Run Now…**. Spook first says what it does, with every door, lock and alarm by name.
- **Edit a dashboard.** Get suggestions for cards and review fixes for misspelled fields and broken view links. See the real dashboard beside your YAML while you type, and edit on either side.

## Use Copilot with Home Assistant

Open a Home Assistant automation in a trusted workspace and ask Copilot Chat “Could this leave the light on after sunrise?” Spook gives Copilot editing instructions, guided workflows and tools to check a suggestion, and none of those need a connection to your home. When you ask it to propose a change, you review the diff before you apply it, but an agent you let change your home can also save there directly.

[Read more about Copilot and Spook](https://spook.boo/vscode-copilot?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## Where your data goes

Everything goes to your own home. Nothing goes to anybody else.

- **Copilot** is different: what you ask it, and what it reads from your home, goes to the service behind your chat.
- **Links** open in your browser, and only when you select them.

**Spook: Connection Details** says the same, and [the website](https://spook.boo/vscode?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode) has the details. Something not right? **Spook: Report a Problem…** shows you what it would copy, and sends nothing.

## Prefer your own YAML files?

Edit file-backed automations, scripts, scenes and dashboards in their original files.
Open the folder containing `configuration.yaml` and run **Spook: Link Configuration to Home Assistant…**
for live suggestions, or work offline. Saving writes to the file. You decide when to reload Home Assistant.

[Read the full guide](https://github.com/frenck/spook/blob/main/vscode/GUIDE.md?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode) · [Report an issue](https://github.com/frenck/spook/issues)
