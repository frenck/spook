---
title: Spook comes to the UI & AI
description: Spook 6 is here, the free toolbox for Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: 'The sidebar of Home Assistant, with Spook selected. Next to it a big cyan ghost, arms up, laughing: "Boo! I live here now." Below: Spook 6 is here. Now in your UI & AI.'
---

**In the UI:** see what is going on in your home, fix what is wrong, and put new cards on your dashboard.

**In your AI:** ask ChatGPT, Claude, Copilot or Grok Bot. Why did that light turn on? What is broken? Can you fix it? With Spook, it can.

## Spook in your UI

### Is my home okay?

Select **Spook** in the sidebar, and you see one number. 100 means every check that counts is fine.

::screenshot{name="panel-hero-ring" alt="The top of Spook's panel: the ghost in a ring that is almost full, and the words I am 87 percent happy with your home."}
87 is pretty good. A few things left to fix.

::

Spook can check over 120 things. If your automations use something that is gone. If you have a backup. If a battery is almost empty. The more is wrong, the lower the number, and the sadder the ghost.

Under the number, he tells you what to fix first, with a button that takes you there.

::screenshot{name="panel-happiness-cheer" alt="What would cheer me up most: no automatic backups yet, plus 12 to my number, with a button that opens the backups."}
No backup yet? That one counts the most here: fix it, and 12 points come back.

::

[More about the number](/happiness)

### Too much? Tell Spook to shut up

Many of you asked for this one. Now you decide what Spook looks at, and what he leaves alone.

**Do not care about a check?** Switch it off. One by one, or a whole group at once.

::screenshot{name="panel-guide-checks" alt="The checks in Spook's panel, per group, like Alerts and Automations. Each check has a switch, and each group a button to switch all of it off."}

::

**Want to make an exception?** Like that one automation for the Christmas lights. Tell Spook to skip it, and he leaves it alone. This works for a device, a dashboard, or a whole room too.

::screenshot{name="panel-guide-skips" alt="What I skip, in the settings of Spook's panel: the office, the morning routine and the cameras dashboard are on the list. Each has a button to take it off again."}

::

