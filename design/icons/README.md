# Icons that complete Material Design Icons

Spook's `spook:` set has the ghost, and the icons Material Design Icons misses: the `-off` it never drew, positions, objects of the modern home. They look like Material Design Icons, and are never inside `mdi:`.

Each icon here is one SVG file, in the folder of its family: `lights/pendant-lights.svg`. The file name is the icon name. The family is only where it is listed, never part of the name, so a name is unique over all families.

```sh
python3 design/icons/icons.py
```

That checks every drawing, on its own and next to the rest, then writes the set: the names and keywords into the integration and the paths for the dashboard bundle, a file a family, the icon browser and a picture of each for the website, the English keywords for Weblate, and a contact sheet of each batch in [`sheets/`](sheets). A test fails when one of those is stale, or a drawing breaks a rule below.

## Families

A family is a folder, and a group of the icon browser on the website: one of `GROUPS` in `icons.py`, like `lights`, `air-and-heat` or `measurements`, with its name in `documentation/locales/en.json` under `icons.groups`. A new family goes in both, and gets a folder. A family nobody drew in yet stays out of the browser, so the families can be there before their drawings. There is no `<group>` in a drawing: the folder says it.

Most files the script writes are one family, one batch or one icon. Two pull requests that draw in different families share only two of them: the icon browser and the English keywords, which hold every icon. Two in the same family share its two generated files as well. All of them are one icon a line, sorted, so git puts two pull requests together by itself, unless they add an icon in the same spot. Then take either side and run the script again.

## Twins and popular

The icon browser shows twins side by side: the drawings of one thing, in its states, modes and positions. `heat-pump-off`, `heat-pump-cool` and `heat-pump-alert` are twins of `heat-pump`, `window-shutter-10` to `window-shutter-90` of `window-shutter`. The script finds them from the name, see `twins` in `icons.py`: the words at the end that say a state (`STATES` and `MODES`) go, and a drawing that starts with a drawn name and has that name as a keyword is a kind of it, like `washing-machine-cotton`. A name gets the twins right by following the naming rules above. Each icon also gets the name a person reads, from its name: "Heat pump, off".

[`popular.txt`](popular.txt) is what the browser opens with: about two dozen icons that show what the set is for, picked by hand. The script refuses a name in it that is not drawn.

## Is the name taken?

Before drawing a batch, ask:

```sh
python3 design/icons/icons.py have heat-pump-off lantern pool-heater
```

It says of each name whether it is drawn here, being drawn on a branch of another drawing thread (as far as your last `git fetch` knows), taken by Material Design Icons or by the ghost, or free. A free name that is the keyword of an icon we have says so: look at that one first, it may be what you were about to draw. Without names it reads them from its input, one a line, so a batch can come straight out of a catalogue:

```sh
jq -r '<the names of the batch>' icon-ledger.json | python3 design/icons/icons.py have
```

## Drawn twice

At thousands of icons, two threads draw the same thing under two names. The lint compares what each drawing fills, sampled twice a unit, with every other drawing and with every Material Design Icon in `mdi/`:

- **The same as a Material Design Icon:** that one gets a keyword, not a drawing of ours.
- **The same as another drawing:** one of them goes. Unless one is meant to look like the other, like a quarter that looks like the step of ten it is closest to. That one says so: `<same-as>window-shutter-20</same-as>` in its metadata. A `same-as` that draws differently fails too.
- **The same keywords**, in any order, as another drawing: the picker cannot tell the two apart. Give each the words of its own.

"The same" is a speck apart at most: a few samples. `fan-speed-5` and `fan-speed-6` are fourteen apart, and fine.

## Draw to their rules

Read these first. They are the rules, not retyped here:

- How to draw: Google's rules for system icons, <https://m1.material.io/style/icons.html>. Material Design Icons asks its contributors for exactly that.
- How to name: Pictogrammers' guide, <https://pictogrammers.com/docs/guides/icon-naming/>.

What the lint holds you to:

- `viewBox="0 0 24 24"`, and exactly one `<path>`.
- Nothing on the path but its `d`: no stroke, transform, fill rule, style or opacity. A hole is a part wound the other way round.
- Inside the live area, 2 to 22, give or take 1. Material Design Icons goes over that edge by up to a unit itself, the slash most of all.
- A name of lower case words and hyphens. Not a name of the ghost's, and not a name or an alias of Material Design Icons 7.4.47, the version Home Assistant draws. `mdi/names.txt` has all of them.
- Keywords, and the icons it stands next to. No `<group>`: the folder is the group.

## The slash of an off icon

An off twin is preferred, not required. Measured from 129 Material Design Icons drawn with today's slash (`bell-off`, `briefcase-off`, `flag-off`, `folder-off`, `home-off`, `lock-off`, `power-plug-off`, `store-off`, `fridge-off`, `thermometer-off`, `track-light-off`, `water-boiler-off` and more), on the 24 grid:

- **The slash:** a band 1.8 wide, at 45 degrees, from the top left to the bottom right, square ends. Its corners: `1.11,3`, `2.39,1.73`, `22.11,21.46`, `20.84,22.73`.
- **The gap:** 1.8 wide, on the top right side of the slash only. Everything of the drawing between the slash and the line `x - y = 3.2` goes.
- **The bottom left side:** no gap. The drawing runs into the slash, and the two are one shape.

`SLASH` and `GAP` in `icons.py` are these numbers. Drawn that way, a derived icon matches its Material Design Icons twin to within half a square unit for 115 of the 129.

Start one from the Material Design Icon, in the family it goes in:

```sh
uv run design/icons/icons.py off air-and-heat/heat-pump
```

That writes `air-and-heat/heat-pump-off.svg`: the icon, the gap cut, the slash added, specks smaller than a quarter of a square unit dropped. Where an edge meets the gap at a shallow angle, the cut leaves a needle thinner than a pixel at 24: that goes too, up to where it is a unit wide. A base Material Design Icons never drew starts the same way, from its drawing here: `off pendant-lights` cuts `lights/pendant-lights.svg`, and the twin goes in its family and takes its keywords and neighbours along. A drawing that goes over the edge of the grid is shrunk until it fits, and says so. Then look at it on the contact sheet. A cut that leaves a sliver, or chops a detail into crumbs, gets fixed by hand in the SVG.

## Badges

Like Material Design Icons: an arrow, a check, a pause or a clock bottom right, like `mdi:coffee-maker-check`. An alert, account, question mark or star inside the icon or to the right. The drawing moves a unit to the left to make room, like `mdi:window-shutter-alert`, and is cut 2 clear of the badge, like `mdi:window-shutter-cog`.

## Positions

A number in a name is a position the way Home Assistant counts it for a cover: how far open, in percent. `window-shutter-25` is open a quarter, mostly closed. Fully open and fully closed are Material Design Icons' own: `window-shutter-open` and `window-shutter`.

Positions are not drawn by hand. `COVERS` in `icons.py` has a line per cover: its closed and open icon, where the curtain hangs, how far it rises, and the positions it gets. Then:

```sh
uv run design/icons/icons.py positions
```

That draws each position from the closed icon: the curtain rises into the top of the opening, and what rises past it is rolled in. The rise is rounded to whole units, so every edge lands on a pixel at 24. A test holds the files to what the step draws, and each step to looking different from the next one.

Not every cover rises. A sliding gate goes to the left, `direction` says so. An awning comes down out of its cassette: `extends` draws it from the open icon, `awning`, since there is no closed one. The louvres of a pergola turn: `tilts` moves each corner of a louvre a share of the way to where `pergola-open` has it. The disc of a valve turns as a whole: `turns` turns it a share of a quarter, from flat in `valve-closed` to upright in `valve-open`. A double garage has an `openings` box for each door.

Steps of ten need ten units of travel. The window shutter of Material Design Icons has nine, so its box goes two units deeper, the way a roll grows, and leaves ten. A garage door has six: enough for quarters, not for tens, so it stays at quarters. A quarter between two tens looks like the one further closed: `window-shutter-25` is `window-shutter-20`.

Somebody who drives an icon from a position takes 0 and 100 from Material Design Icons, and the rest from here:

