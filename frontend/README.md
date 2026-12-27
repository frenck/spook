# Spook's frontends

Two frontends, one workspace:

- `dashboard/`: the cards, card features, badges and strategies for
  dashboards. Lit, built into one ES module that Home Assistant loads on
  every page.
- `panel/`: Spook's own panel, for settings and status. Vue with Nuxt UI,
  loaded in an iframe when someone opens it.
- `shared/`: what both use. The types of `hass`, the websocket commands,
  the strings.

Both build into the integration, `custom_components/spook/static/`, which
Spook serves at `/api/spook/static/`. That directory is not in git: a release
builds it. Without it, Spook runs as a backend only.

## Commands

From `frontend/`, with the Node.js version in `.nvmrc`:

```bash
npm ci                  # install
npm run lint            # ESLint and Prettier
npm run format          # fix what lint can fix
npm run typecheck       # TypeScript, the .vue files too
npm run test            # Vitest, all three packages
npm run build           # both frontends, into the integration
npm run build:release   # what a release ships: both frontends
npm run size            # the dashboard bundle against its budget, after a build
npm run canary          # what Spook leans on in Home Assistant's code editor, menus and repairs, on its dev branch
npm run home-assistant  # a Home Assistant with Spook from this checkout
cd panel && npm run dev # the panel on its own, on http://localhost:5173, without hass
```

CI runs all of them but the canary and the last two, on every pull request
that touches `frontend/`. The canary runs daily, and on every pull request that touches
Spook's part of the code editor, Open in VS Code in the menus, or how the panel
opens a repair: see `scripts/check-code-editor.ts`.

A build writes a `.br` and a `.gz` next to every script, stylesheet, SVG and
JSON file. Home Assistant compresses nothing it serves for Spook: it sends
one of those in place of the file when the browser takes it, and the file
itself otherwise. Any `vite build` writes them, `--watch` included, so a
stale one never sits next to a fresh file.

## Adding things

### A dashboard element

One file in `dashboard/src/elements/`, with a default export made by
`defineCard`, `defineCardFeature` or `defineBadge` from
`dashboard/src/registration.ts`. The entry finds every file in that directory
and registers it.

One thing does list them: the agent skill, for AI agents that write a
dashboard. Say in `script/skill/cards.yaml` when to use the element and what
each option takes, and run `script/generate_skill.py`. A test fails without
it, and when an option is added or goes. The same for a strategy.

```ts
import { LitElement, html } from "lit";
import { defineCardFeature } from "../registration";

class SpookAutomationActionsFeature extends LitElement {
  render() {
    return html`...`;
  }
}

export default defineCardFeature({
  tag: "spook-automation-actions-feature",
  element: SpookAutomationActionsFeature,
  name: "Automation actions",
  isSupported: (hass, context) =>
    context.entity_id?.startsWith("automation.") ?? false,
});
```

- Only the files directly in `elements/` count. What an element needs on the
  side goes in a directory of its own next to it, like
  `elements/automation-actions/`.
- The entry is in the bundle every user downloads on every page. What it
  imports statically comes along. `npm run size` adds it all up and fails
  over 51 KB gzipped. Lit itself costs about 6 KB.