[More about checks](/panel#checks) and [what Spook skips](/panel#what-i-skip)

### X-ray: look right through your home

See what is going on in every room. What is offline, which battery is almost empty, what uses power, and how everything is connected.

::screenshot{name="panel-xray" alt="X-ray: a house with three floors, a square for every device in each room, and the garden under the house. Next to it, the counts of the home and what is worth a look."}
Every square is a device. Crossed out is offline, half full is a low battery.

::

**Something not working?** See what it is, and in which room.

::screenshot{name="panel-xray-problems" alt="X-ray through the Problems lens. The Bedroom shows two devices that are not reachable, the Bathroom climate has its battery at 11 percent, and the Hallway shows the front door lock at 8 percent."}

::

**Where does all that power go?** See which room uses the most, right now.

::screenshot{name="panel-xray-energy-now" alt="X-ray through the Energy lens: how much power each room uses right now, and next to the house the total, 3.38 kilowatts, and what uses the most."}

::

**A device that keeps dropping off?** See how it is connected, and where the signal is weak.

::screenshot{name="panel-xray-connections" alt="X-ray through the Connections lens: the whole house with an icon for every device, and colored lines between them for Zigbee, Z-Wave, Wi-Fi and cable."}
Orange is Zigbee, blue is Z-Wave, green is cable.

::

**Replacing a lamp?** See which automations, scripts and dashboards use it, before you throw it out.

[More about X-ray](/xray)

### New cards for your dashboard

The cards come with Spook. There is nothing else to install: add a card to your dashboard, and they are in the list.

#### More buttons on your tiles

A tile is the small card for one device. Spook adds controls to it, so you do not have to open anything.

**Dim a whole room.** One slider for all the lights that are on. The lights that are off stay off.

::screenshot{name="area-dimmer-feature" alt="An area card of the living room and the tile of a lamp, each with a brightness slider under it."}
[Area dimmer](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Add your own buttons.** Here, a door lock with the lights next to it.

::::screenshot{name="action-buttons-feature" alt="The tile of a lock with three buttons under it: the floor lamp, the light strip, and movie night."}
[Action buttons](/action-buttons)

::::

:::

:::div

**Type something and send it** to a to-do list, a phone or a voice assistant.

::::screenshot{name="text-send-feature" alt="The tile of a shopping list with a text box and a send button under it. The box says Milk."}
[Text send](/text-send)

::::

:::

:::div

**Give a timer an extra minute.** The tea is not done yet.

::::screenshot{name="timer-adjust-feature" alt="The tiles of two kitchen timers. Tea runs, with buttons to take off or add minutes. Pasta is paused, and its buttons are gray."}
[Timer adjust](/timer-adjust)

::::

:::

:::div

**Pause an automation for an hour.** It comes back on by itself.

::::screenshot{name="automation-actions-feature" alt="Two automation tiles: one that is on, with buttons to run it and to snooze it for a while, and a snoozed one that says when it comes back."}
[Automation actions](/automation-actions)

::::

:::

:::div

**Set your alarm** right on the dashboard.

::::screenshot{name="time-set-feature" alt="Three tiles for an alarm, a wake up time and a departure, each with the time in a field under it and a button to save it."}
[Time set](/time-set)

::::

:::

:::div

**See how many lights are on.** Select the badge to see which ones.

::::screenshot{name="count-badge" alt="The count badge for the lights that are on, with the list of the three lights opened under it."}
[Count badge](/count-badge)

::::

:::

::

#### Cards that only show up when you need them

A battery is almost empty, or a device is gone for a day: then the card shows up. All good? Then you do not see it, and your dashboard stays clean.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="The batteries badge, and the card below it, listing the batteries that are running low."}
[Batteries](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="The unavailable devices badge, and the card below it, with a bedroom window sensor that has been gone for two days."}
[Unavailable devices](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="The failed integrations badge, and the card below it, listing an integration that did not set up, why, and a Reload button."}
[Failed integrations](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="The held automations badge, and the card below it, listing a snoozed automation with when it is back and a Wake button."}
[Paused automations](/held-automations-card)

:::

::

Rather not build anything? Add **the Spook dashboard**. It has all of these on one page.

::screenshot{name="spook-dashboard" alt="The Spook dashboard: badges on top, the happy ghost at 87 percent, then repairs, a failed integration, an unavailable device, low batteries and a snoozed automation, each in a card of its own."}
[The Spook dashboard](/spook-dashboard)

::

#### A wall of cameras

All your cameras on one page. When a camera sees something move, it goes to the top, big and live.

::screenshot{name="camera-wall" alt="The camera wall: a red Activity now section with the front door big and live, where somebody brings a parcel, then the living room, the hallway, the driveway and the garden as still images."}
Somebody is at the door with a parcel. [Camera wall](/camera-wall)

::

[All cards and badges](/dashboards)

### Help while you write code

You do not need code for Spook. But if you like YAML and templates, this one is for you.

Spook reads along while you type. When he sees a mistake, he says so, and often has a button to fix it.

::screenshot{name="editor-template-check" alt="The template tool with is_state on the hallway light and the state On. The hover says light.hallway_light is never On, asks if you meant on, and has a button Replace with on."}
A light is `on`, never `On`. With `On`, this template is never true, and the light gets the blame.

::

He also puts the name of a device behind its ID, so you know what you are looking at. And in the YAML of an automation, he shows if each condition is true right now.

::screenshot{name="editor-automation" alt="An automation in YAML. The name Living room temperature sits after the ID of the thermometer. The first condition has a green check in the gutter, the second an orange cross."}
The first condition is true right now, the second is not. So this automation would not run.

::

[More about the code editor](/code-editor)

### Over 40 themes

A theme changes the colors of Home Assistant, and sometimes the background too. You pick one in your profile. Some are calm, some are easier to read, and some are just silly.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="A dashboard in Home Assistant, wearing the Christmas theme, with Santa's sleigh crossing the moon, a snowman and a tree behind the cards."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="A dashboard in Home Assistant, wearing the Synthwave theme, with a neon sunset and palm trees behind the cards."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="A dashboard in Home Assistant, wearing the Cyberpunk theme, with a neon skyline behind the cards."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="A dashboard in Home Assistant, wearing the Halloween theme, with a ghost, pumpkins and a full moon behind the cards."}
Halloween. Of course.

:::

::

[See all themes](/themes)

### Over 4,000 new icons, and any other you like

Home Assistant comes with a lot of icons, but not for everything. Spook adds the missing ones, like a heat pump that is off, blinds that are half open, or a hedgehog house.

::screenshot{name="icons-tab" alt="The Icons page of Spook's panel: a search for house, a button per set with its count, and a grid of the houses in every set."}
Yes, really. A hedgehog house.

::

