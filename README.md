![Spook, your homie](https://raw.githubusercontent.com/frenck/spook/main/logos/logo_wordmark_catchphrase_2048x512.png)

# Your Home Assistant has ghosts. Spook finds them. 👻

Broken automations, forgotten devices, dead batteries, integrations that quietly gave up. Spook finds them before you trip over them, tells you how to fix them, and adds hundreds of extras to your Home Assistant: actions, helpers, themes, icons and more.

Free. No YAML. Set up in a few minutes.

[![GitHub stars](https://img.shields.io/github/stars/frenck/spook.svg?style=flat&label=stars)](https://github.com/frenck/spook/stargazers)
[![Downloads](https://img.shields.io/github/downloads/frenck/spook/total.svg)](https://github.com/frenck/spook/releases)
[![Latest release](https://img.shields.io/github/release/frenck/spook.svg)](https://github.com/frenck/spook/releases)
[![Home Assistant 2026.11 or newer](https://img.shields.io/badge/Home%20Assistant-2026.11%2B-41bdf5.svg)](https://spook.boo/installation)

![The Spook dashboard: the happy ghost at 87 percent, open repairs, a device that dropped off, low batteries and a snoozed automation.](https://raw.githubusercontent.com/frenck/spook/main/documentation/public/images/screenshots/en/light/readme-spook-dashboard.webp)

## Sound familiar?

- You renamed a lamp. Three weeks later you notice the hallway light stopped coming on at night.
- A sensor's battery died in March. You found out in June.
- An integration has been failing since the last update. Nobody told you.
- You wanted to pause an automation for the weekend, and ended up writing a helper, two automations and a template.

Home Assistant does not see most of this. Spook does.

## What you get

**🔍 It finds what is broken.** A hundred kinds of problems, in your automations, scripts, dashboards, groups and helpers. Each one lands on the repairs dashboard you already know: what is wrong, where, and how to fix it. Where Spook can fix it for you, it asks first. [See what it looks for](https://spook.boo/all-repairs)

**👻 It tells you how your home is doing.** One score from 0 to 100, with a mood on top. Is everything running, up to date, backed up and safe? Over 90 checks count, and the ghost tells you what would cheer him up most. [Spook's happiness](https://spook.boo/happiness)

**📊 Everything that needs you, on one page.** Add the Spook dashboard and you are done: repairs, failed integrations, devices that dropped off, low batteries, snoozed automations. A card disappears when there is nothing to say, so a healthy home is just a happy ghost. [The Spook dashboard](https://spook.boo/spook-dashboard)

**🛠️ Over 200 extra actions.** Snooze an automation for the weekend and have it come back on its own. Create areas, labels and helpers from an automation. Plus triggers like "a sensor fell silent", "an integration failed to set up" or "the last Friday of the month", and conditions like "only when a person started it". [Actions](https://spook.boo/actions), [triggers](https://spook.boo/triggers), [conditions](https://spook.boo/conditions)

**🧩 Helpers that save you a template.** Flip a switch the other way round. Fix a sensor that reads a degree too high. Count the lights that are on. Track a chore that comes back. [Helpers](https://spook.boo/helpers)

**📡 New device? Spook knows which integration it needs.** Plug in something that needs an integration from the Marketplace, and Spook spots it on your network, tells you what it is, and installs the right integration when you say so. [Discovering devices](https://spook.boo/discovery)

**🎨 Make it yours.** Over 30 themes, light and dark, from high contrast and colour blind friendly to Christmas. Plus `spook:` icons for the things Material Design Icons never drew, like a heat pump that is off or a shutter halfway down. [Themes](https://spook.boo/themes), [icons](https://spook.boo/icons)

**🤖 A sidekick for your AI app.** Connect ChatGPT, Claude, Copilot or another AI app you already use, and ask how the house is doing, where a lamp is used, or whether a draft automation will actually work. Spook answers. For administrators only, not for Assist, and you choose what it may do. [Connect your AI app](https://spook.boo/connect-your-ai-app)

## All of Spook, in one place

Spook's panel shows how happy the ghost is and why, everything Spook found with the checks to switch on and off, an X-ray of how your home hangs together, and Spook's tools. Its settings hold what to leave alone and what AI agents may do.

![Spook's panel: the ghost, 88 percent happy, what would cheer him up most, the six lenses of his score, and what Spook found.](https://raw.githubusercontent.com/frenck/spook/main/documentation/public/images/screenshots/en/light/readme-panel.webp)

Nothing to switch on: it all works the moment Spook is installed. Select **Spook** in the sidebar to open the panel. Only administrators see it.

## Safe to try

- **Free and open source.** No account, no subscription.
- **Finding problems changes nothing.** Where Spook offers to fix something, it asks first.
- **Easy to remove.** Uninstall Spook and what it added is gone. Automations that use its actions stop working, everything else stays as it was. [How to remove Spook](https://spook.boo/uninstalling)

> **Spook is not part of the Home Assistant project.** It is a community project, not made, endorsed or supported by the Home Assistant project, and it comes as-is, without warranty.

## Get Spook

You need Home Assistant 2026.11 or newer.

[![Open Spook in the Marketplace of your Home Assistant.](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=frenck&repository=spook&category=integration)

1. Find Spook in the Marketplace of your Home Assistant. Reading this in the Marketplace already? You are in the right spot.
2. Select **Install**.
3. Home Assistant takes you straight into setting up Spook. Select **Submit**, then **Finish**.

Done. Spook is haunting your home. [Your first ten minutes with Spook](https://spook.boo/usage) shows you where to look.

## Like Spook?

A ⭐ on [GitHub](https://github.com/frenck/spook) helps others find Spook. [Sponsoring Frenck](https://github.com/sponsors/frenck) keeps this ghost well fed. And his free bi-weekly [newsletter](https://frenck.dev/newsletter/) keeps your inner ghost well fed.

## More

- **Help:** questions, bugs and ideas, the [support page](https://spook.boo/support) tells you where to go.
- **Documentation:** everything Spook does, on [spook.boo](https://spook.boo).
- **Translating:** help Spook speak your language [on Weblate](https://hosted.weblate.org/engage/spook/), right from your browser.
- **Contributing:** start with the [development guide](https://spook.boo/development).
- **AI coding agents:** Spook ships an [agent skill](https://github.com/frenck/spook/tree/main/plugins/spook/skills/spook). In Claude Code: `/plugin marketplace add frenck/spook`, then `/plugin install spook@spook`.
- **License:** [MIT](https://github.com/frenck/spook/blob/main/LICENSE.md), copyright 2023-2026 Franck Nijhof.

Thanks to everyone who already contributed! ❤️

[![Spook's contributors](https://contrib.rocks/image?repo=frenck/spook)](https://github.com/frenck/spook/graphs/contributors)