```jinja
{% set step = (position / 10) | round | int * 10 %}
{{ 'mdi:window-shutter' if step == 0 else 'mdi:window-shutter-open' if step == 100 else 'spook:window-shutter-' ~ step }}
```

On a thing that fills, like a tank, the number is how full it is, the way `battery-50` counts. Full is the plain name, empty is the `-outline`, like `battery-outline`: `water-tank` and `water-tank-outline`.

On a fan, the number is a step of its speed: `fan-speed-4` goes on after Material Design Icons' `fan-speed-1` to `fan-speed-3`.

On a thing that counts, the number is how many: `advent-candles-2` has two of its four candles burning.

## Protocols and open projects

The protocols and open projects of the Home Assistant world are in, like Thread, KNX, Zigbee2MQTT and Node-RED. Each is the project's own mark, redrawn as one filled path at the size and weight of `mdi:zigbee` and `mdi:z-wave`. Take the shape from the project's mark, not from another icon set. A mark that needs its colours, or detail finer than 24 pixels holds, gets simplified the way Material Design Icons simplified its brand icons. Words under a mark go. When nothing recognisable is left, it stays out.

## What stays out

- Companies and their products: no car makers, TV channels, shops or parcel services, and not the shape of one maker's device. A pendant light is a thing, a lamp by its product name is not.
- Anything `mdi:` has under another name. That gets a keyword on our side at most, not an icon. That counts the logos the frontend of Home Assistant draws under `mdi:` itself, like `mdi:matter` and `mdi:esphome`.

## Keywords

The icon picker finds an icon by its name and its keywords, and half the "missing icons" people ask for are icons they could not find. So give every icon the words people search for: the thing, what else it is called (`airco`, `wallbox`, `rolladen`), the room it lives in, and the state (`off`).

They go in the file:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <metadata>
    <keywords>heat pump, hvac, heating, cooling, climate, off</keywords>
    <next-to>heat-pump, hvac-off, air-conditioner</next-to>
  </metadata>
  <path d="..."/>
</svg>
```

`next-to` names the Material Design Icons the icon is shown between on the contact sheet. `same-as`, only where it applies, names the drawing it is meant to look the same as. Copy them into `mdi/` first:

```sh
python3 design/icons/icons.py mdi heat-pump hvac-off air-conditioner
```

### In other languages

The picker searches in English, and in the language somebody uses Home Assistant in. `python3 design/icons/icons.py` writes the keywords of every icon into [`keywords/en.json`](keywords/en.json), one line each: the source for [Weblate](https://hosted.weblate.org/projects/spook/), which writes the other languages next to it. Never edit those by hand, and never `en.json` either: it comes from the drawings.

A translation is the words a language searches with, not a translation word for word: `rolluik` and `screen` in Dutch, as many as it takes. The dashboard bundle and the icon browser on the website load the English and the one language they need, nothing else. A language without a file yet is English only.

## The test

A batch gets a contact sheet of its own, in `sheets/`. Name it after the branch, without `frenck/icons-`:

```sh
python3 design/icons/icons.py sheet energy-2
```

That lists every drawing added or changed since `origin/main`, committed or not, in `sheets/energy-2.txt`, and writes `sheets/energy-2.svg`. Or name the icons yourself: `sheet energy-2 heat-pump-off pool-heater`. Every drawing is on a sheet, a test says so. A sheet stays, and is written again whenever a drawing on it changes.

Open the sheet. Each row is a new icon between its Material Design Icons neighbours, at 24 and at 48 pixels, light and dark, unmarked. The names above it say which one it was, for after.

**If you can pick the icon out of its row, it goes back.** A slash the shape touches on its top right side, a line thinner than its neighbours, a shape heavier than theirs: fix it, run the script, look again.

Names are forever once shipped: people save them in their configuration.

## A batch, start to end

1. `have` the names of the batch. Draw the free ones.
2. Put each in the folder of its family.
3. `python3 design/icons/icons.py sheet <batch>`, look at the sheet, fix, run it again.
4. `uv run pytest tests/test_icon_sets.py`.
