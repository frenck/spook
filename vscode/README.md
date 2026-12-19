# Spook for Home Assistant

Run **Spook: Open Automation**, **Spook: Open Script** or **Spook: Open Dashboard** from the Command Palette.
After connecting, search by name or entity ID to open a UI-managed automation, script or named storage dashboard as YAML.
The home name in the status bar opens a menu to switch homes, inspect the connection
or disconnect. Each tab stays bound to its original home.

## Editing

- Press **⌘S** or **Ctrl+S** with the Spook YAML editor focused to validate,
  save and reload in Home Assistant. The toolbar and **Spook: Save to Home Assistant**
  do the same. A concurrent change blocks the save.
- Auto Save, Save All and the standard File menu save keep a local draft
  in VS Code SecretStorage. Reopen through Spook to recover it.
- **Spook: Compare with Saved** shows the current Home Assistant version beside your draft.
- **Spook: Reload from Home Assistant** asks before discarding your draft.

The editor shows a YAML representation of the stored object. Comments and layout
may change after reopening. Automations in hand-written packages are read-only.

## Navigate a draft

Open **Go to Symbol in Editor** (⌘⇧O or Ctrl+Shift+O) to find a step by
alias or action, or jump to a view or card by title. The Outline and
breadcrumbs show how steps nest inside branches and loops, and how
dashboard cards fit into views and sections. Navigation reads the current
draft, including unsaved edits, and works offline.

Use **Expand Selection** and **Shrink Selection** to select a field, its
list item or an entire branch. **Spook: Copy YAML Path** copies the address
of the current field. Paste it or a Home Assistant validation error such
as `Invalid value @ data['actions'][0]['data']['brightness_pct']` into
**Spook: Go to YAML Path** to select the value in the current draft.
List indexes refer to the current order, so check the draft version when
using an older error.

In an automation or script, put the cursor on an action, trigger or
condition and open **Quick Fix** (⌘. or Ctrl+.). **Add missing required
fields** uses the connected home's schema. Tab between the blanks to
supply values. This edits only the draft. Ambiguous requirements and
unsupported forms such as populated inline mappings are left alone.

Hover over an entity for its name, current value and last change. Spook
uses the home's icon when available and includes location and numeric
limits when known. Action, trigger and condition hovers use the connected
home's descriptions and required fields.

## YAML tools

Use **Format Document** to normalize indentation and spacing in a Spook
draft. Spook checks the parsed values and comments again before applying
the edit. Incomplete YAML, aliases and unsafe conversions are left alone.
Comments are local to the draft because Home Assistant stores structured data.

The Problems panel shows local syntax and structure checks as you type.
Home Assistant validates the configuration on save. These tools apply only
to Spook documents and leave other YAML files in the workspace alone.

- Hover over a swatch to edit a quoted hex color or an `rgb_color` list
  with the VS Code color picker. Colors are opaque RGB.
- Type in an `icon`, `state_icon`, `icon_on` or `icon_off` value to search
  by name, set or keyword. For a visual list, run **Spook: Pick Icon…**
  with the cursor in the value. The picker preserves quotes and comments.
  Hover over a name for a larger preview. Spook draws up to 64 literal
  icon references inline per document.

The connected home supplies Material Design Icons, including the legacy
`hass:`, `hassio:` and `hademo:` prefixes. With Spook's dashboard bundle,
it also supplies `spook:` and your local `my:` icons.

For browser-only sets, keep Home Assistant open in a tab signed in as
the same administrator. Reload that tab after upgrading Spook. The editor
asks the tab for names and keywords, then for drawings as needed.
Only requested icon names go to the tab. A set without a list can still
preview known names. Spook also suggests custom icons seen on live
entities. Lists refresh on demand after 30 seconds. Missing drawings
leave the YAML untouched.

## Templates

In a managed YAML draft, type `{{` for functions, `|` for filters or `is `
for tests. Spook reads the connected Home Assistant template environment,
including helpers registered by integrations. Type `(` to see the active
parameter. Optional parameters have a `?`. Named arguments are suggested
as you type. If a signature is unavailable, only the name is suggested.

