# Spook for Home Assistant

![A friendly cyan ghost beside the words: Home Assistant, right inside VS Code. No SSH. No Samba. Just sign in.](showcase/header.png)

**Some people just prefer an editor over a UI. If that is you: this one is for you.**

Enter the address of your home, sign in, and you are in. You get your configuration files, plus the automations, scripts, scenes and dashboards you made in the UI. All as YAML, all in VS Code, and it works fully remotely.

![A home in VS Code: its automations, scripts, dashboards and rooms on the left, the YAML of a Christmas dashboard in the middle, and the real dashboard on the right](showcase/dashboard.png)

## Drag a card. Watch the YAML change.

Your real dashboard sits next to your YAML: your theme, your custom cards, the values of your home. Type, and it changes with you. Drag a card, and the YAML changes right under your nose. Your comments stay where they are.

Nothing in your home changes until you save.

![A card is dragged to another place in the dashboard, and its YAML moves along. Then its name is changed in the YAML, and the card follows](showcase/live.png)

[More about dashboards](https://spook.boo/vscode-dashboards?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## It knows your home

Type the name of a light, and Spook fills in the entity. Point at a sensor, and you see its value. Next to a condition, you see if it is true right now.

It is 12 lx in this hallway. The rule says below 20. So this one passes.

![A hallway automation in VS Code. Spook shows the light level of 12 lx, the room it is in, and that the condition passes now](showcase/hallway.png)

Made a mistake? Spook says so before you save, and most of the time he has a fix ready.

[More about live values](https://spook.boo/vscode-live-values?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## Why did my automation not run?

Open last night's run, and see on which line it stopped. Really want to go wild? Set a breakpoint, pause the next run halfway, and look inside: the variables, the step, the line where it waits.

That one automation that never does what you expect is not going to win this battle.

![An automation paused on a breakpoint in VS Code, with its variables, its call stack and the line where it waits](showcase/debug.png)

- **Ask why.** Right-click an entity and choose **Why Is It Like This?**, or an automation and choose **Why Did This Not Run?**.
- **Try it before it counts.** **What Would This Do Now?** walks through your automation with your home as it is. Nothing is switched.

[More about debugging](https://spook.boo/vscode-debugging?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## GitHub Copilot knows Home Assistant now

Rather let AI do it? Open an automation in a trusted workspace, and ask Copilot:

> Could this leave the hallway light on after sunrise?

Copilot gets Spook's knowledge of Home Assistant out of the box, sees what you are working on, and can check its own YAML. Connect it to your home, and it gets over 200 tools to go with it. An agent you let change your home can also save there directly, so that part is up to you.

![The home of Frenck in VS Code: a dashboard as YAML, the welcome page of Spook, a chat with Copilot that is connected to the home, and a terminal of Home Assistant](showcase/jarvis.png)

_This one is my own home, by the way._

[More about Copilot](https://spook.boo/vscode-copilot?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## And there is more

- **All your files.** Open, search, create and rename everything in your configuration folder, right in Explorer. Only the database, backups and the places where sign-ins are kept stay closed.
- **See who uses it.** Above a script or a blueprint stands who uses it. Change it so that one of them no longer fits, and Spook says so before you save.
- **Jump in from Home Assistant.** Choose **Open in VS Code** in the menu of an automation, script, scene or dashboard. **Open in Home Assistant** takes you back.
- **Already have your YAML on your computer?** Link that folder, and get the same live help in your own files.
- **Works in Studio Code Server** and in your browser, too.

## Get started

1. **Install this extension.** You also need [Spook in your Home Assistant](https://spook.boo/installation?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode). Not there yet? The extension helps you with it.
2. Open the Command Palette with **Ctrl+Shift+P** (**⇧⌘P** on macOS) and run **Spook: Open by Name…**.
3. Enter the address of your home, sign in as an administrator, and pick an automation, script, scene or dashboard.

**Ctrl+S** (**⌘S**) saves an automation, script, scene or dashboard to your home. Auto Save only keeps your draft. Files in your configuration folder are the exception: Auto Save writes those to your home right away.

**Just looking?** Run **Spook: Try the Hallway**. There is a mistake in a practice automation, and you get to find it. It connects to nothing and saves nothing.

[Read the full guide](https://spook.boo/vscode?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode)

## Where your data goes

Everything goes to your own home. Nothing goes to anybody else.

- **Copilot** is different: what you ask it, and what it reads from your home, goes to the service behind your chat.
- **Links** open in your browser, and only when you select them.

**Spook: Connection Details** says the same. Something not right? **Spook: Report a Problem…** shows you what it would copy, and sends nothing. Or [report an issue](https://github.com/frenck/spook/issues).

![The ghost of Spook with a party hat: Happy automating! Spook is friendly. He is just a bit dead.](showcase/goodbye.png)

Spook is my personal pet project. It is not supported by the Home Assistant project.

../Frenck
