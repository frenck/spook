---
title: Spook for Home Assistant comes to VS Code
description: Edit Home Assistant in VS Code without SSH or Samba. Sign in, and open all your files, automations and dashboards. New in Spook 6.2, with GitHub Copilot support.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**In VS Code:** enter the address of your home, sign in, done. All your files, automations and dashboards, right in your editor.

**In your automations:** new conditions that know history, and triggers and conditions that know the weather. Was the back door open today? Is it going to freeze tonight? No templates needed.

## Home Assistant in VS Code

Some people just prefer an editor over a UI. If that is you: this one is for you.

**Spook for Home Assistant** is a free extension for Visual Studio Code. With it, you edit the files, automations, scripts and dashboards of your Home Assistant from VS Code, without SSH or Samba.

### The best part: just sign in

No SSH. No Samba. No file sharing. Enter the address of your home, sign in, and you are in.

And you get everything:

- **All your files.** The whole configuration folder of your home, to open, edit and search. Only the database, backups and the places where sign-ins are kept stay closed.
- **Your automations, scripts and scenes.** Also the ones you made in the UI. No scrolling through one long file: you open each one by name.
- **Your dashboards.** Also the ones you made in the UI, which were never in a file you could just open. With a live preview that changes while you type, or while your AI works on them. Or just drag a card in the preview, and watch the YAML change right under your nose.

It works on your computer, in your browser, and in Studio Code Server.

::screenshot{name="vscode-sidebar" alt="The Home Assistant sidebar in VS Code: a home with its automations, scripts, dashboards and scenes, and its devices and entities below."}
Everything you made in the UI, in a list.

::

[Install Spook in VS Code](/vscode-installation)

### It knows your home

Type the name of a light, and Spook fills in the rest. Point at a sensor, and you see its value. Next to a condition, you see if it is true right now.

::screenshot{name="vscode-hallway" alt="The Hallway light on motion automation in VS Code. Spook shows the current reading of 12 lx and a green check beside the condition."}
It is 12 lx in the hallway. The rule says below 20. So this one passes.

::

Do you make a mistake? Spook says so before you save, and most of the time he has a fix ready.

[More about editing](/vscode-editing) and [live values](/vscode-live-values)

### Edit your dashboard with a live preview

On the left the YAML, on the right your real dashboard: your theme, your own cards, the values of your home.

- **Type,** and the preview changes with you.
- **Let your AI do it,** and see what it makes of your dashboard. Not good? Undo.
- **Drag and drop** a card in the preview, or change it in its own dialog. The YAML follows, and your comments stay where they are.

Nothing changes in your home until you save. Select a light in the preview, and you only select its card. The light itself stays the way it is.

::screenshot{name="vscode-live" alt="A Hallway dashboard in VS Code: its YAML on the left, the real dashboard on the right. The cursor is on the card of the hallway light, and that card has an outline in the dashboard. A small ghost sits in the bottom corner."}

::

[More about dashboards](/vscode-dashboards)

### Why did my automation not run?

Open last night's run, and see on which line it stopped. Or ask what an automation would do right now. Spook tells you, step by step, and does not switch anything.

::screenshot{name="vscode-run" alt="A recorded run of the Hallway light on motion automation in VS Code. Beside the YAML: the trigger triggered, the light level condition passed, and the light action was reached."}

::

[More about debugging](/vscode-debugging)

### Rather let AI do it? GitHub Copilot knows Home Assistant now

Spook helps with that too. It already gives your AI agent over 200 tools to do its work in your home. That was the big one in Spook 6, and it works with ChatGPT, Claude, Copilot and Grok Bot.

Now GitHub Copilot in VS Code gets it all out of the box. Install the extension, open an automation, and ask:

> Could this leave the hallway light on after sunrise?

Copilot knows how Home Assistant works, sees what you are working on, and can check its own YAML before it shows it to you. Do you use the MCP server of Home Assistant? Then Spook connects Copilot to your home as well. No token to copy.

::screenshot{name="vscode-assistance" alt="Spook: AI Assistance… in VS Code, over an automation. It lists Home Assistant by Spook, the guided workflows, the home-assistant skill, the editing instructions, the editor tools, Copilot and MCP, and the skill for other apps."}
Everything Copilot gets from Spook, in one list.

::

[More about Copilot](/vscode-copilot)

## Conditions that know history

A normal condition looks at right now. These look back. Was the back door open today? No template, no extra helper.

::screenshot{name="condition-was" alt="The Was condition selected in the automation editor, checking whether the front door or the back door was open in the last hour."}
Only when the front door or the back door was open in the last hour.

::

| You want to know...                         | Use this                                                         |
| ------------------------------------------- | ---------------------------------------------------------------- |
| Was the back door open today?               | [Was](/other-features#was)                                       |
| Did the heater run less than 2 hours today? | [Time spent](/other-features#time-spent)                         |
| How often did the front door open?          | [How often](/other-features#how-often)                           |
| When did the dishwasher last run?           | [Last time](/other-features#last-time)                           |
| Was it warmer than 25 degrees today?        | [Value history](/other-features#value-history)                   |
| Did I use more power than last week?        | [Value history](/other-features#value-history), with Compared to |

[More about history](/other-features#history)

## Triggers and conditions that know the weather

Close the awning before the wind comes. Send a message when it is going to freeze tonight. Leave the sprinklers off when it is going to rain.

Spook looks at the forecast for you. There are eight, each as a trigger and as a condition: rain, snow, thunder, temperature, wind, UV, a dry stretch, and one for everything else.

::screenshot{name="trigger-temperature-expected" alt="The Temperature expected trigger selected in the automation editor, firing when the home forecast has a temperature below 0 °C tonight."}
It is going to freeze tonight. Time to cover the plants.

::

**When can the laundry go outside?** A new action finds the first stretch that stays dry long enough, and without too much wind.

::screenshot{name="action-spook-find-weather-window" alt="The Actions tool with Find a weather window 👻 performed for the home forecast, the next 12 hours, dry for 3 hours with wind below 40 km/h, and its response under it: the start and the end of the stretch."}

::

[More about the weather](/other-features#weather-expected)

## Also new

- **Automations that can never work.** Some steps load fine, and then fail every time. Spook now finds them, in your automations, scripts and scenes, and says what to change.
- **Matter.** Spook already told you when a Zigbee or Z-Wave device is offline. Now he does it for Matter too.
- **Your own repairs, with Ignore.** Do you make your own repairs with an automation? Now you can let people ignore them.
- **More room.** On a big screen, Spook's panel uses more of it.
- **Less work for your system.** Spook does less at startup, and no longer reads blueprints again that did not change.
- **In more languages.** Everything new is translated, in 37 languages.

## Get it

**Have Spook 6?** Update it, and you are done.

**New to Spook?** [This is how you install him](/installation). It takes a few minutes.

**For VS Code**, install the extension too: search for **Spook for Home Assistant** in the Extensions of VS Code. You sign in as an administrator. [This is how](/vscode-installation).

You need Home Assistant 2026.12.1 or newer.

../Frenck