Inside a quoted entity ID argument, completion and hover use the connected
home. Try `{{ state_attr('light.kitchen', '') }}` with your own entity.
Between the last two quotes you can pick an attribute. For `is_state`,
suggestions include the current state and available options.

**Spook: Check Templates** sends the managed YAML draft to its own Home
Assistant instance for analysis. Results appear in Problems and clear when
you edit or disconnect. This check does not publish or run the draft.

In trusted workspaces **Format Document** and **Format Selection** ask
Spook to format recognized Jinja values in automations and scripts. Only
the decoded template values are sent for formatting. Partial values,
ambiguous multiline blocks and dashboard card code are left alone.
The local YAML pass still works offline or in Restricted Mode.

| Setting                       | Default | Effect                                                                                                  |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `spook.templates.checkOnEdit` | Off     | Automatically check managed drafts containing templates after a pause in typing, in trusted workspaces. |
| `spook.templates.format`      | On      | Include supported Jinja values when formatting YAML.                                                    |
| `spook.templates.preview`     | On      | Subscribe to supported action template results for hover previews.                                      |

## Try a dry run

Choose **Spook: Try a Dry Run** in an automation, script or recorded run.
Spook simulates the YAML you are looking at, including unsaved edits.
Choose a trigger if prompted. The simulation starts after the trigger
fires. It does not fire the trigger, call actions or publish the draft.

Select **Assume an entity state** to try a different value. Choose
**Simulate** to see conditions, predicted calls, target entities and
numeric or boolean action data. Select a step to jump to its YAML.
Change a reading and simulate again, or clear it to use the live state.

From a trace, Spook suggests the recorded trigger when available and
recovers simple numeric condition readings. Review those values first.
Other states and unspecified attributes can come from the connected
home. The simulation does not copy recorded variables or trigger payloads.
With the original draft open, **Try these assumptions on the draft**
carries your values across for another simulation. Assumptions only last
for this session. An inconclusive result means Spook could not predict
the rest of the run.

### Check an expectation

Choose **Add expectation** in a dry run. Pick **No action calls** or an
action from the connected home. After simulating, you can also pick a
predicted call, choose a target and replace a predicted number or boolean
with the value you want. For example, change a predicted brightness of
100 to an expected brightness of 10.

Choose **Check expectation**. A matching request is enough, even if the
automation also makes other calls. **No action calls** checks for zero
requests, including requests that would leave a device unchanged.
A missing input or an incomplete prediction can make the check inconclusive.

Select a result with a source location to edit that step. Reopen
**Try a Dry Run** to check the same expectation after editing. Spook
remembers one check and its assumptions in memory for the open document
and connection. Changing the triggers resets the check. **Change expectation**
lets you replace or remove it. Unspecified inputs still come from the live home.

### Save scenarios and run them in Test Explorer

After adding an expectation, choose **Save as New Scenario** and name
the example. **Saved scenarios** lets you load, rename, replace or delete
one. Saving a scenario never publishes the draft. Home Assistant stores
its name, assumptions, expectation and a fingerprint of the automation
trigger. Other administrators of that home can read the saved values.
Removing Spook from Home Assistant removes the scenarios.

Open the automation or script and select **Testing** in VS Code. Run
one example or the whole group against the open YAML, including unsaved
changes. A failed check links to its step when available. Inconclusive
checks appear as skipped with an explanation in the test output. Refresh
the Testing view to pick up changes made from another editor.

Spook identifies a trigger by its settings, so a change of position or
display alias is fine. If the trigger changed, was disabled or has an
identical sibling, review the trigger and replace the saved check. The
checks still use the connected home's values for inputs you did not set.

## Recorded runs

Use **Spook: Find Recorded Runs for Entity** on an entity ID in a draft
or choose the command elsewhere to pick an entity from the connected home.
Spook searches up to 250 recent automation and script traces on that home.
Select a match to open its recorded YAML.