**Is yours not there?** Search over 450,000 free icons from Iconify, right inside Home Assistant. Pick one, and it is yours to use.

::screenshot{name="icons-iconify-dashboard" alt="A dashboard with two tiles for heaters, each with its own icon taken from Iconify."}
Two heaters, with icons from Iconify.

::

**Have your own?** Upload it. Your own logo works too.

[Browse the icons](/icons)

## Spook in your AI

Do you use ChatGPT, Claude, Copilot or Grok Bot? You can connect it to Home Assistant, and then ask it about your own home:

> Why did the hallway light turn on last night?

> Which batteries are almost empty?

> I want to rename this sensor. What will break?

> Make me an automation for the bathroom fan. Check it before you save it.

Without Spook, your AI knows little about how your home is put together. With Spook, it can look it up. There are now **215** things it can look up or do for you. In Spook 5, there were 9.

**What can it do for you?**

- **Explain.** Why a light turned on, or why an automation did not run.
- **Find.** Where a lamp is used, what is broken, or what uses the most power.
- **Build.** An automation, a script, or a whole dashboard.
- **Try it first.** See what an automation would do, without really doing it.
- **Clean up.** Give your devices a room, a label, or a better name.
- **Get ideas.** Ask what else your home can do. Spook has over a thousand ideas, and picks the ones that fit the devices you have.

### You are the boss

You choose what your AI may do with Spook. Every one of those 215 things has its own switch.

::screenshot{name="panel-agents-group" alt="The Energy group on the AI agents page of Spook's panel, opened, with a row per thing AI agents can do. Each has a switch, and a badge: Only looks, Can change things, or Can overwrite or remove things."}
The badge says how far it can go: only look, change things, or remove things.

::

Do you want your AI to look, but never change anything? Switch on **Only let AI agents look, never change** in Spook, and **Read-only** for Home Assistant's own tools. [This is how](/connect-your-ai-app#choose-what-it-may-do).

Only administrators can use this, and voice assistants do not get it. So no, the kids cannot delete your automations by shouting at the speaker.

You do not want AI near your home? Fine. Everything else in this post works without it.

You do? There are step-by-step guides for 16 AI apps. [Connect yours](/connect-your-ai-app)

## And 157 new actions

An action is something an automation does for you, like turning on a light. Spook 5 added 133 of them to Home Assistant. Spook 6 adds **290**. A few of the new ones:

| You want to...                                                 | Use this                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Wake up with a light that slowly gets brighter                 | [`light.fade`](/light#fade)                                            |
| Turn the fan on for 20 minutes, then off again                 | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Say "dinner is ready" loudly, then go back to the music volume | [`media_player.announce`](/media-player#announce)                      |
| Ask a question on your phone, with buttons to answer           | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Remember how the lights are now, and put them back later       | [`scene.snapshot`](/scene#snapshot)                                    |
| Run a script in half an hour                                   | [`script.run_in`](/script#run-in)                                      |
| Skip 30 seconds ahead                                          | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Install all updates in one go, except Home Assistant itself    | [`update.install_all`](/update#install-all-updates)                    |
| Let your own phone back in after too many wrong passwords      | [`http.unban_ip`](/http#unban-ip-address)                              |

You find them in the automation editor, between all the others. The ones with a 👻 behind their name are from Spook.

::screenshot{name="action-light-fade" alt="The Actions tool with Fade 👻 picked and filled in with an example."}
This one makes the bedroom lamp brighter, slowly, for half an hour. No code needed.

::

[All 290 actions](/actions)

## Also new

- **Help with new devices.** When Spook sees a device he knows on your network, and you have not set it up yet, he tells you which integration you need. [Discovery](/discovery)
- **Four new helpers.** [Count things](/count). Remember to [change the filter](/recurring-task). Show the door lock to guests, [without letting them open it](/read-only-copy). Turn [an attribute into a sensor](/attribute-as-sensor).
- **A new website.** You are looking at it. It has over 200 pages, in nine languages, and even the screenshots are in your language. Start with [the tour](/tour).

## Get it

**New to Spook?** [This is how you install him](/installation). It takes a few minutes.

**Have Spook 5?** Your automations keep working. Two things to know:

1. You need Home Assistant 2026.12.1 or newer.
2. Did you already use Spook with an AI app? Then you may have to select **Spook** once in the settings. [This is how](/updating#ai-agents-select-spook).

You do not see the new cards? Reload the page, or restart the app on your phone.

Then open Spook and look at your number. I am curious: what is yours?

../Frenck
