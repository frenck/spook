# Icons that complete Material Design Icons

Spook's `spook:` set has the ghost, and the icons Material Design Icons misses: the `-off` it never drew, positions, objects of the modern home. They look like Material Design Icons, and are never inside `mdi:`.

Each icon here is one SVG file. The file name is the icon name.

```sh
python3 design/icons/icons.py
```

That checks every drawing, then writes the set: the names and keywords into the integration, the paths for the dashboard bundle, the icon browser and a picture of each for the website, and [`contact-sheet.svg`](contact-sheet.svg). A test fails when one of those is stale, or a drawing breaks a rule below.

## Draw to their rules

Read these first. They are the rules, not retyped here:

- How to draw: Google's rules for system icons, <https://m1.material.io/style/icons.html>. Material Design Icons asks its contributors for exactly that.
- How to name: Pictogrammers' guide, <https://pictogrammers.com/docs/guides/icon-naming/>.

What the lint holds you to:

- `viewBox="0 0 24 24"`, and exactly one `<path>`.
- Nothing on the path but its `d`: no stroke, transform, fill rule, style or opacity. A hole is a part wound the other way round.
- Inside the live area, 2 to 22, give or take 1. Material Design Icons goes over that edge by up to a unit itself, the slash most of all.
- A name of lower case words and hyphens. Not a name of the ghost's, and not a name or an alias of Material Design Icons 7.4.47, the version Home Assistant draws. `mdi/names.txt` has all of them.
- Keywords, a group, and the icons it stands next to.

## The slash of an off icon

An off twin is preferred, not required. Measured from 129 Material Design Icons drawn with today's slash (`bell-off`, `briefcase-off`, `flag-off`, `folder-off`, `home-off`, `lock-off`, `power-plug-off`, `store-off`, `fridge-off`, `thermometer-off`, `track-light-off`, `water-boiler-off` and more), on the 24 grid:

- **The slash:** a band 1.8 wide, at 45 degrees, from the top left to the bottom right, square ends. Its corners: `1.11,3`, `2.39,1.73`, `22.11,21.46`, `20.84,22.73`.
- **The gap:** 1.8 wide, on the top right side of the slash only. Everything of the drawing between the slash and the line `x - y = 3.2` goes.
- **The bottom left side:** no gap. The drawing runs into the slash, and the two are one shape.

`SLASH` and `GAP` in `icons.py` are these numbers. Drawn that way, a derived icon matches its Material Design Icons twin to within half a square unit for 115 of the 129.

Start one from the Material Design Icon:

```sh
uv run design/icons/icons.py off heat-pump
```

That writes `heat-pump-off.svg`: the icon, the gap cut, the slash added, specks smaller than a quarter of a square unit dropped. Where an edge meets the gap at a shallow angle, the cut leaves a needle thinner than a pixel at 24: that goes too, up to where it is a unit wide. A base Material Design Icons never drew starts the same way, from its drawing in this folder: `off pendant-lights` cuts `pendant-lights.svg`, and the twin takes its keywords and neighbours along. A drawing that goes over the edge of the grid is shrunk until it fits, and says so. Then look at it on the contact sheet. A cut that leaves a sliver, or chops a detail into crumbs, gets fixed by hand in the SVG.

## Badges

Like Material Design Icons: an arrow or a clock bottom right, an alert, account, question mark or star inside the icon or to the right. The drawing moves a unit to the left to make room, like `mdi:window-shutter-alert`, and is cut 2 clear of the badge, like `mdi:window-shutter-cog`.

## Positions

A number in a name is a position the way Home Assistant counts it for a cover: how far open, in percent. `window-shutter-25` is open a quarter, mostly closed. Fully open and fully closed are Material Design Icons' own: `window-shutter-open` and `window-shutter`.

On a thing that fills, like a tank, the number is how full it is, the way `battery-50` counts. Full is the plain name, empty is the `-outline`, like `battery-outline`: `water-tank` and `water-tank-outline`.

On a fan, the number is a step of its speed: `fan-speed-4` goes on after Material Design Icons' `fan-speed-1` to `fan-speed-3`.

## What stays out

- Brands and logos, and the shape of one company's product. A pendant light is a thing, a lamp by its product name is not.
- Protocol marks, like Matter and Thread: trademarks with rules of their own.
- Anything `mdi:` has under another name. That gets a keyword on our side at most, not an icon.

## Keywords

The icon picker finds an icon by its name and its keywords, and half the "missing icons" people ask for are icons they could not find. So give every icon the words people search for: the thing, what else it is called (`airco`, `wallbox`, `rolladen`), the room it lives in, and the state (`off`).

They go in the file:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <metadata>
    <keywords>heat pump, hvac, heating, cooling, climate, off</keywords>
    <next-to>heat-pump, hvac-off, air-conditioner</next-to>
    <group>air-and-heat</group>
  </metadata>
  <path d="..."/>
</svg>
```

`group` is where the icon browser on the website files it: one of `GROUPS` in `icons.py`, like `lights`, `air-and-heat` or `measurements`. A new group goes in there, with its name in `documentation/locales/en.json` under `icons.groups`.

`next-to` names the Material Design Icons the icon is shown between on the contact sheet. Copy them into `mdi/` first:

```sh
python3 design/icons/icons.py mdi heat-pump hvac-off air-conditioner
```

### In other languages

The picker searches in English, and in the language somebody uses Home Assistant in. `python3 design/icons/icons.py` writes the keywords of every icon into [`keywords/en.json`](keywords/en.json), one line each: the source for [Weblate](https://hosted.weblate.org/projects/spook/), which writes the other languages next to it. Never edit those by hand, and never `en.json` either: it comes from the drawings.

A translation is the words a language searches with, not a translation word for word: `rolluik` and `screen` in Dutch, as many as it takes. The dashboard bundle and the icon browser on the website load the English and the one language they need, nothing else. A language without a file yet is English only.

## The test

Open the contact sheet. Each row is a new icon between its Material Design Icons neighbours, at 24 and at 48 pixels, light and dark, unmarked. The names above it say which one it was, for after.

**If you can pick the icon out of its row, it goes back.** A slash the shape touches on its top right side, a line thinner than its neighbours, a shape heavier than theirs: fix it, run the script, look again.

Names are forever once shipped: people save them in their configuration.