- **Action targeted entity** jumps to a recorded action that named the entity.
  This does not confirm that the device responded.
- **Shares current state context** means the run and the latest state update
  share a Home Assistant context. Multiple runs can share one context.
- **Target in YAML only** means the configuration names the entity without
  a recorded action targeting it. Check the last step for a failed condition.

Indirect targets and expired traces may be missing. Spook flags partial
results when it cannot check every retained run.

Open an automation or script and choose **Spook: Show Recorded Runs**.
Select a run by time, trigger or outcome. Spook opens a read-only YAML
snapshot of the configuration Home Assistant recorded for that run.
The last recorded step is selected first.

Choose **Spook: Show Linked Runs** in a recorded run to follow a call
into another script or automation. **Called by** returns to the exact
calling step, including the matching visit in a loop. The picker puts
calls from the selected step first. Spook uses explicit links recorded
by Home Assistant. Calls may be missing if a trace expired or the caller
falls outside the 250 most recent retained traces.

Use the arrows to step backward or forward, or click the history item in
the status bar to pick a step. Hover over a marked line for timing and
recorded decisions, including numeric thresholds when available. Repeated
steps appear separately in the picker. **Compare Recorded Run with Draft**
opens a diff with your current YAML.

Choose **Spook: Open Recorded Step in Draft** to jump from the selected
step to the editable YAML, even if you closed the draft. If the step no
longer matches, Spook opens a comparison so you can review the changes.
With the draft open, use **Go to Definition** (F12) on a recorded step to
jump straight to its matching source.

Choose **Spook: Compare Recorded Runs** from a recorded run and pick a
second run of the same automation or script. The older run appears on the
left. Comments show recorded results beside the YAML that ran, including
repeated steps. The comparison omits timing differences. Both sides are
read-only and independent of your draft.

This reads Home Assistant's retained traces. It never runs actions, attaches
a debugger or changes the draft. A running trace is a snapshot at the time
you open it. Missing source locations stay visible in the step list. Raw
runtime variables and action payloads are omitted from the annotations.
The recorded configuration can still contain sensitive YAML.

## Inspect an automation, script or dashboard

Place the cursor on a saved automation step, script step or dashboard card and choose
**Spook: Inspect in Home Assistant**. Sign in as the same administrator in
the browser if prompted. Spook pairs this tab with the current draft. Moving
the caret outlines the matching item. Hover briefly to peek at another item.
For a step or card outside the viewport, run **Spook: Reveal in Home Assistant**
to scroll to it once. Editing and hovering leave the scroll position alone.

In the paired tab, choose **Inspect** and click a highlighted item to select
its YAML. **Esc** cancels picking. Outside picking mode the page controls
work normally. Use **Spook: Stop Inspecting in Home Assistant** to remove
the picker and outline.

The page shows the saved configuration. Inspection sends paths between
the two clients, never draft values. It works with visible native cards,
sections, badges, entity rows, script sequences and automation triggers,
conditions and actions.
Hidden or collapsed rows, custom layouts and ambiguous draft edits may have
no match. Start inspection again after publishing, switching views or
reconnecting. Only one draft is paired per VS Code window.

## Dashboards

Open an existing storage dashboard by title or URL path. The YAML represents
the saved configuration, including custom cards and their settings. Editing
does not require the card to be installed in VS Code. Home Assistant still
needs the card installed to render it.

Use **View Saved Dashboard in Home Assistant** in the editor toolbar to open
the saved view beside your YAML when VS Code has an integrated browser.
Put the cursor anywhere inside a view, including its cards. Spook checks the
saved configuration first. If it cannot match the view, or the home is
disconnected, the link opens the dashboard root. Local edits stay private.
The browser may ask you to sign in separately.

Use **Open Saved Dashboard in External Browser** to use your usual browser,
or **Copy Saved Dashboard Link** to copy the same destination. Hosts without
an integrated browser open the link externally by default.

Entity suggestions, hover and Go to Definition work
in common card layouts, including sections, stacks, badges and entity lists.