- Element classes stay in that bundle: Home Assistant creates an element by
  its tag, and a tag defined late can show as a configuration error. Behind
  an `import()` goes what Home Assistant asks for through an async call (an
  icon set, a strategy's `generate`, an editor form from `getConfigForm`),
  and any asset, data or dependency over 2 KB gzipped that the first render
  does not need. That puts it in a chunk
  of its own, which loads when the element needs it, like the ghost in
  `elements/common/`.
- A chunk like that imports nothing the bundle has. If it does, Rolldown
  moves what the two share into a third file, and every page loads that one
  too. `npm run size` says how many files a page loads.
- Decorators like `@property` work the way Lit documents them for
  TypeScript: `experimentalDecorators` in `dashboard/tsconfig.json`.
- Registering twice is safe. The bundle can end up on a page twice, like
  from the page and from a dashboard resource for Cast.

### A dashboard or section strategy

One file in `dashboard/src/strategies/`, with a default export made by
`defineDashboardStrategy` or `defineSectionStrategy` from
`dashboard/src/registration.ts`. The entry finds it like it finds the
elements, and lists it in `window.customStrategies`: the new dashboard dialog
shows the dashboard ones, the add section dialog the section ones.

The element is a class with static methods, which Home Assistant calls
without ever creating it: `generate(config, hass)` returns the dashboard or
the section, `shouldRegenerate` says whether a change in the home needs a
new one. The Spook dashboard (`strategies/spook.ts`) and its sections
(`strategies/common/section.ts`) put Spook's cards on it as they are, and
never regenerate: the cards follow the home by themselves. What they hand out
is in `strategies/spook/layouts.ts`.

The camera wall (`strategies/camera-wall.ts`) is the other kind: it reads
the home, so Home Assistant makes it again when an entity, a device, an area
or a floor changes, and it has settings. A strategy's settings are an
element of its own, from `getConfigElement`: Home Assistant never asks a
strategy for `getConfigForm`. Its editor puts Home Assistant's `ha-form` in
a plain element. Only the definition sits in the bundle; the wall and its
editor load behind an `import()`, and get Spook's strings handed in, so the
chunk imports nothing the bundle has.

### An icon set

One file in `dashboard/src/icons/`, with a default export made by
`defineIconSet` from `dashboard/src/icon-loader.ts`. The entry finds it like
it finds the elements, and puts it in `window.customIcons`: the frontend's
hook for icon sets, there since 2020 and used by every icon integration, but
not in the developer docs.

- Nothing of a set loads with the bundle but its definition. The paths come
  from chunks behind `import()`, loaded the first time an icon of that chunk
  shows. The list for the icon picker loads when the picker opens. A big
  set hands over where its chunks start behind an `import()` too, like
  `spook:` does: that table grows with every icon drawn, and loads with the
  first one shown.
- A chunk holds the names from its `from` up to where the next one starts,
  compared the way JavaScript compares strings. A few icons are one chunk
  from `""`; a set of thousands is cut in several, and nothing else changes.
  The icon picker lists icons in that same order, so scrolling through a set
  loads its chunks one after the other.
- A chunk is plain JSON, `{ "name": "path" }`, and imports nothing.
- An icon is one path, filled with the colour of the text around it: no
  strokes, no second colour. A hole is a part wound the other way round.
- The prefix and every name are forever once shipped, like a tag.
- Spook's repairs judge icons too. A set they should know about needs its
  names where the integration can read them, like `spook:` has.

The `spook:` set is the ghost, drawn in code in `design/spook/icons.py`, and
the icons Material Design Icons misses, one SVG file each in a family folder
of `design/icons/`. `python3 design/icons/icons.py` writes the whole set
after changing either, a file a family, so drawing threads working at the
same time stay out of each other's files: the names into the integration
(`custom_components/spook/icon_sets/spook/`), the paths next to the set
(`dashboard/src/icons/spook/`), a picture of each and the icon browser for
the website, the English keywords Weblate translates, and a contact sheet a
batch. A test fails when they are stale, or a drawing breaks a rule of
`design/icons/README.md`.

The build puts the families back together (`scripts/spook-icons.ts`, as
`virtual:spook-icons`): the list for the picker in one chunk, and the paths
cut by the alphabet into chunks of about 16 KB, some 5 KB gzipped. At 2,500
icons that is about 60 chunks: a dashboard with ten icons loads at most ten
of those, where one chunk of the whole set would be over 300 KB. The bundle
itself carries only where each chunk starts: 1.3 KB gzipped at 2,500.

The picker gets the English keywords and those of the user's language, read
from `hass.language` when it asks: one chunk a language, in
`icons/spook/list.ts`.

The `my:` set is the SVG files in `spook/icons/` of the user's
configuration. The browser never gets a file: the integration reads them
(`custom_components/spook/icons/local_icons.py`), keeps the path data, and hands
out only that, with `spook/local_icons/list`. Its one chunk loads from that
command instead of an `import()`, and asks over `window.hassConnection`,
because the frontend asks a set for an icon without handing it `hass`. An
icon there can have a `viewBox` of its own: a chunk's value is then
`{ path, viewBox }` instead of the path.

### A panel page

One `.vue` file in `panel/src/pages/`. By default the file name is the route.
`pages/index.vue` is `/`. In `panel/src/routes.ts`, pages that moved get
their new address and their old address redirects there. Nuxt UI's
components (`UButton`, `UCard`) and composables (`useToast`) are there
without importing them. What comes from `vue` and `vue-router` is imported
as usual.

Icons are Material Design Icons, like Home Assistant's own, written the way
the website writes them: `i-mdi-ghost`. The ones the panel uses go into the
build. Nothing fetches an icon from the internet: a Home Assistant can be
offline.

- The build finds a name in a page or in a `.ts` file under `src/`. Write it
  out whole: a name put together while the panel runs, like
  `` `i-mdi-${name}` ``, is not found. `tests/icons.test.ts` fails on a name
  in the code that the build does not carry.
- An icon of Spook's own set is a component: `spookIcon(name, path)` from
  `src/spook-icons.ts`, with the path from `virtual:spook-icon/<name>`.
  That brings along only that icon, and a name the set does not have fails
  the build. Nuxt UI draws a component wherever it takes an icon name.
- An icon somebody picked, like a sidebar item's, is not in the build:
  `HomeAssistantIcon.vue` draws it from Home Assistant, and
  `IconPicker.vue` is the field to pick one. Home Assistant's own `ha-icon`
  does not work in the panel's iframe. See `src/home-assistant-icons.ts`.

What a page gets from Home Assistant:

- `useHass()` from `src/hass.ts`: the newest `hass`, a ref that changes
  whenever Home Assistant sends a new one. Read `hass.value` inside a
  `computed` or the template, never once at the top.
- `useStrings()` from `src/composables/strings.ts`: the panel's strings. The
  shell loads them before any page shows.
- `navigateInHomeAssistant(path)`: opens a page of Home Assistant itself, like
  Settings, Repairs. A plain link would open it inside the panel's iframe.
  Give the button a real `href` too, so a middle click opens a tab.
- Dark and light: nothing to do. `src/theme.ts` follows Home Assistant, and
  Nuxt UI's own colour mode is off.

How it loads: Home Assistant creates `<spook-panel>` (`src/main.ts`) in an
iframe and hands it `hass`. That element mounts the Vue app and links the
stylesheet. The build is one script with no chunks: Home Assistant asks for
the entry with the version in its query string, and a chunk would import it
back without one, loading a second copy of the panel. CI checks it stays one
file.

The colours, fonts and shadows come from `design/tokens.css`, the file the
website imports too. The ghost is `design/spook/spook.svg` with its faces in
`spook.css`, through `src/components/SpookGhost.vue`.

### A websocket command

Two small files, one on each side:

- The command itself, in the integration:
  `custom_components/spook/ectoplasms/<domain>/websocket/<name>.py`. See
  `custom_components/spook/base/websocket.py` for how.
- Its twin in `shared/src/websocket/<name>.ts`: the shape of its answer, and
  a function that asks it with `callSpookCommand`. `info.ts` is the example.
  A command only the extension for VS Code asks has no twin here: its client
  is in `vscode/`.

Import it by its path, `@spook/shared/websocket/<name>`. There is no index
file to add it to.

A command called while Spook reloads fails with `not_loaded`. Check for that
with `isNotLoaded`, and ask again later.

### A string

Strings live in `custom_components/spook/translations/en.json`, under
`config_panel`, for both frontends. Load them once with `loadTranslations`
from `@spook/shared/localize`, and read one with
`localize(hass, "repairs.title")`. Only `en.json` is edited by hand: Weblate
owns the other languages. A new string needs a Weblate pass before a release.

## Dependencies

Everything both frontends are going to need is installed. A thread that
wants a new dependency asks first. Every package is one more to keep up to
date, and two threads that each add one fight over `package-lock.json`.

## Naming

These are rules, and forever once shipped: they end up in people's
dashboards, settings and automations, and a rename breaks them.

- **Custom element tags** start with `spook-` and end in what they are:
  `-card`, `-feature` or `-badge`, like `spook-automation-actions-feature`.
  The types in `registration.ts` refuse anything else. A dashboard says the
  tag with `custom:` in front, `type: custom:spook-automation-actions-feature`:
  Home Assistant strips `custom:` and creates the element with the rest as
  its tag (`stripCustomPrefix`, `src/data/lovelace_custom_cards.ts:100` in
  the frontend). The well-known cards do the same, like
  `mushroom-light-card` and `mushroom-template-badge`.
- **Strategies** are named by their type, what a dashboard writes after
  `custom:`. The Spook dashboard is `spook`, another dashboard is `spook-`
  and what it shows, like `spook-camera-wall`, a section is `spook-` and the
  card it holds without `-card`, like `spook-repairs`. The editor of a
  strategy is that type with `-editor` behind it, like
  `spook-camera-wall-editor`. Home Assistant makes
  the element's tag from that, `ll-strategy-<dashboard|section>-<type>`,
  like `ll-strategy-section-spook-repairs` (`getStrategyTag`,
  `src/panels/lovelace/strategies/get-strategy.ts` in the frontend). That
  prefix is Home Assistant's, not ours.
- **Websocket commands** follow the rule in
  `custom_components/spook/base/websocket.py`: `spook/<area>/<verb>` in lower
  snake case, like `spook/repairs/list`, and `spook/<name>` for the few
  about Spook as a whole, like `spook/info`.
- **The panel** lives at `/spook`. A dashboard's address needs a hyphen in
  Home Assistant, so no dashboard can ever take it.
- **Spook's own settings** are lower snake case and say what they set, with
  the unit last for a number, like `low_battery_level` and
  `tidiness_grace_days`. A switch says what it switches on, like
  `discovery`. They are the keys on disk and over the websocket. See
  `custom_components/spook/base/settings.py`.
- **Files**: the dashboard entry is `spook.js`, the panel entry
  `spook-panel.js` with `spook-panel.css`. Home Assistant is told about
  those, so they keep their names. Everything else gets a hash in its name.

## Old browsers

The bundle is built for ES2020: browsers from 2020 on. Home Assistant's
legacy build goes further back, to Chrome 67 and Safari 15.4, for old wall
tablets. Chrome 67 to 79 cannot parse ES2020 (`?.` and `??`), so a Spook
card does not show there, and the rest of the page is unaffected. Lowering
the target is one line in `dashboard/vite.config.ts`, and costs bytes.

## Looking at it in a real Home Assistant

```bash
npm run build
npm run home-assistant
```

That starts the latest stable Home Assistant in Docker on
<http://127.0.0.1:18125>, with Spook from this checkout mounted into it. Make
a user, then add Spook under Settings, Devices and services. The gear on
Spook's card opens the panel. `HA_IMAGE` picks
another image (`ghcr.io/home-assistant/home-assistant:beta`), `HA_PORT`
another port, `HA_NAME` another container and volume, for a second one next
to it. Stop it with Ctrl+C. It keeps its configuration in a Docker volume,
so the next start skips the onboarding:
`docker volume rm spook-home-assistant` starts over.

Spook's dashboard elements and its panel need no switch: they are there once
Spook is added and a build exists.

Spook is mounted, not copied, so:

- After `npm run build`, reload the page. The files are served with a month
  of cache headers, and the copy here says it is the latest release, so the
  URL of the bundle stays the same from build to build: a hard reload.
- A build made after Spook started is served once Spook reloads (the three
  dots on its integration card). Before the first build there is nothing to
  serve.
- A change to Python code needs a restart: `docker restart spook-home-assistant`.

It is an empty home. The screenshot tool in `documentation/screenshots/`
starts one with rooms, lamps, broken automations and Spook's repairs in it,
onboarded and all. It copies Spook in rather than mounting it, and removes
the container when it is done, so it does not fit working on a frontend as
is. `KEEP=1 npm run screenshots` in `documentation/` leaves that one running.

## Things that are easy to trip over

- The build minifies the `css`, `html` and `svg` templates of the dashboard
  (`scripts/minify-templates.ts`), when their tags are imported from `lit`
  under those names. A run of whitespace with a line break in an `html` or
  `svg` template becomes one space. What a `${}` puts in is left alone,
  unless it is a template itself: that one is minified too. Text that must
  keep its line breaks, shown with `white-space: pre` or in a `<textarea>`,
  goes in as plain text through a `${}`, like `${"one\ntwo"}`.
- The repository's `.gitignore` is a Python one, and it hides more than it
  looks like: any file or directory named `build`, `dist`, `lib`, `env`,
  `output`, `parts`, `var` or `config`, anywhere. A `lib/` or `config/`
  directory in a frontend package would silently never be committed. Pick
  another name.
- `panel/auto-imports.d.ts` and `panel/components.d.ts` are written by Nuxt
  UI's Vite plugin whenever the panel builds, runs or is tested. They are
  committed, so the type check knows the components. Commit them with the
  page that changed them.