- In a card gesture, choose a `perform_action` from the connected home.
  Its target and data fields use the same live suggestions as scripts.
  Legacy `call-service` gestures are supported too.
- Search area and device references by name. Pick an installed `theme`
  and hover to see its light and dark primary colors when supplied as hex.
- In a navigate action, type a view title or path in `navigation_path`.
  Spook suggests dashboard roots and the views of drafts open for that
  home, including unsaved edits. **Go to Definition** follows a link to
  the corresponding storage dashboard or view. It also follows a subview's
  `back_path`. External URLs stay untouched.

### Preview a draft card

Put the caret inside a card and run **Spook: Preview Draft Card in Home
Assistant**. The browser renders the selected card in a read-only preview.
Move to another card or edit the YAML to refresh it. Inside a stack or grid
the preview shows the entire layout. Close the preview or stop inspection
to end the session.

This command sends the selected card's configuration through Spook to the
paired browser signed in as the same administrator. It strips tap, hold and
double-tap actions and does not publish the dashboard. The relay does not
keep a copy for later connections.

Supported cards include entities, entity, tile, gauge, button, sensor, glance,
statistic, history graph, stacks, grid and conditional cards. Custom types,
media, templates, YAML aliases and cards larger than 64 KiB are skipped.
Unsupported or incomplete drafts clear the preview.

## Suggestions and hover

Run **Trigger Suggest** in an automation or script, or type a space after the
key. Suggestions come from the connected Home Assistant instance.

- Choose an `action:` or `service:`, including actions from custom integrations.
- Under `target:`, choose `entity_id`, `device_id`, `area_id`, `floor_id` or
  `label_id`. Search by name and select an entry to insert its ID. Once a
  target is present, `exclude` offers the same fields. Block lists skip IDs
  you have already added.
- Find entities by friendly name, alias, device, room, floor or label.
  Hover over a registry ID for its name and location where available.
  Disabled entities and registered entities without a current state are
  identified on hover and omitted from entity suggestions.
- Under `data:`, start typing a field name. Required fields come first and
  fields already present are omitted. Selecting a field opens suggestions
  for booleans, fixed choices and entity selectors when available.
- Hover over an action for required fields, a field for its type and range,
  or an entity ID for the name, state and unit.

Spook asks Home Assistant for the registered action's Probatio schema and
combines it with field descriptions and selectors. For example, try
`brightness_pct: 115` under `light.turn_on`. If the home reports a range of
0–100, the editor underlines `115`. Color lists can have a different range
for each channel. These warnings apply to literal numbers in the first
16 distinct actions, triggers and conditions per category with numeric inputs. Templates and quoted strings
are left to Home Assistant. Missing schemas leave selector suggestions intact.

Use block YAML for lists and mappings. Domain filtering does not check every
device capability. Action descriptions are cached for up to 15 seconds,
schemas for 30 seconds and entity states for 5 seconds. Action registration
and removal events invalidate the action caches. Registry changes refresh
target names on the next lookup, with a one-minute cache as a fallback.
Switching homes clears the caches.

### Writing a script or automation

Use **Trigger Suggest** on an empty line or after a list marker. Spook asks
the connected home which keys, action types, and run modes it supports.
Select `choose` or `if` to insert a condition and a sequence. Press **Tab**
to move between the slots. Inside a repeat, selecting `count` removes the
other loop controls from suggestions. Completing an existing key preserves
its value. Script field suggestions include selector types and their settings.

In Jinja expressions, completion includes script fields, variables declared
earlier in the current sequence, action responses and applicable built-ins
such as `repeat` and `wait`. **Go to Definition** on a local name jumps to its
declaration in the draft. Hover for the declaration line and number of
references. On a script field, the card also shows its description,
selector and whether it is required. Select a name to highlight its uses or
run **Find All References** to browse them. A later assignment of the same
name has its own references. The editor skips ambiguous expressions, including
templates with local Jinja bindings such as `set` or `for`.

**Rename Symbol** (F2) updates a local variable or action response and its
references in the current draft. On a `stop` step, `response_variable`
completes names already in scope and follows renames. Script fields are
public inputs and cannot be renamed here. Spook also declines edits when
a name is assigned more than once or a template could change meaning.

### Trigger IDs

In an automation, type a trigger condition's `id:` to complete explicit
IDs and automatic zero-based IDs from the current draft. Shared IDs appear
once. Hover to see the matching triggers, use **Go to Definition** to reach
them and **Find All References** to locate their conditions.

**Rename Symbol** (F2) updates a shared ID and its literal condition
references in one draft edit. Automatic IDs, collisions and possible
`trigger.id` template dependencies block the rename. Template expressions
are outside this local reference search. For a missing ID, use **Quick Fix**
to choose an existing trigger. Disabled triggers retain their place in the
numbering.

### Triggers and conditions

Type a space after `trigger:`, legacy `platform:` or `condition:` to see
classic names and platforms advertised by the connected home. Hover over
a name for required fields. For example, try `light.turned_on` and complete
`behavior:` under `options:`. Under `target:`, entity suggestions follow
the domains the platform accepts.

For a state trigger or condition, choose an entity first. The editor can
then suggest its attribute names and state values. A trigger condition's
`id:` suggestions come from the trigger IDs in the current draft. These
tools also work inside `wait_for_trigger`, `if`, `choose`, repeat conditions
and logical condition groups. Platform validators that cannot be described
leave the available selectors and YAML editing intact.

## Jump to a script or automation

Use **Go to Definition** (F12 or ⌘/Ctrl-click) on a direct script call or
a script or automation entity ID in a supported target or state reference.
Spook opens the managed YAML from the same home and reuses an existing
draft. Following a reference never runs the script or automation.

## Live feedback

Visible automations listen for simple state triggers and show the current
result of state and numeric state conditions in the gutter. A check means
the condition passes, a cross means it fails. Hover over the condition
line to see whether the result reflects a draft. The entire trigger block
flashes when it matches. This does not confirm that the automation ran.

Hover over a template in an action value to see its current result.
Spook previews simple state lookups and numeric conditionals.

**Draft** labels describe local edits. Observing a draft never calls its
actions. Unsupported steps are left unmarked. Invalid YAML, hiding the last
view, disconnecting or switching homes stops the corresponding subscriptions.

## Connecting

Run **Spook: Connect to Home Assistant** to connect without opening a document.
Choose a signed-in home, select a nearby Home Assistant instance or enter
a URL. Desktop discovery queries `_home-assistant._tcp.local` for a few
seconds while the picker is open. If multicast is unavailable, you can
still use saved homes or enter an address.

Sign in as an administrator in your browser. Desktop VS Code receives the
one-time authorization code on a temporary loopback port. Each home URL
has its own refresh token in VS Code SecretStorage. Run **Spook: Sign Out**
and select the home whose session you want to revoke.

Desktop prefers HTTPS and asks before using unencrypted HTTP on a private
IPv4 address or `.local` hostname. Check the address before signing in.
The browser and the desktop extension host must share the same loopback interface. The browser-only extension
still asks for a long-lived token for the current connection and does not save it.

The extension host must be able to reach Home Assistant directly.
**Spook: Disconnect from Home Assistant** closes the current connection
and leaves saved sign-ins available.

## Development

From this directory, use the Node.js version in `../frontend/.nvmrc` and run
`npm ci --ignore-scripts`, `npm test` and `npm run build`. Launch this directory
as an extension development host. For a test release, build the frontends
with `npm run build:release` in `../frontend`, then run
`python3 script/editor_package.py v6.1.1` from the repository root.
Both packages land in `vscode/dist`. Nothing is published.

## Source layout

- `src/extension.ts` registers the shared VS Code commands and status bar.
- `src/desktop.ts` adds OAuth, discovery and saved sessions from `src/desktop/`.
- `src/connection/` manages the selected home and connection lifetime.
- `src/protocol/` authenticates the socket, negotiates compatibility and matches replies.
- `src/editor/` handles the editor API, YAML drafts, virtual files and commands.
