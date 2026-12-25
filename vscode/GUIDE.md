# Spook for Home Assistant

Edit Home Assistant automations, scripts, scenes and dashboards as YAML in VS Code.
Find an entity by its friendly name, check a condition against live values
or follow a recorded run to the line where it stopped.

## Get started

Run **Spook: Get Started with Spook**. Choose a saved home or connect by
address. In a trusted desktop window, nearby homes appear automatically
below saved homes. Check the address before signing in. Once connected, the
page shows the name of your home and what is in it, and opens your first
automation. **Take the tour** opens the VS Code walkthrough: connect, open
something, change it and save it. A step is done when it really happened.

No home at hand? Run **Spook: Try the Hallway**. It opens one automation with a
mistake in it, in a small practice home with fixed sensor values. The mark beside
the condition says what is wrong, and **Open Recorded Run** above the YAML shows
the run where it went wrong. It needs no connection and switches nothing. Saving
says that nothing was saved, and closing the tab ends it. A connected home and
your own files stay as they are.

A **managed item** is one you edit through Home Assistant. Its
**draft** is your local working copy. A **linked folder** contains your
own configuration files and uses the selected home for editor suggestions.
Saving a file there writes to the filesystem.

**Open something you created in Home Assistant**

1. Open the Command Palette with **Ctrl+Shift+P** or **⇧⌘P** on macOS and
   run **Spook: Open by Name…**. You can start in an empty window.
2. Select your home or enter its address. Sign in as a Home Assistant
   administrator in your browser. The item picker opens after sign-in.
3. Search by name, entity ID or dashboard path. Pick an automation, script
   or dashboard to open a local draft.
4. Edit the YAML. Run **Spook: Compare with Saved** to review your changes.
   Press **Ctrl+S** or **⌘S** in the draft to save to Home Assistant.
   Auto Save keeps changes local.

Connected editing requires the Spook integration. If it’s missing, VS Code
can guide you through installation from the **Home Assistant Marketplace**
in a trusted workspace. Read and accept the Marketplace warning in Home
Assistant first. Installation and setup each ask for confirmation. If you
finish setup in Home Assistant, choose **Retry Connection** in VS Code.
If Spook is disabled, **Check Integration** opens its settings. Enable it
there, then retry to continue what you were doing. Spook never enables
itself or restarts your home automatically.

**Work on local YAML files**

Open a trusted folder containing `configuration.yaml`. Choose **Keep Offline**
if prompted. Press **Ctrl+Space** after `!include` to browse files or **F12**
on a path to open it. Saving a local file writes to your folder. It does
not reload Home Assistant. The Spook integration is optional for local editing.

**Explore your connected home**

- Open the first pane in **Home Assistant** to browse your items or create
  one from a blueprint.
- Run **Spook: Find Entity…** to see a live state and find where the entity
  is used.
- In a window with the configuration folder of a home, select the home name
  in the status bar and choose **Home Assistant Connection…**. In a local project, select
  the home name. From there you can switch homes, inspect the connection
  or disconnect. Each open draft stays bound to its original home.

Marketplace builds on desktop VS Code may ask once for an honest review
after a week and five days of editing Home Assistant YAML. Closing the
invitation dismisses it permanently for that profile. Disable
`spook.reviews.enabled` to skip it. The editing day count and dates stay
local. Only **Leave a Review** opens the Marketplace.

Public documentation and review links include fixed campaign tags. The
destination can recognize visits from the Spook VS Code extension. These
tags contain no user, workspace or home identifiers. Spook sends no click
events to a separate analytics service.

## File icons

Run **Preferences: File Icon Theme** and choose **Home Assistant (Spook)**.
Explorer and editor tabs use Home Assistant icons for names like
`automations.yaml`, files like `porch.script.yaml`, and files directly inside
folders such as `scenes/`. This includes common split files for helpers,
sensors, lights, groups, zones and more. Both `.yaml` and `.yml` work.
A custom name like `porch-automations.yaml` in the root still gets a generic
YAML icon. VS Code applies the theme across the window.
The icons are filename hints. They do not determine how Spook reads your YAML.
Use the Home Assistant sidebar to see the icons configured on individual items.

## Color themes

Open **Preferences: Color Theme** and type **Home Assistant** or **Spook**.
Both families include Light, Dark, Dimmed, Midnight, High Contrast and
two color vision variants. Dimmed and Midnight are dark themes. Choosing
one changes VS Code only. No connection is needed.

## Open a saved item from Home Assistant

In Home Assistant, open the menu with the three dots of an automation, script or
scene and choose **Open in VS Code**. It is on the page of the item and on its row
in the list. A storage dashboard has it in that menu while you edit it. The full
YAML editor of an automation, script or dashboard has it on the toolbar.
Items written by hand in YAML and items that were never saved do not have it.
Spook's own panel has it too: in the menu of a finding about one of those, and
on the X-ray of an automation or script. From a finding, VS Code goes to the
line it is about when Spook knows that line for sure and your draft still says
the same there.
If VS Code is not connected, it asks you to connect first and then opens the
item. Use the same home and the same administrator account.

- **Desktop** — Choose VS Code or VS Code Insiders. Your browser may ask to open the app.
- **VS Code for the Web** — Choose the window code shown in the status bar of
  your connected browser tab. Switch to that tab to see the file. If no web
  editor is connected, the button opens [vscode.dev](https://vscode.dev/?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode).
  Load the Spook web extension there, connect to the home, then try again
  from Home Assistant. The browser must be able to reach the home directly.

Spook opens the saved item and leaves unsaved browser edits in Home Assistant.
A single-use ticket expires after one minute. If signing in took longer, choose
**Open in VS Code** again. The ticket cannot choose a home, change the connected
home or save anything. Web handoffs travel over the authenticated connection.
Opening vscode.dev sends it no ticket, home address or YAML.

Already have the item open? Then you go to that tab, and your changes in it stay.

The template tool of Home Assistant has **Open in VS Code** on its toolbar too. It
takes the text along to the [Template Scratchpad](#template-scratchpad) as a
scratch of its own. An empty template tool opens the scratchpad as you left it.

For the way back, run **Spook: Open in Home Assistant**. It is in the menu with
the three dots of the editor too, and in the right-click menu of an automation or
script in **Home**. Your browser opens the editor of Home Assistant for it, with
what is saved. Changes in your draft stay in VS Code, and Spook says so when there
are any. A new draft has to be saved first.

## Browse Home Assistant documents

Select the house in the Activity Bar or run **Spook: Show Home Assistant
Sidebar**. The first pane shows the name of your connected home, such as
**Canal House**, or **Home** if no name is available. It lists items managed in Home Assistant whether
you have a folder open or not. Explorer (⌘⇧E or Ctrl+Shift+E) shows the
files in a folder on your computer, or in the configuration folder of your
home once you open it.

Browse Automations, Scripts, Dashboards and Scenes to edit managed items.
An automation or script says when it last ran, like **12 min. ago**. It says
**Off**, **Running** or **Unavailable** instead when that is so. Hover over a
row for its ID, its YAML filename and the exact time.

Select an item to look at it in a preview tab, like in Explorer. Select it
again or start typing to keep the tab. `workbench.editor.enablePreview` turns
previews off. Use **+** on a folder to create an item, or right-click
an item to duplicate, rename or delete it. The view can be moved or hidden
like any other view. **Home Assistant: Focus on Home View** brings it back.

Right-click an automation and choose **Turn On** or **Turn Off**. Spook says
that it is on or off once Home Assistant confirms it, and never tries again by
itself. With an automation that is off in front of you, the status bar says
**Automation is off**. It does not run by itself until you turn it on. Select
that to turn it on. This needs a connection.

**Run Now…**, in the same menu, runs the saved version of an automation or script
for real. See [Run it now](#run-it-now).

A folder without documents tells you where to go. **Your automations are in
files.** opens the list of automations that Home Assistant loads from YAML.
A home without any offers to make the first one.

Under **Scenes**, select a **Managed** scene to edit its YAML draft, or use
**Spook: New Scene…** and enter a name and the desired entity states.
For example, replace `entities: {}` with the following mapping.

```yaml
entities:
  light.hallway:
    state: "on"
    brightness: 35
```

To capture a room as it is now, right-click **Scenes**, a device or an
entity and select **Capture Scene from Current States…**. Choose lights
and switches. Spook reads their states again when you confirm. It leaves out
what is unavailable or what a scene cannot set, and says so. The draft
includes brightness and the active color when available. If you have a scene
draft open for this home, you can replace the selected entries there or start
a new draft. Review the YAML before saving. Capturing a scene leaves your
devices alone.

Right-click in a scene and select **Compare with the Room…** to see the scene
beside the states of this moment. It only compares what the scene says. A
comment on both sides names what could not be compared, such as something that
is unavailable. A light that is off has no brightness or color, whatever it
remembers. Each time you run the command, Spook reads the states again. To
take over one entity, place the cursor on it and use **Update from the Room**
under **Quick Fix**. Only that entity changes, in one step you can undo.

Saving a managed scene reloads scenes in Home Assistant. This clears temporary
scenes created with `scene.create`, so Spook asks before the first one you save
in a window. **Save and Don’t Ask Again** remembers your answer. Opening or
saving a scene does not activate it. **YAML file** opens the matching entry
in a trusted, linked configuration folder by its explicit scene ID.
**Inspect only** means Spook cannot verify an editable source, as with temporary
scenes and scenes supplied by another integration.

**Home** uses the item’s configured icon when the home supplies it.
Automations and scripts appear in folders named after their Home Assistant
categories. Items without a category stay directly under **Automations** or **Scripts**.
Drag an item onto a category to move it. Drop it back on **Automations** or
**Scripts** to remove its category. You can also right-click the item and
choose **Change Category…**. The filename and open tabs stay the same.
Older versions of Spook can show a flat list.

Choose **Group Home By… → Labels** to see an item under each of its
labels. Labels with the same name share a folder. Items without labels stay
at the top level. Use **Change Labels…** to edit membership. Switch back to
**Categories** to move items by dragging them.

Search by category name in **Spook: Open by Name…**, **Spook: Open Automation** or
**Spook: Open Script**. Each picker lists pinned items first, followed by
up to ten recent ones. Names come from the connected home.

**Recently opened** has the last five items you opened in this home, above
the folders. The list stays as it is while you work. It catches up when you
refresh the view or come back to it.

Right-click an item and choose **Pin in Home** to keep a shortcut in
**Pinned** at the top. You can also run the command while
editing a saved item. Both locations open the same draft.
Pins use the entity ID or dashboard path and stay on this device, up to 30
per home. Renaming a title keeps the shortcut. If an ID changes outside
Spook, use **Spook: Unpin in Home** to remove the old ID. Signing out clears
that home's pins and watches on this device. Forgetting the home on
desktop does the same. Disconnecting keeps them for your next connection.

Right-click **Automations** or **Scripts** and choose **New Folder…** to
create a Home Assistant category, even before assigning an item. Each
category belongs to one of these two folders. Categories cannot be nested.

Use **+** on a category to start a blank draft there, or right-click it to
start from a blueprint. The draft remembers the folder across restarts.
On first save, Spook creates the item and then assigns its category.
If the folder was renamed or removed, the item stays saved. Use
**Change Category** to choose another folder.

Right-click a category folder to rename it, change its icon or delete it.
Only empty folders can be deleted. Hidden and disabled entries count too.

Right-click a managed automation, script or dashboard and choose **Change Icon…**.
Search by name, preview the choices and select one to update the icon in
Home Assistant. Choose **Use default icon** to remove an override. The
automation and script icons can change while you edit YAML. Save dashboard
edits first because Home Assistant tracks the icon and YAML together.

Right-click a managed automation or script and choose **Change Labels…** to
review its labels. Check or uncheck labels, then choose **OK**.
These are labels assigned directly to the item. Use **Filter Home…** in the
view menu to find items by name, ID, filename, category, label or status.
The filter only affects this view.

The picker distinguishes managed items from YAML files. For file-backed
items, link the folder containing your Home Assistant configuration. Spook
opens the matching automation ID, original script key or dashboard filename
declared under `lovelace.dashboards` in `configuration.yaml`. If the match is
missing or ambiguous, Spook leaves your files alone. Saving a linked file
writes to the workspace. It does not reload Home Assistant.

Right-click **Automations** or **Scripts** and choose **New Automation from
Blueprint…** or **New Script from Blueprint…**. Pick a blueprint to open a
local YAML draft with the cursor at the first blank input. Edit the alias
and fill in the values directly, or use **Quick Fix** on an input to pick a
value. Optional inputs use the blueprint defaults. **Save to Home Assistant**
(⌘S or Ctrl+S) creates the item. Auto Save keeps it local. To abandon
the draft, use **Revert Local Changes**. The blueprint can set the
automation’s startup state unless you override it in YAML.

In a managed instance, complete the blueprint path, input names and supported
values with **Trigger Suggest**. If the draft starts with `input: {}`, place
the cursor between the braces and press Ctrl+Space to add an input. Hover over an input for its description and
default. Hover over a selected entity to see its current state, or over a
device, area, floor or label ID to see its name. To edit the definition, follow `use_blueprint.path` to open the
blueprint in a linked folder. Editing the instance changes its inputs.
Editing the blueprint can affect every instance that uses it.

Place the cursor in an instance and run **Spook: Preview Expanded Blueprint**
to inspect the result beside your YAML. In a configuration folder, Spook reads
the definition from that folder. For a managed draft, the home owner must
[share the blueprint file](#share-selected-files-from-a-home). The preview
substitutes inputs and defaults without running actions or rendering templates.
It is a read-only snapshot. Editing the instance clears it. Run the command
again after making changes. Includes, secrets and aliases are unsupported.

To change more than the inputs allow, right-click in a draft that uses a
blueprint and select **Make This My Own…**. Home Assistant fills in the
blueprint, the same way it does when it loads the item, and Spook shows the
difference. **Apply** puts the result in your draft with the same name and ID.
Nothing changes at home until you save, and one undo brings the instance back.
It does exactly the same, but no longer follows the blueprint. Before you
apply, Spook names the comments that do not come along and the values that can
only be saved as text. This is for automations and scripts that Home Assistant
manages, not for a file in a linked folder.

The other way around, right-click in an automation or script of your own and
select **Make a Blueprint from This…**. This works in a draft and in a linked
folder, also without a connection.

1. Tick what somebody else fills in. Your entities, devices, areas, floors and
   labels are ticked already. Times, durations, brightness, temperatures and
   thresholds are in the list too. Something you use more than once is one row,
   and becomes one input.
2. Select a name to change it, or press Enter to keep them all. The names are in
   the language of VS Code. Sharing the blueprint with everybody? Then English
   works best.
3. Read the blueprint. Nothing is written yet. Select **Save…**, and choose a
   folder and a file name in the configuration folder of your home. Spook never
   writes over a blueprint that is there. A folder in VS Code that you linked to
   this home, like a checkout from Git, gets the file too. In Studio Code Server
   it goes in the `/config` folder that is open there.

`!input` does not work inside a template, so Spook adds a variable and uses that
in the template. Where it is not sure, like `states.light.hall.state` or an ID in
a longer text, it changes nothing. The page shows those lines, and which variable
has the value. It also shows what only your home has: an entity you did not tick,
a script or notify action, a webhook ID or an address in your network. What looks
like a password comes first, and Spook asks once more before it saves that.

Before you see the blueprint, it is filled in with the values you have now.
Home Assistant does that when you are connected, and Spook when you are not.
When the result does not do the same as what you started with, there is nothing
to save. An input for an entity, device, area, floor, label or password has no
default. Other inputs keep the value of now as their default.

After saving, you can let the automation or script use its new blueprint, with
the same name, ID and values. That changes the draft or the file, and nothing at
home until you save. Saving a blueprint needs an administrator and access to the
configuration folder. Without that, select **Open as a Document** and save it
yourself. YAML with anchors or includes has to be written out first.

## Explore the Spook sidebar

Select the ghost in the Activity Bar to investigate repairs, logs and
recent runs, watch live values or browse the catalog and icons.
Select the house to edit items, explore devices and entities, navigate
the current document and recover local drafts.

The house and the ghost appear before you connect. Turn off
`spook.sidebar.alwaysShow` to hide them until needed. Use **Spook: Show Home Assistant Sidebar** to reveal it.
You can move any view to another sidebar, hide it, or use its command
from the keyboard.

On a fresh profile, **Devices and Entities** starts expanded with **Connect to Home Assistant**.
VS Code remembers your layout if you collapse it. While disconnected, open **Spook** or expand **Devices and Entities** to
return to the welcome page. Spook leaves unsaved editors in focus. Turn off `spook.sidebar.showWelcome` to skip it. Run
**Spook: Get Started with Spook** to reopen it at any time.
For example, run **Home Assistant: Focus on Local Drafts View**, then press **F1**
and choose **Spook: Refresh Local Drafts**. With a draft selected, press
**Shift+F10** to compare it with the original or resolve a conflict.

| View                    | What you can do                                                                                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home (your home’s name) | Edit managed automations, scripts, dashboards and scenes.                                                                                                                                                                                 |
| Devices and Entities    | Browse the house, inspect an entity or watch it change.                                                                                                                                                                                   |
| In This Document        | Jump to YAML, check problems, explore targets and open recent runs. Pin the outline while working in another editor.                                                                                                                      |
| Local Drafts            | Open, compare or discard unpublished edits grouped by home, even while disconnected.                                                                                                                                                      |
| Watch                   | Follow pinned entities and selected Jinja templates.                                                                                                                                                                                      |
| Recent Runs             | The last runs of all automations and scripts, newest first. Open a run, or use the pencil to edit the automation or script.                                                                                                               |
| Catalog                 | Search triggers, conditions and actions together. Expand a section to browse by integration. Inspect inputs, open documentation, copy an ID or insert a snippet on a matching blank row or empty list. Inserting a snippet never runs it. |
| Icons                   | Search by name or keyword and filter by icon set. Select an icon to preview it, copy its ID or insert it into YAML.                                                                                                                       |
| Repairs and Logs        | Inspect current issues and recent log entries, filter by text or severity, and open Home Assistant for the full details.                                                                                                                  |

**In This Document** shows up to 50 problems for the current document or
linked section. Select a problem to jump to the exact YAML. For managed
automations and scripts, expand **Recent runs** for the last five retained
recordings. Selecting a run opens its recorded configuration without
executing anything. **Resolved targets** shows the entities that
up to eight steps with an area, floor, device or label reach. Entities the step
cannot use are left out. When Spook does not know what a step takes, it lists
all of them and says so. Expand a step to see up to 32 entities and select one
to find the target in YAML.

Drag a trigger, condition or action from **Catalog** onto a matching blank
list item or empty list in an automation or script. This inserts editable
YAML without running anything.

Use **Open Icons in Editor** in the **Icons** toolbar or run
**Spook: Open Icons in Editor** to browse the grid in a full editor tab.

**Icons** keeps search at the top of the grid. Try `lamp`, `mdi:lamp`
or a keyword from a custom set. Use the arrow keys to browse results.
**Insert** replaces the icon under the cursor in a linked or managed
document. **Copy ID** also works when no document is open.

**In This Document** follows the automation or script under the cursor in
a linked file. Expand a repeated entity to jump to each use. In blueprint
instances, select an input to jump to its key. The view stops following
entity states when hidden. A pinned section follows insertions above it.
If an edit removes or splits the section, the view releases the pin.

The welcome note of Spook is a note, not a problem. It has its own icon and
comes after the repairs, and does not count as one.

Use **Group repairs…** in the filter menu to group issues by severity or
by the affected entity, dashboard or YAML file. For issues without an
identified object, look under the integration or **Other repairs**.

Use **Filter by integration…** in **Repairs and Logs** to narrow the
current results to one integration. Counts reflect your other filters.
Rows without a known integration stay visible under **All integrations**.

**Repairs and Logs** masks common credentials before showing or copying
details. Select a row to read its explanation or traceback in a themed tab.
When a Spook repair identifies an automation, script or dashboard, choose
**Open automation in VS Code**, **Open script in VS Code** or **Open dashboard
in VS Code**. Spook checks the connected home for the exact ID or dashboard
path. It opens your managed draft or the original YAML in a linked folder.
For **HTTP YAML configuration is ignored after migration**, choose
**Open configuration.yaml** to jump to the top-level `http:` block.
If Spook cannot locate a unique block, the file opens at the top.
A repair can also point to a configuration file without a line number.
Spook accepts an explicit file field or a single unambiguous YAML path
shown as inline code in the repair text. It also recognizes a literal
`configuration.yaml`. Paths supplied through substitutions in prose do
not become links. The file must belong to the current home's trusted
project or be shared by that home. Opening a repair never saves changes
or runs an action.

Open Repairs or Logs in the integrated browser using your Spook sign-in.
Switching homes closes the detail view.

Choose **Filter Repairs and Logs…** → **Filter logs by time…** to narrow the
log to the last 15 minutes, hour, six hours or day. Repairs stay visible
regardless of age. When the source is known, right-click a row to open its
integration in Home Assistant.
When Home Assistant reports a YAML file and line, choose **Open Reported YAML**
on the row or in the details editor. Spook checks the folders linked to this
home and opens the line only when one project matches. Without a linked
folder, Spook opens the file on the connected home itself. Save and Auto Save
then write directly to the home. The line number comes
from the server and may have moved in a local edit. A failed configuration
check also offers **Show Repairs and Logs**.

Review the text before sharing it. Refresh logs manually if Home
Assistant is not configured to emit system log events.

### Explore entities and follow them into YAML

In **Devices and Entities**, use **Group Entities By…** to browse by domain, label or
location. The location tree shows floors and areas with their configured
icons. Floors start at ground level and go up, followed by basement levels
from the nearest down. Areas without a floor are under **Other areas**. A
home without floors starts with its areas. Expand an area to find its devices.
Devices and entities without an area appear last, under **Not in an area**.

The states of the entities you can see follow your home, in the words Home
Assistant uses. Hover over an entity for the value to use in YAML. Spook
follows up to 1,000 entities at once and says so when more are open. Updates
pause while the view is hidden.

Select a device name to see its entities, icons and live states.
Device and entity tabs show the floor and area under the name when assigned.
Use the arrow beside the name to expand the tree. Select an entity to see
its current value, location and attributes. The copy icon next to a
device or entity ID copies the ID. Filter attributes by name or value.
The **{{ }}** button copies a template for that attribute. Spook hides
sensitive attribute values and summarizes collections.

For a UI-managed input, timer or counter, select **Manage helper** to
open Home Assistant’s Helpers list filtered by the entity ID. For YAML
helpers in a linked folder, use **Open definition** to go to the file.

**Overview** shows Recorder history for 1, 3 or 24 hours. Numeric values
use a stepped graph. Other states use a timeline. Hover or use the arrow
keys to inspect changes. Unknown and unavailable periods appear as gaps.
The chart keeps up to 2,000 readings. Live updates pause when you hide
the tab and resume when you return.

The **Used in** badge counts saved items with direct references.
A **+** indicates partial results. Select the tab to see matches in saved Home Assistant automations,
scripts and dashboards. Compatible homes also include scene membership
for entities. Device searches match the device ID itself. Select a result
to open its first matching reference. Use **Find references in folder…**
on an entity to search linked YAML separately.

In the view’s **…** menu, choose **New Floor…** or **New Area…**. You
can set a floor level and pick an icon. To create an area on a particular
floor, right-click the floor and choose **New Area…**.

Drag one registered device or entity onto an area, or open its context
menu with **Shift+F10** and choose **Move to Area…**. Moving a device also
moves entities that inherit its area. Explicit entity assignments stay in
place. Choose **Use device area** to clear an override. Review the destination
and home before confirming. The change goes directly to Home Assistant.

Use **Filter Entities…** to hide disabled, hidden or unavailable entities
independently. Each filter counts an entity once, even when it has several
labels. If a filter hides the entity you try to reveal, Spook names the
matching filters and offers to change them. Right-click a device and choose **Open Device in Home Assistant**
to see its device page. Your Watch list stays visible. Use **Spook: Find Entity…** to search across the home by name, ID,
alias, label, location or state. Combine words such as `kitchen unavailable`
to narrow the results. Search ignores accents and puts exact names and IDs
first, followed by prefix matches. The picker shows up to 250 matches at
a time. Their readings update while the picker is open. A state filter hides rows that stop matching and brings them back when they match again. The picker follows up to 250 candidates per query, so narrow broad searches by area or device to follow the ones you care about.

Press Enter to inspect the selected entity. Use the buttons on a result
to open its definition, find references or look it up in Home Assistant.
The buttons depend on the connected home's capabilities and linked folders.

**Spook: Search Devices, Areas and Entities…** also finds floors and
labels. Type a phrase such as `hallway lamp` and press Enter to send it to
Spook on the selected home. Spook searches names, aliases, locations and
synonyms, and can match minor spelling mistakes. It returns up to 100 results
in order of relevance and marks partial matches. Type again to filter the
results locally. Select an entity to inspect it or a group to browse its
entities. If a device has no visible entities, press Enter and choose
**Open Device in Home Assistant**. For a device with entities, inspect one
of its entities and choose **Open device in Home Assistant**. The external
link button on a device opens the same page directly. On older homes,
**Find Entity…** still searches the local inventory.

- Select an entity or run **Spook: Inspect Entity…** with the cursor on its
  ID. The inspector shows the owning integration when available. Search
  by integration name or ID in the entity picker. Inspect attributes, copy a state or template, find references or follow
  a recorded run. With History available, see up to 100 significant state
  changes from the last three hours.
- Use **Spook: Watch or Stop Watching an Entity** to keep an eye on up to 50 entities per
  home. Spook remembers the IDs and subscribes to their states while the
  **Watch** view is visible. Signing out or forgetting the home clears its
  watched entity IDs. Use **Refresh Entities** to load the whole list again.
- With focus in **Watch**, use the arrow keys to move between rows.
  Screen reader labels include the entity name, literal ID and reading.
  A template without a name is announced by its place in the list, so its
  source stays out of the spoken label.
- Right-click a pin in **Watch** and choose **Move Watch Up** or **Move Watch Down**.
  Each home remembers separate orders for entities and templates.
  Moving a template keeps its current result or paused state.
- Right-click an automation or script in **Home Assistant** and choose
  **Add to Watch**. You can also run the command from a saved managed
  item. **Watch** shows whether an automation is enabled or a script
  is running, plus the last trigger time when available. Choose **Open
  Definition** on a watched row to return to its YAML. With a linked
  configuration folder, you can also jump from Watch to the YAML for a
  helper, scene or template entity that Home Assistant identifies. Removing a watch
  leaves the file and any pinned shortcut in place.
- Drag an entity into managed YAML or a linked configuration to insert its ID.
  Drop several onto an empty `entity_id:` or `entities:` value or a blank list
  item under either key to insert a YAML list.
- Run **Spook: Show Entities in Document…** to check literal references in
  the current automation, script or dashboard. Missing IDs appear first.
  In local configuration files, **Find All References** (Shift+F12) also
  works offline and includes unsaved edits.
- In a managed or linked automation or script, place the cursor on an action
  or its target and run **Spook: Show Which Entities This Reaches…**. Spook sends the target
  to Home Assistant to show which entities it includes or excludes. Entities
  the step cannot use are listed apart, under **Not for this step**. This does
  not execute the action. If part of
  the target is a template, Spook sends only literal IDs and marks the
  preview as partial. Select an **Unresolved** row to jump to the template
  in YAML. Its result can add or remove matches.
- In a managed draft, use **Compare Target with Saved Version…** to see
  which entities the draft adds or removes after exclusions. Both sides
  use today's home inventory. Spook skips templated targets and cannot
  compare steps it cannot match to the saved version.
- On a blank list row or an empty list such as `triggers: []`, run
  **Insert for Target…**. Search for a floor, area, label, device or
  entity by name or ID. Home Assistant lists applicable triggers, conditions
  or actions for that position. For a group, at least one member must match.
  Spook checks again before inserting the original target and placeholders
  for required fields. The command only edits YAML.

Use **Explore Dependencies with X-ray…** from an entity to see what
uses it and which devices it depends on. Follow an automation or script
to inspect its targets, open a linked dashboard, or go back one step. Back
keeps what you searched for, and the row you chose.
Right-click an entity or a device in the sidebar and choose **Open X-ray
Dependency Graph** to keep the relationships beside your YAML. Read it
from left to right: **Uses** is what the item needs, the item itself is in
the middle, and **Used by** is what needs it. In a narrow tab the same three
are below each other. Press `/` to filter by name, ID or role. Select a card
to put that one in the middle, including devices behind a hub. **Back**
returns to the card you came from. **Open in Spook’s X-ray** shows the same
item in the Spook panel of your home, in your browser.

X-ray describes the home’s saved configuration. **Show in YAML** looks
for the exact reference in the current draft. If several lines match,
choose one. Edited drafts and indirect relationships may have no literal
match. **Refresh** reads the latest saved relationships.

When Spook could not read everything, X-ray lists what it did not check
and offers **Try Again**. One side can fail while the other is complete.
Only a complete check says that nothing was found. Spook only knows
everything an item uses for automations and scripts, and says so for the
rest. If the connection drops, an open graph and inspector keep what
they had and say from what time it is. Signing out or changing homes
clears them.

### Follow an ESPHome device

Right-click an ESPHome device in the Entities tree and choose **Open ESPHome
Configuration…**. You can also search by node name from the Command Palette.
Spook looks under `esphome/` in trusted configuration folders linked to this
home. It compares the node name Home Assistant knows with `esphome.name`,
including simple local substitutions. Renaming a device in Home Assistant
does not rename the node.

If a name depends on packages or a MAC suffix, Spook skips that file. A
duplicate match or an incomplete scan stops navigation. Spook leaves firmware
editing, formatting and uploads to ESPHome. In a linked firmware file, choose
**Explore ESPHome Device Dependencies** to see automations and other uses
of the device in X-ray.

**Open ESPHome Device Builder** opens the app through Home Assistant when
its latest successful device list includes this node. Select the device in
the app. This also works without a linked configuration folder.

## Open a dedicated home workspace

Connect as an administrator and run **Spook: Open Configuration Folder**.
Explorer then has the configuration folder of your home, under the name of
the home: `configuration.yaml` and what is next to it, with your own comments
and folders. No SSH, Samba or local copy is required. Files open with entity
suggestions from the connected home and current states on hover. No separate
folder link is needed. Use the Home Assistant sidebar to
edit UI-managed automations, scripts, scenes and dashboards independently.

In an empty window, VS Code starts over with the folder. In a window that has a
folder already, the folder of your home comes below it. Nothing opens by
itself: the folder is there after you asked for it, and comes back with the
window.

On desktop, select the globe next to your home’s name or run
**Spook: Open Home Assistant in VS Code**. For a direct desktop sign-in, Spook
uses a one-time handoff to open the integrated browser as the same user.
Signing out of Spook revokes that browser session. An existing independent
browser login stays in place. Studio Code Server, manual tokens, older
integrations and homes under a URL prefix use the browser’s own sign-in.

The tab opens automatically on a direct connection when the window is empty
or only Welcome to Spook is open. Turn off `spook.browser.openOnConnect` to
open it manually. **Spook: Open Home Assistant in Browser** remains available
for your external browser.

### Work with the files

When a file of your home is active, the status bar shows **Save →** or
**Auto Save →** followed by the name of the home. Both write directly to that
home. Auto Save on a managed draft keeps the changes local.

- **Create, rename, move, copy and delete** as in any other folder, one file
  or a whole folder. Deleting asks first and is for good: your home has no
  trash. **Undo** in Explorer reverses a new file, a rename, a move and the
  deletion of a file up to 5 MB, as long as the window stays open.
- **Upload.** Drag files or folders into Explorer, or paste them. A file that
  exists already is replaced only after you say so. A notification shows how
  far a large file is, with **Cancel**. When an upload stops halfway, the file
  it would replace comes back. When the disk is full, it can come back next to
  its place, with `.old-` in its name. The new file gets the permissions of the
  old one.
- **Unsaved changes stay yours.** A file with unsaved changes in an editor is
  not replaced or deleted. Save or revert those first.
- **Download.** Right-click a file or folder and choose **Download…**. In a
  browser, a folder needs one that can save folders, like Chrome or Edge.
- **Search.** **Spook: Search Text in Home Files…** searches these files on
  your home. The Search view of VS Code does not look in a folder that is
  not on your computer.

Saving a file doesn't reload Home Assistant. The status bar offers the reload
it needs, see [reloading](#check-reload-and-restart).

### When something changes on the home

While the window has focus, Spook looks for changes about every 10 seconds,
and at once when you return to the window. It looks at the open files and the
folders you have expanded. Unsaved changes stay in your editor.

Spook refuses a save if the file changed since you opened it, and offers
**Compare** to put both next to each other. Save from there and choose
**Overwrite** to keep yours. That replaces the version you see there. Did the file
change once more in the meantime? Then Spook refuses that save too.

The same goes for deleting. When a file changed since Explorer showed it to you,
or turned into a folder, it stays. So does something Explorer did not show you
yet. Look at it, and delete it again.

If the connection drops during a save, Spook looks at the file once your home is
back and says whether the save arrived. It never sends a save again by itself.

After a restart of VS Code, the folder is back in Explorer and waits for the
connection. The view **Configuration Folder** below it says what it waits for.
In a browser you sign in again, because a browser does not keep your sign-in.
Signing out empties the folder.

### System files

Explorer leaves out what Home Assistant keeps for itself: `.storage`, `.cloud`,
the database, `.HA_VERSION` and `.ha_run.lock`. Turn off
`spook.configurationFolder.hideSystemFiles` in user settings to see them. The
setting only changes what you see: what is closed stays closed.

### What stays closed

Some things have a lock in Explorer. Hovering over one says why it is closed.
Nobody can open, change, move or delete them
from VS Code, and a folder that holds one cannot be moved, copied or deleted.
Your home decides this, not VS Code. The first two are system files, so you see
them only with the setting above turned off.

| What                                          | Why                                                  |
| --------------------------------------------- | ---------------------------------------------------- |
| `.storage` and `.cloud`                       | Home Assistant keeps its settings and sign-ins here  |
| The database, also when it has another name   | Home Assistant writes to it all the time             |
| `backups` and other files of a backup         | A backup has a copy of everything, sign-ins included |
| Files in which an integration keeps a sign-in | Like `.ios.conf`, `lutron_caseta-*.pem`, `zigbee.db` |
| Links that lead out of the folder             | They would open the rest of the system               |
| Files with a second name on the disk          | The other name can be one of the above               |

`secrets.yaml` is an ordinary file here. Open, edit and search it like the
rest.

### Who can reach these files

- Every administrator of your home can open the folder, with a connection of
  Spook for VS Code. Your home checks that again for each request. Somebody
  who is no longer an administrator, or whose sign-in was removed, gets
  nothing from then on.
- Administrators can change how your home runs, including the code in
  `custom_components` and commands in YAML. Make somebody an administrator only
  when you trust them with that.
- Other extensions and AI agents in the window can read and change what is
  open there. Spook says so the first time you open the folder.
- Copilot tools of Spook do not read `secrets.yaml` or `.storage`.
- The folder needs a trusted window. VS Code asks for that when needed.
- Use HTTPS. Keep Home Assistant WebSocket debug logging off while editing:
  debug logs can include file contents. Spook writes no contents and no names
  of files to its own log.

### Limits

- One file can be up to 256 MB, and one copy up to 20,000 files.
- Explorer shows the first 20,000 entries of a folder, by name, and says so
  when there are more.
- Your home keeps some disk space free, and refuses an upload that would take
  it.
- Replacing a whole folder cannot be undone, as VS Code says when it asks.
- Files on another disk, like a network share inside the folder, can be
  edited but not moved to the rest of the folder.

If your home has another name than the one in Explorer, run **Spook: Open
Configuration Folder** from a window without this folder to use the current name.

## Open a Home Assistant terminal

Click the terminal icon beside your home name or run **Spook: Open Home
Assistant Terminal**. In a trusted desktop window with only the configuration
folder of a home, **Ctrl+Shift+Backquote** uses the same command. It waits
for the connection to restore and never starts a local shell.

VS Code’s **+** and **New Terminal** open your usual shell, on your own
computer. Use the arrow beside **+** and choose **Home Assistant** for a
terminal of your home. Check the terminal title before typing commands.

On Home Assistant OS, Spook checks for the running **Terminal & SSH** and
**Advanced SSH & Web Terminal** apps. Choose one if both are available,
then check the home address and confirm.

The shell runs inside the app with its permissions. It uses Home Assistant
Ingress and your existing account’s access. You don’t need an exposed SSH
port. Use HTTPS to protect terminal traffic. The app shares its tmux
session with its web terminal, so others using that terminal can see your
input and output. Spook leaves the current directory and running commands
alone. Spook rechecks access to the selected app every 30 seconds. A failed
check, changed Ingress route or stopped app closes the terminal connection.
Closing the terminal or switching homes disconnects the view.
Commands in tmux can keep running.

On installations without Supervisor, including Home Assistant Container,
the profile opens an explanation instead of a shell. On Home Assistant OS,
if neither app is accessible, the terminal shows setup instructions and a link
to **Advanced SSH & Web Terminal**. Press Enter to close the explanation.
The profile is unavailable in VS Code Web and Studio Code Server. Spook never installs
or starts an app for you.

## Navigate configuration files

Open the language status menu in the status bar to see which checks
Spook runs on the current file. It also tells you when the include scan
was incomplete or a syntax error prevented structural checks.

Open a trusted workspace folder with `configuration.yaml` at its root.
Spook follows YAML includes in that folder through VS Code’s filesystem,
including remote workspaces. This works offline. Your normal file saves,
Git workflow and explicit file associations stay in place. Spook does not
send these files to Home Assistant.

If `configuration.yaml` is in a subfolder, open it and run **Spook: Use
Configuration Folder…**. Spook checks only the selected path. **Add Folder**
keeps your current folders and adds the file’s parent as a separate root.
In a browser with a single folder, **Open Folder** replaces the current folder
in the same tab. Save the workspace first to keep both folders.
Choose **Keep Offline** or link the new folder separately.

Use **File > Save Workspace As…** to reopen the same set of folders later.
Existing local drafts stay with the original workspace. Reopen that workspace
to recover them.

- Type `!` in a YAML value to choose a Home Assistant tag. The suggestions
  explain how each directory include combines files. In blueprint files,
  the list also includes `!input`.
- In a blueprint definition, press **Ctrl+Space** under an input’s
  `selector:` to choose a control, then again beneath the control to see
  its settings. Required settings come first. Hover over a key for help.
  Spook suggests values for switches and fixed choices such as a number
  selector’s `mode`. Use **Quick Fix** on a misspelled setting to replace
  just that key. These checks work offline, including inside input sections.
- A selector’s filter works the same way. Under `filter:`, `entity:` or
  `device:`, choose what to match on. `domain:` suggests entity domains, and
  `device_class:` only the classes that exist for the domains beside it. The
  `fields:` of an object, the `choices:` of a choose and the `options:` of a
  select complete too, with the selectors inside them.
- Type a path after `!include` or inside `use_blueprint.path`, or press
  **Ctrl+Space** for suggestions. Choose a folder to browse its contents.
- Hover over a path to see how Home Assistant combines the files.
  **Go to Definition** (F12) opens a file or lists a directory’s YAML files.
- Run **Spook: Go to Including File** from a fragment to jump back.
  Use **Show All Including Files** for nested parents, or **Find All
  References** on an include path to see where else it is used.
  Choose a location if several files include it.
- Check **Problems** for missing paths, file and directory mismatches, and
  circular includes. Spook uses open edits when checking references.
- Run **Spook: Check Configuration Includes** from a configuration file to
  search the folder’s include problems, including those in closed files.
  The results include missing paths and YAML syntax errors in those files.
  Pick a result to jump to its source. Open **Problems** on an include to
  follow related locations through nested files. Hover over a directory include to see
  which files Home Assistant may ignore or which definitions overlap.
  **Problems** links the include and the affected files.
- Spook follows nested includes and declared YAML dashboards. It checks
  directory merges for the wrong YAML structure, repeated top-level keys
  and duplicate filenames in named includes. It skips ambiguous YAML and
  leaves the choice of which definition wins to Home Assistant.

Package files follow their include context. With
`homeassistant.packages: !include_dir_named packages`, start each file with
integration keys such as `automation`, `script` or `template`. With
`!include_dir_merge_named`, put those keys under each package name.
Hover over a key for help, or press **Ctrl+Space** for suggestions.

On a new list item under `template:`, use **Ctrl+Space** to start a sensor,
binary sensor or blueprint. The Outline lists template entities and blueprint
instances. Selecting one takes you to its YAML.

In trigger-based template blocks, edit triggers, conditions and actions with
the same linked Home Assistant suggestions as in automations. Inside a
sensor state template, complete `trigger.to_state`, hover over a variable
or press **F12** to jump to its declaration. Spook checks block structure
and sensor keys even when disconnected.

In a linked project, press **F12** on an automation, template entity, YAML
helper or scene ID in an automation, script, dashboard or Jinja state lookup
to open its YAML definition. For automations, the registry ID must match
one explicit top-level `id` in the linked configuration. A trigger ID or
matching alias alone cannot identify the automation. Spook
matches the entity registry's unique ID, including any template block prefix.
Renaming the entity in Home Assistant keeps the link working. UI helpers,
missing unique IDs and duplicate declarations have no unique YAML destination.

F12 also works on entity IDs in blueprint entity and target inputs, including
values in linked input files. Spook checks the blueprint selector first so
ordinary text that looks like an entity ID stays plain text.

For a known entity without a matching YAML definition, **F12** opens the
inspector when its read-only snapshot first becomes active. Press **Escape**
to read the snapshot. Choose **Inspect Entity** above the name to reopen
the inspector. The snapshot clears on disconnect. In managed drafts, automations and scripts
still use their own document navigation.

You can also right-click an entity in the Home Assistant sidebar and choose
**Open Definition**, or select it in the entity inspector. UI-managed automations
and scripts open in the home editor. For file-owned ones, Spook checks the
linked folders for a single matching automation ID or script key.
For scenes, add an explicit `id` in YAML.
For helpers, the linked folder must contain the same YAML key and Home
Assistant must confirm that the helper is YAML-managed.

For template blueprints, Spook reads the definition under
`blueprints/template/` in this workspace. Hover over the path or an input
name, or use **F12** to open its definition. A linked home adds live
entity details and selector-aware suggestions.

Spook understands `!include_dir_list`, `!include_dir_named`,
`!include_dir_merge_list` and `!include_dir_merge_named`. Directory includes
recurse through visible `.yaml` files. Include navigation skips secrets files, hidden
paths, symbolic links reported by the provider and paths outside the
configuration folder. Large projects have scan limits. Use Home Assistant for full
configuration validation.

### Edit other configuration files

Press **Ctrl+Space** under an integration in `configuration.yaml`, a package
or an included section. For example, under a named `rest_command` choose a
`method`, or select a platform under `sensor` to see its options. Hover over
a recognized key to see its type, choices or documentation.

Spook ships an offline catalog generated from the Home Assistant source
pinned for this build. Generating it reads Python declarations without
importing integrations or running their setup. Spook checks literal options
where the schema is clear. For a misspelled option with one clear match,
press **Ctrl+.** to change the key or review the edit first. The value and
comments stay in place. You can also complete a choice from the middle of
a quoted or plain value. Spook leaves custom platforms and dynamic rules to
Home Assistant. Package files may supply required keys elsewhere, so Spook
skips missing-key checks when a section can be merged.

Spook reports an error for a known integration section or platform whose
YAML support has ended. Where the catalog records an explicit deprecation,
Spook warns during the transition and offers no removal until support ends.
For example, Home Assistant deprecated the Telegram notification platform in
2025.11 and removed it in 2026.11. The separate `telegram_bot:` section
stopped accepting YAML in 2026.1.

The message distinguishes the UI migration release, when known,
from the release that removed YAML support. Hover the error to open the
Home Assistant release notes for each documented change. A linked folder uses the
connected Home Assistant version. Offline checks name the catalog version
they use. While a linked file with obsolete YAML is open, Spook watches
configuration entries for loaded imports. Files share one subscription
per home. If the subscription is unavailable, Spook checks on validation.
Neither check sends your YAML or domain names. One imported entry
cannot establish that every setting in your file was transferred.

Verify the settings under **Settings → Devices & services** first. Then
use **Quick Fix** on the obsolete section to review its removal. The edit
stays in your workspace and leaves any referenced files intact.

Spook uses the include graph to recognize scenes, groups, timers, counters,
input helpers, themes and entity customizations. Use **Go to Symbol in Editor**
to find an entry. Hover over a key for an explanation or press **Ctrl+Space**
for suggested keys. After `initial:` in an `input_select`, choose from that
helper’s own options. Spook keeps quoted choices such as `"on"` as strings.
It also suggests numeric and text input modes, boolean settings and time
units inside a timer’s `duration` mapping. These suggestions work offline.

After `unit_of_measurement:`, press **Ctrl+Space** for Home Assistant units.
An `input_number` can use a custom unit. For sensors and numbers, Spook
uses the `device_class` in the same YAML mapping to narrow the list.
For example, `illuminance` suggests `lx` and `temperature` suggests
`°C`, `°F` and `K`. These suggestions also work offline.

In a linked folder, press **Ctrl+Space** under `homeassistant.customize`
to select an entity by name or ID. Hover over the key to see its current
state. Under `customize_domain`, suggestions show how many entities each
domain has in the connected home. Existing keys are left out of the list.
Patterns under `customize_glob` remain free-form.

In Home Assistant theme files, hover over a color swatch to edit a quoted
hex value, `rgb()` or `rgba()`. The picker recognizes light and dark mode
overrides and supports transparency in `rgba()`, `#RGBA` and `#RRGGBBAA`.
Spook leaves CSS expressions, tagged references and shared anchors alone.

These checks cover common mistakes such as a minimum
above a maximum or a scene without entities.

Spook also recognizes Assist sentence files under `custom_sentences/<language>/`
and dashboards declared directly in `lovelace.dashboards`. It checks sentence
structure within each file. Inside spoken phrases, type `{` for a slot list or
`<` for an expansion rule. Hover over the name to see where it comes from.
Press F12 to jump to its definition. A list or rule in the current intent
group takes precedence. Spook checks up to 128 other files in the same
language folder, including subfolders. Home Assistant supplies the built-in
`name`, `area` and `floor` lists at runtime.

File dashboards get the dashboard outline and key hovers. Link a home for
suggestions based on its current dashboard data.

### Navigate automations and scripts offline

Use **Go to Symbol in Editor** (⌘⇧O on macOS, Ctrl+Shift+O elsewhere)
or the Outline view to jump to an automation, script, trigger, condition
or action. **Expand Selection** grows from a value to the surrounding
field, step and branch.

Press **F12** on a literal `script.welcome` call to open its local definition.
Use **Find All References** (Shift+F12) on a script key to see callers
across included files, including targets of `script.turn_on`. Spook uses
the current folder’s include graph and open edits. Literal entity reads in
templates also appear in references. Dynamic IDs are skipped.

Offline, Spook matches script names literally. When the linked home provides
script ownership, **F12**, **Find All References** and **Show Call Hierarchy**
follow registry renames. For example, if you rename the entity to
`script.greet`, the direct action stays `script.welcome`. A `script.turn_on`
target of `script.greet` leads to the same YAML definition.

Use **Go to Symbol in Workspace** (⌘T or Ctrl+T) to find automations
and scripts by alias or ID across trusted configuration folders. Each result
shows the file it came from. Type `script.` in an action or script target to
complete local script IDs, including scripts you have not loaded into Home
Assistant yet.

Above a script stands who calls it, such as **Called by 4 automations and
1 script**. Above a blueprint and above each macro in `custom_templates/` stands
who uses it. Select the line to see them by name and go to one. This works in
drafts, in linked files and in files on your computer.

An unsaved change can stop fitting somebody who uses it. The line then says so,
such as **Called by 4 automations · 1 no longer fits**, and a warning in
**Problems** names who and why. Spook looks at the fields of a script, the inputs
of a blueprint and the arguments of a macro, by name and by position. The warning
does not stop a save, and what did not fit before your change is not mentioned.
After you save, Spook compares with the new text. Auto Save to a file does not
count as such a save.

**Nobody calls this script** means everything was read. **No callers found** means
something was not, and the line adds **only the files were counted** or **not
everything was read**. Hover over the line or select it to see what was left out.
Calls through a template, a blueprint, an area, a label or a group are never
counted, and neither is a macro name that a template puts together. Automations,
scripts and dashboards made in Home Assistant count while the home is connected
and the file belongs to it. A lost connection leaves the line as it was.

Choose **Show Call Hierarchy** on an automation or script to explore callers
and outgoing calls. Spook follows direct calls and literal `script.turn_on`
targets. A call to `script.turn_off` is a reference, but it does not start a
script. A missing or ambiguous definition has no call hierarchy entry.

In a template, hover over a local variable, jump to its definition or find
its references. Each automation or script has its own variable scope.

Use **F2** to rename a local variable or an explicit trigger ID in one
automation or script. Renaming a shared trigger ID updates the whole group
and its trigger conditions. Spook skips ambiguous edits, including names
that templates may access indirectly.

In a trigger condition, complete an ID, press **F12** to see its triggers
or use **Quick Fix** to replace an unknown ID. The Problems panel also
shows YAML errors and duplicate keys. On legacy keys such as `service:`,
use **Quick Fix** to update that key or all supported uses in the file.
Review changes in the editor and save as usual. These tools work without
a connection to Home Assistant.

In file-backed YAML, type `*` to complete a previously defined anchor.
Press **F12** on an alias to jump to its `&name`, **Shift+F12** to find uses,
or **F2** to rename the anchor and its aliases together. Each included file
has its own anchors. Spook flags references that cross that boundary,
point forward or refer back to an enclosing anchor. Formatting preserves
supported anchors and merge order. Spook leaves ambiguous merges alone.

Where a key starts, `<<: *name` completes as a whole. Hover over an anchor or
alias to see what it stands for. An anchor that nothing in the file uses is
faded, with a **Quick Fix** to remove it.

**Refactor…** on an alias or merge replaces it with its content. In a merge, the
keys that are there already win. On YAML that occurs more than once in the file,
**Reuse repeated YAML** gives the first one an anchor and turns the others into
aliases. Occurrences with comments stay as they are.

Run **Spook: Copy YAML Path** on a field. **Spook: Go to YAML Path…**
accepts that path or a Home Assistant validation error. If the error uses
a path relative to one automation or script, put the cursor in that item
before running the command.

### Use suggestions from your home

Spook offers to link a trusted local folder when it recognizes Home Assistant
in the root `configuration.yaml` or finds a regular `.HA_VERSION` file
beside it. Common signals include `homeassistant:`, `default_config:`,
automation and script definitions, and their include tags. Zigbee2MQTT’s
Home Assistant discovery settings alone do not trigger a connection or
a link prompt. Choose **Link Folder…**
to select a home and confirm the link. **Keep Offline** remembers your
choice for that folder. Closing the notification dismisses it for this
session. The prompt itself never connects to a home.

You can always run **Spook: Link Configuration to Home Assistant…**, even
with no editor open. In Restricted Mode, choose **Manage Workspace Trust**
if you trust the folder. If another home is already connected, choose
**Choose Another Home…** to switch. Connecting changes the active home
for this window. A folder link changes only after you confirm it.

Each workspace folder remembers its own link. The language status menu
shows **Local YAML**, **Linked** or **Link paused**. When you switch homes,
live checks pause for folders linked to the previous home. Choose
**Connect to Linked Home…** to resume them without retyping the URL.
Offline editing continues to work.

- In an automation or script, use **Ctrl+Space** for actions, triggers,
  conditions, fields and targets. Hover over an entity for its latest state.
  Accepting an action, trigger or condition adds its target and required
  fields with the cursor on the first one. Undo once to remove them again.
- Hover over keys in `configuration.yaml`, include tags and `!secret` for
  explanations and documentation, even before connecting.
- Inside a YAML block scalar (`|` or `>`) in an automation or script, use
  **Ctrl+Space** on an indented blank line or type `if`, `ifelse`, `for`, `set`,
  `expr` or `comment`. Use Tab to move through the Jinja snippet.
- Hover over functions, filters, tests and common methods in Jinja expressions
  for descriptions and links to [Home Assistant’s template reference](https://www.home-assistant.io/template-functions/?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode).
  Spook checks explicit calls against available signatures from the connected
  home and offers a quick fix for unambiguous keyword typos.
- Complete Home Assistant template functions and see parameter hints.
  Hover over a helper for its signature. Inside quotes, use **Trigger Suggest**
  to search by name. For example, `area_id('')` suggests area names and
  device and entity IDs. `area_entities('')` inserts an area ID.
  `integration_entities('')` lists domains and configuration entry titles,
  and `config_entry_attr('', 'state')` suggests the matching entry IDs.
  Inside `expand(['light.hall', ''])`, complete the second item without
  seeing the first light again. The editor escapes inserted values for
  both the Jinja string and YAML.
- Use **Spook: Pick Icon…** in an icon field to browse the home's icon sets.
- Use **Quick Fix** on an unknown action such as `light.turn_onn` to see
  close matches registered on this home. Spook skips templates and
  `script.*` calls because local scripts may be waiting for a reload.
  Turn off `spook.checks.namesAndFields` to disable these warnings, and the
  ones below about values and targets, in linked files and managed drafts.
- Check literal values against the home’s action, trigger and condition
  schemas. **Quick Fix** can correct a numeric limit or a likely spelling
  mistake. On an action, trigger or condition, use **Quick Fix** to insert
  missing required fields, then press Tab to fill them in. When the home
  describes several complete alternatives, choose the set you want. Spook
  leaves existing values alone and skips alternatives that conflict with
  keys you already entered.
- For `input_number.set_value` and `number.set_value`, select an entity
  and hover over `value` or its number to see the range, unit and step.
  When multiple entities use the same unit, Spook shows their shared range
  and warns about literal values outside it. A step guides entry. Spook
  leaves the number you typed unchanged.
- Preview supported icons next to their names. Click a color swatch to
  edit a literal RGB or hex color. Color editing also works offline.
- Check **Problems** for broken targets in visible automations and scripts.
  Use **Quick Fix** to replace one occurrence or all matching targets in
  the file. Comments, template strings and tagged inputs are left alone.
  When more than one thing is missing, **Replace 5 Missing Items…** goes
  through all of them, also the literal entity IDs in templates. See
  [Check and repair targets](#check-and-repair-targets).

Spook downloads catalogs and requests details for known actions, platforms
and icons. Checks send the automation, script or template you work on to the linked home
when you open or change it, including unsaved edits. Turn off `spook.checks.askHome` to stop them.
Live results send supported triggers, conditions and template expressions. Set
`spook.live.feedback` to `off` to stop those. Running **Show Which Entities This Reaches…** sends the selected target’s
literal IDs, including unsaved edits, to the linked home. Secret values stay local.
Saving still writes to the file. **Spook: Unlink Configuration from Home
Assistant…** removes the folder link even when disconnected.

### Use secret keys

Type `!secret ` in a configuration file or an included fragment, then use
**Ctrl+Space** to complete a key. An empty key marks the tag as an error
until you enter a name. Spook checks `secrets.yaml` in the same
directory first, then each parent up to the configuration root. A nearer
key overrides one with the same name. The reserved `logger` entry is omitted.

Hover shows the defining file. Use **Spook: Choose Secret Key…** to
replace an existing reference, or use the Quick Fix on a missing key.
If a nearer file is invalid or unreadable, Spook reports that it could
not check the key and stops looking up the directory tree.

Spook reads these files in the trusted workspace and keeps only key names
and locations in its index. It does not send their contents to Home Assistant.
**Spook: Go to Secret Key** deliberately opens the actual secrets file,
where values will be visible. Spook avoids automatic definition previews
for secret references.

### Format configuration YAML

Run **Format Document** or **Format Selection** in `configuration.yaml`,
a reachable include or a blueprint under `blueprints/`. If VS Code asks
which formatter to use, choose Spook. Formatting an ordinary file runs
locally, without resolving includes, environment variables, secrets or
template values. It preserves tag references, scalar spelling and block
text. Spook skips unsafe edits, including anchors, aliases, merge keys
and multiple YAML documents. Select complete lines for range formatting.

### Use Spook alongside other YAML extensions

Home Assistant Config Helper checks every file in its own language mode, and
Spook checks the same Home Assistant files. When that happens, Spook says once
how to see each problem only once: disable Config Helper for that workspace.
It disables nothing itself.

Choose **Spook: Format Home Assistant YAML** to format the current file once,
even when another extension is your default formatter. This command works
locally, including on managed drafts. It leaves template formatting to
**Format Document** and never contacts Home Assistant.

If your formatter only supports ordinary YAML, turn off
**Spook › YAML: Auto Select Language** in that folder. To remove Spook
from the list of file formatters too, set `spook.yaml.format` to `off` in
your user settings. Managed drafts
still have the Spook formatter, without templates. Spook leaves your file associations,
default formatter and other extensions' settings alone.

Managed drafts and recognized local configuration files default to
**Home Assistant YAML (Spook)**. This includes packages, included YAML,
blueprints and dashboards, even when working offline. This mode adds Jinja syntax rules and uses the editor
settings you choose for `[spook-yaml]`. You can switch modes for the open
tab. Matching `files.associations` rules take precedence for local files.
Turn off `spook.yaml.autoSelectLanguage` to keep the usual language mode
when opening local files. Managed drafts still use Home Assistant YAML.

If another YAML extension flags Home Assistant tags or offers competing
suggestions, use **Change Language Mode** in the status bar and choose
**Home Assistant YAML (Spook)** for that editor. Choose **YAML** to switch
back. This mode keeps YAML and Jinja highlighting. It does not link a
folder or grant access to files. Spook continues to check recognized
configuration files and managed drafts. In standard YAML mode Spook
hides its copy of a parser error when another provider reports the same
message and severity at the same position.

### Work with blueprints

Open a definition under `blueprints/automation/`, `blueprints/script/`
or `blueprints/template/` in the same workspace as `configuration.yaml`.
Use **Ctrl+Space** after `!input ` to complete a declared input. Hover for
its name, selector, description and whether it is required. **F12** jumps
to its declaration. **Find All References** includes local uses and input
keys in reachable instances of that blueprint.

For automation and script blueprints in a linked folder, expand **Inputs**
in the document outline. Select an input to jump to its declaration or
expand it to visit each `!input` use. Required inputs are marked.

In an automation, script or template using `use_blueprint`, complete
`path:` from that domain's local blueprints. Under `input:`, complete
remaining keys, with required ones first. Use **F12** on a path or input
to open the corresponding blueprint. Spook needs an unambiguous owner
such as `automation: !include automations.yaml` or a package section.

After an input name, use **Ctrl+Space** for boolean and select choices,
lists and target fields. Select choices show their labels and insert the
stored value. Link the folder to a home to complete entity, device, area,
floor and label IDs. Hover over an ID to check its name or an entity’s
current state. The selector comes from your local blueprint, including
unsaved edits.

The blueprint picker and YAML suggestions use the same device, area and
floor filters. For example, a device that has a door sensor alone won't
appear for a motion sensor selector. Filters can also match manufacturer,
model and model ID when the home reports them. Missing metadata can leave
extra choices in the list. In a managed blueprint instance, the outline
shows live states for entity IDs in entity and target inputs.

If `use_blueprint.input` points to a mapping with `!include`, you can complete
keys and values in that file and press F12 on a key to jump to the blueprint.
**Find All References** includes keys reached through a chain of file includes.
If several files share the mapping, Spook offers blueprint help only when
all uses point to the same blueprint. Missing required inputs are marked
on the parent’s `input` key. Unknown keys and value hints appear in the
included file.

**Problems** checks literal values against supported selectors, including
number bounds and list shapes. These are authoring hints. Home Assistant
can accept inputs outside a selector’s choices. Spook skips dynamic values.

**Problems** also reports unknown, duplicate and unused inputs, missing files
and missing unconditional inputs. To use an input in a template, first assign
its `!input` value to a variable. Mentioning its name in Jinja alone leaves
the input unused. The **Insert required blueprint inputs**
Quick Fix adds empty fields to a block mapping. Use Tab to fill them in.
It leaves existing values alone. Home Assistant performs final validation.

### Insert snippets and IDs

In managed automations and scripts, configuration files and packages,
place the cursor on a blank list row under triggers, conditions or actions
and run **Spook: Insert Snippet…**. In a new draft, place the cursor on
`triggers: []`, `conditions: []`, `actions: []` or `sequence: []` to insert
the first item directly. You can also type `- ` and press
**Ctrl+Space**. Use Tab to move through fields in the inserted YAML.
Nested lists such as `choose` branches and `wait_for_trigger` use the
appropriate snippets.

Start an empty automation or script with **Insert Snippet…**. In an
automation list, use a blank list row. For scripts loaded with
`!include_dir_named`, the filename supplies the ID. In a script mapping,
the first placeholder is the ID. Snippets also cover time patterns,
template triggers, sun conditions and waiting for a template. In an
automation, choose **Trigger ID condition** to branch on what started the
run. **Repeat for each** iterates over a list. **Repeat while** checks before
each iteration and **Repeat until** checks afterwards. Both examples stop
after three iterations by default.

Run **Spook: Generate ID** on a trigger’s `trigger:` or `platform:` line
or a file-based automation’s `alias:` to add a UUID. You can also fill an
empty `id:` in place. Spook preserves existing IDs, quotes and comments.
Home Assistant manages the root IDs of automations opened through Spook.

For a YAML scene or template entity, run the command on its `name:` line.
Spook inserts the scene’s `id:` or the entity’s `unique_id:`. You can also
fill an empty ID or use the entity’s `default_entity_id:` line. The command
leaves the enclosing template block’s identifier alone.

## Search a home

Select the magnifying glass in **Home** or run
**Spook: Search Text in Home Files…**. Enter a word, entity ID or field such as
`mode: queued`. Select a result to open the file at the match. You can
also select text in a draft and right-click to search for it. With the
configuration folder of the home open, the search covers that folder too:
right-click a folder in Explorer to search only there. Closed files, files
over 2 MB and folders like `.git` and `node_modules` are left out.

Run **Spook: Find Where an Entity Is Used…** from the Command Palette. In the
context menu of an editor or of an entity in **Devices and Entities** it is
**Where Used…**. Hover over an entity ID in YAML for the same as a link,
**Where Used**. Choose an entity by name or ID if the cursor is elsewhere. **Blueprint input** marks entity and target
values confirmed by a blueprint selector, including inputs in separate
YAML files. The picker groups results by source.

- **Linked YAML** shows matching files in trusted folders linked to this
  home. From a linked editor, Spook checks the ID against the connected
  home’s entities before searching. If the ID is missing or the catalog is
  unavailable, Spook searches linked files locally. Otherwise the combined
  search sends the ID to Home Assistant. The file stays local.
- **Managed YAML** shows matching lines in automations, scripts and dashboards.
  Open edits take precedence over closed local drafts and saved configurations.
  **Mention** means Spook found the exact ID but could not establish its role.
- **X-ray** shows what Home Assistant currently uses. **Indirect** groups
  targets reached through areas, floors or labels. **Possible** includes
  device matches that might affect a different entity on the same device.
  These entries open the consumer without assuming a YAML line.

Filter by file, role or target. Press **Shift+F12** in a managed draft for
the native references view with managed and linked YAML locations. When
available, read-only X-ray results group direct, possible and indirect
uses. Select a result and use its CodeLens to inspect the consumer. In a
local file, **Shift+F12** searches the configuration project. In a trusted,
linked file it also searches the managed automations, scripts and dashboards
of your home.

Reference requests, including those made by other extensions, send the entity
ID only if the connected Home Assistant recognizes it. File contents stay
local. Turn off `spook.checks.askHome` in user settings to search only your
files. A workspace cannot change this setting.

Right-click
an item in **Home** and choose **Find What Uses This Item** to look for
its entity ID or dashboard path.

Text search ignores case. Entity references use exact IDs and skip YAML
comments. Dynamic expressions can still hide dependencies. Saved file
search requires `editor.search` and returns up to 100 files or 2 MiB per
query. Spook shows up to 500 managed matches, 1,000 linked locations and
500 X-ray results. A picker that stops at one of these limits says so in
its title, like **First 500**. It names the sources it could not read and
offers **Try Again**.

## Check and repair targets

To paste several entities, copy a comma-separated list, one ID per line
or a simple YAML list. Put the cursor after an empty `entity_id:` in a
target and run **Spook: Paste Entity IDs** from the Command Palette.
Editors that support **Paste As…** can also offer it there. Spook
removes duplicates and preserves YAML indentation. A single ID works too.
Use ordinary paste to keep the original text.

Run **Spook: Find Missing Entities, Devices and Areas** from the Command Palette or the
Home Assistant view menu. Spook checks managed automations, scripts and
dashboards, including unopened items. Open drafts take precedence
over saved versions. Filter the list by ID, status or item, then
select a result to jump to the target.

Missing and disabled targets appear first. Availability notes cover
entities with an unavailable or unknown state and registered entities
with no current state. These notes stay out of Problems.

In an open draft, use **Quick Fix** (⌘. or Ctrl+.) on a missing or disabled
target. Choose one occurrence or all matching targets in this draft.
When Spook knows an entity was renamed, the warning shows both IDs.
Choose **Use …** to update just that reference or **Review replacing …**
to see the edit in VS Code’s preview before applying it. The replacement
picker also lets you choose another target. Spook checks the rename again before
editing and skips disabled replacements. This also works in linked YAML.
The home includes confirmed replacements from its 256 most recent rename
records (up to 180 days old) with the registry. No local YAML or missing
IDs are sent for this check. Older versions can only report renames seen
during the current connection.

Did you paste YAML from somebody else’s home? When two or more different
things are missing, **Quick Fix** on any of them also offers **Replace 5
Missing Items…**, with the number in this file. Spook asks one question for
each missing device, area, floor, label and entity, and says where it is
used. What fits there comes first. An entity that was renamed has its new
name on top. You choose, or select **Skip** to leave it as it is. The back
arrow returns to the question before.

After the last question you see one difference. Nothing changes until you
select **Apply**, and one undo takes all of it back. After your first choice,
**Skip the Rest and Show the Difference** takes you there right away. Did you
close a question by accident? Select **Continue** in the message to go on
with the choices you made. Signing out or opening another home forgets them.

This works in drafts, linked YAML and dashboards. Disabled things are not
missing, so they are not in the list. In automation and script templates it
replaces literal entity IDs. Comments, computed IDs and the templates in a
dashboard stay as they are.

In automation and script templates, the same warning and **Use …** fix
work on literal entity IDs such as `states('light.hall')` and
`is_state('light.hall', 'on')`. Only the ID under the cursor changes.
Computed IDs, shadowed helpers and ambiguous expressions are skipped.
A direct script action keeps its action name when the entity ID changes.

The edit is undoable. Save to publish it. Turn off
`spook.checks.namesAndFields` to hide automatic target warnings.

Is it a helper you still have to make? **Create This Helper…** under **Quick
Fix** creates it. It covers `counter`, `input_boolean`, `input_button`,
`input_datetime`, `input_number`, `input_select`, `input_text`, `schedule` and
`timer`. Spook asks for a name and only what that kind cannot do without: the
limits of a number, the options of a dropdown, or whether it holds a date, a
time or both. The last question names the home, because this changes it right
away and not when you save. The helper gets exactly the ID you typed. When that
is not possible, or somebody else took it in the meantime, nothing is created.
If Home Assistant does not answer, Spook looks whether the helper is there, and
never asks for it a second time by itself. It takes an administrator and a
trusted workspace. An AI cannot do it from here.

Something is missing and that is fine? Choose **Ignore in the Whole Home…**
under **Quick Fix**. It is the ignore of Spook’s panel: there is one list, for
everybody in the home. The panel ignores everything that one check found in an
item together, so Spook asks first and names all of it. When the finding
changed in the meantime, nothing is ignored and Spook asks again. **Undo** in
the message brings it back. It covers entities, devices, areas, floors,
labels, actions, trigger IDs, and the states and attributes that templates
read.

What is ignored in the panel has no line in VS Code. The hover says so, with
**Stop Ignoring**, and until when if it comes back by itself. When the check is
off or Spook skips the item, the hover leads to where the panel sets that. An
open tab follows the panel without a reload.

The action is there when the panel has the finding: the item is saved and Spook
looked at it. What you only just wrote keeps its line, also when the rest of
the item is ignored. Disabled targets are no finding in the panel, so their
warning stays. In a linked file, Spook has to know for sure which automation,
script or dashboard of the home a line belongs to. An item without an ID, an ID
that is there twice or a dashboard in several files keeps its lines. It takes
an administrator, a trusted workspace and a Spook that can tell what is
ignored. An AI cannot do it from here.

**Find Missing Entities, Devices and Areas** does not count what is ignored.
The last row says how many there are and lists them.

Checks cover literal entity, device, area, floor and label IDs in supported
fields. They skip templates, blueprints and custom card configuration.
A missing ID means it was absent from the registry and live states when
checked. The home check requires `editor.audit` and reads up to 500 managed
items or 4 MiB. It shows up to 1,000 findings, says when there are more,
and flags partial results.

### Replace a target across files

Place the cursor on a literal entity, area, device, floor or label ID and run
**Spook: Replace an Entity, Device or Area Across Files…**. Choose a replacement from the connected
home. With no files checked, highlight a file and press Enter to preview its
changes. Choose **Back to Review** to return to the same file and filter.
You can also use a file’s diff button at any time. Check the files you want
to edit, press Enter and confirm to apply one workspace edit.

Starting in a managed draft searches the home's managed items and open
drafts. Reopen any closed local draft first to include its unpublished edits.
Save each changed draft to publish it. Starting in a linked configuration
searches the linked folders for that home. **Auto Save can write linked files
immediately.** Spook does not reload the home or rename registry entries.

The review covers supported target fields in automations, scripts and
dashboards. It skips templates, comments, ambiguous YAML and replacements
that would duplicate a target in a list. A limited search is marked partial.
If a selected file changes before applying, start a new review.

## Reconnection and recovery

You can restart Home Assistant while you work. When the connection drops,
the sidebar, your open tabs and what you selected stay where they are.
Spook says once, above the first view on screen, that it is reconnecting and
from what time the information is. States in the lists read **Was On**
instead of **On**. When the home is back, everything refreshes in place.

Spook keeps trying, with pauses that grow to a minute, and tries at once
when you return to the window. After a minute without an answer, the status
bar says so. Select it, or run **Spook: Try Again**, to try right away.
A home that keeps dropping the connection gets the longer pauses too.

An unsaved remote file cannot be saved while its home is away. The save
fails, and your changes stay in the editor. Save again when the home is
back. Spook never does that for you.

On desktop, Spook reuses your saved OAuth session to reconnect. In a trusted
workspace with a folder, it also remembers the last home you connected to
when the window reloads. Automatic connections require HTTPS, loopback, or a
home on plain HTTP that you let Spook remember. For another home on plain
HTTP, or with a pasted access token, choose
**Spook: Try Again** yourself. Disconnect to stop automatic reconnection.
A home with [several addresses](#one-home-with-several-addresses) comes back
through the first one that answers.
Disconnecting, signing out or switching homes clears what the sidebar showed
and closes the remote files without unsaved changes.

If Home Assistant rejects a saved session during automatic reconnection,
Spook stops retrying and disconnects. Choose **Sign In** in the notification to sign in
again to the same home. If you see “Home Assistant rejected the app session”
in Studio Code Server, back up any unpublished drafts, then restart Studio
Code Server from **Settings → Apps** in Home Assistant.

Restored tabs use the original home and document identity. Clean tabs read
the current version from that home. Staged local drafts can reopen offline
and retain the original revision for conflict checks. Reconnecting never
replays an interrupted write.

Recovery copies belong to the VS Code workspace in which you edited them.
Open the same folder or saved workspace to recover your changes. Opening
the same automation from a different workspace starts from Home Assistant’s
saved version. Older copies can still be recovered in workspaces that
already tracked the document. Signing out leaves drafts available locally.
Spook checks the signed-in Home Assistant account before connecting a
workspace to that home. It stores a fingerprint of the account ID and the
home in workspace storage. Older drafts without an account prompt you
to confirm their owner before live checks resume. Cancel to stay offline.

To use another account, open a separate workspace. To switch in the same
workspace, finish or discard local edits, close managed files and sign out
first. Spook asks before changing accounts. In Studio Code Server, this
check identifies the app’s Home Assistant account. Anyone with access to
the same editor profile and workspace can still open local drafts offline.
Use separate operating system accounts on shared computers.

The number on the house in the Activity Bar is how many drafts are not in
Home Assistant yet. It counts them for every home in this workspace.

Run **Spook: Show Local Drafts** to see unpublished work in the sidebar.
Expand a home and select a draft to reopen it. **Unsaved changes** means
the latest edit is in the editor buffer. **Kept as a draft** means VS Code
keeps a recovery copy. Neither one is in Home Assistant yet.
Use the diff icon to compare with the saved version, or right-click to discard
changes after confirmation. A draft marked **Creation unconfirmed** may
already exist on the home. Check there before creating another copy.

Each draft says when you last edited it, like **3 weeks ago**, with the newest
first. Hover over it for the date and time. Opening or comparing a draft does
not count as an edit. A draft from before Spook kept the time says nothing
about its age. Spook never removes a draft because it is old.

While you are connected, Spook compares the drafts you can see with your home
once, by itself. The hover says when it last asked. Choose **Check Local Drafts
Against Home Assistant** in the view header to ask again, including for closed
drafts. The check reads stored versions without sending draft text. **Original unchanged** means your
starting version is still current. **Changed in Home Assistant** lets you
compare or resolve changes. **Replaced in Home Assistant** means another
document has taken the same ID. **No longer editable** means Home Assistant
cannot open the original for editing. In either case, select the warning in
the status bar or choose **Duplicate as New Draft** in Local Drafts. The
copy belongs to the original home and stays local until you explicitly save
it there. You can make the copy while offline.

You can save without a connection. The status bar then says
**Kept as a draft**, with the name of the home that is not connected. The
**Save to Home Assistant** button also offers **Connect**. Nothing is sent
when the home is back. Save again when you are ready.

When you reopen a draft that is more than a week old, the status bar says so
once, and whether the item changed in your home since. Select it to compare the
draft with the saved version.

If the connection drops during a save, Home Assistant may already have
stored your changes. The status bar says **Save unconfirmed**. Spook keeps
your draft, and reads the item once when the same home is back:

- Your changes are there: the draft counts as saved, and Spook says how it
  knows. That does not tell whether Home Assistant loaded them. Edits you made
  since stay a draft.
- The version from before is still there: Spook says that it was not saved.
  Select **Save to**, with the name of your home, to save it. Spook never does
  that by itself.
- Something else is there: choose **Resolve Changes…** or
  **Compare with Saved**.
- Spook could not read it: choose **Compare with Saved** before you save again.

This also works when you closed the tab. After reloading the window, Spook
only knows the draft. If the home has the same content, it is no longer a
draft. Otherwise it stays one.

A new dashboard is looked up at the address you gave it. A new automation,
script or scene gets its ID from Home Assistant, and a lost answer takes that
with it. It stays **Creation unconfirmed**. Check Home Assistant before you
create another copy.

Use **Spook: Open Local Draft…** or **Local Drafts** in the
Home Assistant sidebar to find unpublished work in this workspace, even after
closing a tab. Search by document ID or home. The list includes unsaved
editors and locally saved drafts. A deleted file can still have a recovery
copy. Opening it does not recreate the item in Home Assistant.
If homes share a hostname and port, the list numbers them to match the
Local Drafts view. These numbers reflect the current list and can change
when you remove drafts.

In Studio Code Server, these drafts are kept in this browser. Save them before
you reinstall or update the app. **Local Drafts** says the same while there are
drafts. To find them again, reopen the same app, VS Code profile and folder.
[Supervisor stores the app’s Ingress path](https://github.com/home-assistant/supervisor/blob/main/supervisor/apps/app.py)
separately from [browser sessions](https://github.com/home-assistant/supervisor/blob/main/supervisor/ingress.py).
After signing in again, open Studio through the same Home Assistant
sidebar entry. A different app path can open a separate workspace on the
same server. If Local Drafts is empty, check the original app, folder and
profile before creating a replacement. Keep Ingress links private.

Before replacing or reinstalling Studio, use **Spook: Open Local Draft…**
to open each unpublished draft. Copy its YAML into a local text editor
outside Studio and save it somewhere private. Drafts can contain sensitive
data. Duplicating a draft inside Studio still uses the app’s storage.

If VS Code can no longer find a draft in secure storage, **Open Local Draft…**
lists the missing copy. On desktop, check your keychain. Choose **Retry**. Choose
**Forget Recovery Entry** only if you no longer need the draft. This removes
the local recovery link and leaves Home Assistant unchanged. For a new draft,
check whether it already exists in Home Assistant before creating it again.

Run **Spook: Compare with Saved** or use **Compare** on the editor toolbar
to review your changes. Offline, Spook compares with the exact text you
started with. If Home Assistant changed since then, choose between what it
has now and what you started with.

Above the difference is a short **Summary by Spook**. It works the same for
your own change, one of somebody else or one of an AI.
[A suggested change](#review-a-yaml-proposal) has it too, and so has
[a change from Home Assistant](#changes-from-home-assistant):

- **What changed**, counted: "Changed: 1 action · Added: 3 actions".
- **What is new**, by name. Locks, doors, garage doors, gates, valves and
  alarms come first and are always all there, also when an area, label, group
  or device brings them in. A renamed entity is not new.
- **What was not checked**, like a template that can reach anything, or what a
  script that it starts does. Without a connection it says so.

A line with nothing to say is not there. The summary follows your edits. While
the YAML has a mistake it stays as it was, and says that it is from before the
mistake. For a saved automation or script it has
**What Changes Compared to Saved?**, which goes through both versions with the
values of now. Press **Shift+Alt+F9** to go to the summary, and **Shift+Tab**
for that button.

The difference opens at the top, so the summary is the first thing you see.
Use the arrows on the toolbar to go to the first change.

**Spook: Revert Local Changes…** asks before restoring that text in the
editor. It never writes to Home Assistant. Older recovery copies without
an original still support **Compare with Saved** and **Reload from Home Assistant**
when connected.

You can undo a successful save. Run **Spook: Undo Last Save…**, or select
the message about your save in the status bar, to compare the saved
configuration with its predecessor. Choose **Put It Back** to bring it
back as a draft. Spook rechecks the saved revision first. Review the
result, then save separately to publish it. On the desktop this also works
after you closed the tab and opened it again.

**Spook: Earlier Versions…** goes further back. It is in the menu of an item in
the sidebar, in the menu of the editor and in the Command Palette. The list
starts with the newest version. It says when it was saved, and what changed
when Spook knows that. Select a version to compare it with what Home Assistant
has now, and choose **Put It Back** to continue with it as a draft. Nothing changes in
your home until you save. Spook asks before it replaces edits in your draft.

- **What is kept:** what you save, what was there before, and both sides of a
  change made elsewhere to an item this window had read. Spook does not read
  items just to keep them, so a change to an item that was not open can be
  missing. This is for automations, scripts, scenes and dashboards that
  Home Assistant stores, not for files. It can include sensitive data.
- **Who changed it:** a change made elsewhere says **Changed outside VS Code**,
  or **Changed by an AI agent** when it came through Spook’s own AI tools.
  Spook in Home Assistant remembers that for exactly that version, until
  Home Assistant restarts. An agent that uses other tools is not recognized,
  and an older Spook in Home Assistant does not tell. **Found at this time**
  means that the change can be older than the time in the list.
- **Where:** on the desktop in encrypted files on this computer only. They are
  not in Settings Sync. In a browser, in Studio Code Server and in a remote
  window, versions are only in memory.
- **How long:** the last 100 versions of each item, up to 64 MB in total and
  16 MB for one item. The oldest go first. In memory, versions go when you
  close the last tab of the item or disconnect.
- **How to get rid of it:** sign out of the home, forget it, or turn off
  `spook.drafts.undoSave`. A sign-in that Home Assistant ended, or another
  account at the same address, deletes them as well. Disconnecting keeps the
  versions on the desktop.

Without a connection the list still works. Spook then compares with your draft,
or only shows the version when no draft is open. Run the command without
an open item to choose from everything that has versions, deleted items
included. A version of a deleted item opens as a new draft.
Close any open comparison tabs separately.

If Home Assistant stores a change but reloading fails, the same command
works independently of this setting. Spook keeps the previous revision in
local recovery when the draft still matches what you submitted. Reopen
the item if you closed it while saving.

Spook marks comments, anchors and directives in managed drafts as you type.
Home Assistant saves the parsed values and can change the formatting. A
hash inside quoted text or a block of template text stays part of the value.
These warnings do not apply to ordinary YAML files.

Home Assistant does keep a `note` with each trigger, condition, action and
option of a choose. A comment that clearly belongs to one of those gets a quiet
**Home Assistant won’t keep this** instead of a warning, once your cursor leaves
it. Use the lightbulb or the hover and choose **Keep as Note** to move the text
into the note. A note that is there already gets another line. A comment at the
top of the file can become the description, when there is none yet. Undo once to
get the comment back, and Spook leaves that spot alone. YAML that was switched
off with a `#` stays a comment.

Paste YAML with anchors in a managed draft, and the **Quick Fix** on an anchor or
alias writes all of them out. The result means the same, and survives the save.

Before saving to a managed object, Spook warns about new comments, anchors
and YAML directives Home Assistant will discard. It says which comments can stay
as a note or description, and **Keep as Notes and Save** moves those first. You
can acknowledge the specific changes for this object instead. Auto Save keeps
the draft locally without asking.

## Inline diagnostics

A problem you are just making waits. Spook says nothing about the line you are
typing on until you leave it, or stop typing for two seconds. A problem that was
there already stays where it is. Saving, or running a check yourself, shows
everything at once. What is said about a comment you are writing waits until
you leave it, also when you pause or save.

Spook shows one message beside each affected line. Errors take priority over
warnings. Open **Problems** for the full list. Spook leaves inline messages
to Error Lens when installed.
If you disable Error Lens or turn off its inline messages, Spook resumes
showing its own diagnostics.
Set `spook.checks.besideLine` to `errors` to keep warnings out of the line,
or to `off` to hide Spook’s inline messages. Squiggles and quick fixes remain
available.

There is one thing at the end of a line. A problem goes first, then the live
answer, then the name behind an ID. The hover has the rest.

## Editing a linked file and a managed draft

Home Assistant rewrites the whole of `automations.yaml` or `scripts.yaml`
when it saves a managed item. If the matching root file has unsaved edits
in a folder linked to this home, Spook pauses creation, saving, renaming
and deletion. Choose **Review File**, save or revert your file edits,
then retry the original action. Your managed draft stays local.

Spook checks every linked folder in this window, including separate
checkouts. It cannot tell which one is mounted on the server. In the file
editor, a status bar warning takes you to local drafts when you have
unpublished changes in another open managed editor. Ordinary file saves
still use VS Code’s normal behavior.

## Changes from Home Assistant

When you edit a managed item elsewhere, Spook checks visible tabs
on Home Assistant reload and update events. It also checks when a tab
becomes visible, VS Code regains focus or the home reconnects.

The status bar then says **Changed in Home Assistant · See What**, with
**just now** when Spook heard about it right away. It says **Changed by an AI
agent** when Spook’s own AI tools made the change. Select it to compare the new
version with what the tab had before. Your own saves never show up there.

Do not like the change? Choose **Put It Back** in the message next to the
comparison. The version from before becomes your draft, and Home Assistant only
gets it when you save. Spook asks first when you have edits of your own. If
the item changed again in the meantime, Spook says so and you compare again.
If Spook did not see the version from before, it says that. Both versions are in
**Spook: Earlier Versions…** too, unless you turned that off.

Clean tabs reload automatically. If you have local edits, including a draft
kept by Auto Save, your text stays as it is. Once you have seen what changed,
select **Changed in Home Assistant** in the status bar to review a merge, or
run **Spook: Resolve Changes…**. Use **Spook: Compare with Saved** to see the
full differences.

Spook combines edits to different things, like a new name on one side and a
changed action on the other. If you save such a draft, Spook does not save it
yet. It opens **Saved ↔ Proposed draft**: what the home has now, next to the
two together.

Select **Save Both Changes** in the title of that tab, or run it from the
Command Palette. Spook reads the home once more, puts the result in your draft
and saves it. If the home changed again, nothing is saved and you see the new
combination. **Apply to Draft**, in the menu of the same title, only updates
your draft. Closing the tab changes nothing.

If both sides changed the same thing, choose which value to keep. You then get
the same tab with the same button. A list is one thing: triggers, conditions,
actions and the views of a dashboard are never mixed. Spook also asks when two
edits could affect each other, like a changed trigger and an action that uses
it. Older drafts without an original version require choosing a whole document.

## Create and duplicate

Use **New** in **Home** or the Open list, or run **Spook: New Automation**,
**Spook: New Script** or **Spook: New Dashboard**. Spook opens a local YAML
draft. Type over the selected name or view title. **Duplicate as New Draft**
starts a separate local copy, including unsaved edits.

Auto Save keeps the draft local. **Save to Home Assistant** (⌘S or Ctrl+S)
creates it on the connected home. New automations can respond to triggers as
soon as you save them. Set `initial_state: false` to start one turned off.
Duplicates include that setting to avoid running two copies.
Dashboard titles and URL paths live outside the YAML, so Spook asks for both
on first save. It suggests a free path from the title. Your home writes a title
in other letters, like リビング, in a to z: `dashboard-ribingu`. New dashboards
are admin-only and hidden from the sidebar. After that first save, select the
message in the status bar to open the dashboard in Home Assistant.

Use **Local Drafts** to resume an unfinished document or **Revert Local
Changes** to discard it. If creation could not be confirmed, check Home
Assistant first. Spook won't retry a request that could create a second copy.

## Rename and delete

In the Home Assistant sidebar, focus an item and press **F2** or right-click
and choose **Rename…**. The input opens with the current name selected.
Press **Enter** to submit or **Escape** to cancel. From an open editor, use
**Spook: Rename in Home Assistant**. You can rename a managed automation,
script, scene or dashboard. Entity IDs and dashboard paths stay the same.

In **Devices and Entities**, use **F2** to rename a floor, area, label,
registered device or registered entity. Confirm the new display name and
check the ID before applying it. In **Watch**, renaming a pinned entity
changes its display name in Home Assistant. Renaming a template
changes only its local watch name.

**Spook: Delete from Home Assistant** permanently removes the item after
confirmation. Spook checks saved YAML for possible references before
asking. **Review References** cancels deletion and opens the matches.
Dynamic references and unmanaged files can be missed. Save or reload pending
edits before either operation. A newer revision in Home Assistant blocks
the operation.

After deleting, choose **Keep as Draft** in the message to open the deleted YAML as
a new draft. VS Code moves the message to the bell in the status bar after a
few seconds, where it stays until you answer or close it. A new item can get
another ID, and what used the old one does not find it by itself. On the
desktop, **Spook: Earlier Versions…** has the deleted version too. It also has
the last version Spook read of an item that was deleted elsewhere while its tab
was open.

## Editing

When Home Assistant supplies a compatible example for an action field,
Spook labels it **Example** in suggestions and on hover. You choose whether
to insert it. Script fields and their settings also appear in the outline.

Spook checks trigger and condition options and action fields under `data`
and `data_template` as you type. It marks unknown keys as errors only when
the connected home supplies a complete list of accepted fields.
For example, `zaphot: true` under `light.turn_on` gets an error on
`zaphot`. For a close typo, use **Quick Fix** to replace just the key.
Actions that accept arbitrary data keep accepting custom fields.
If a single action sets both `brightness` and `brightness_pct`, Spook
marks the second key and explains why you need to choose one. Completions
omit options that conflict with fields you have already entered.

With an explicit `entity_id`, Spook checks whether the selected entities
match the action. Use **Quick Fix → Choose a compatible entity…** to
replace just that target. For a typo in a device option, such as a fan
preset, Quick Fix suggests values shared by all selected entities.
For a state condition with one entity, Spook can also suggest a correction
such as `"on"` for `onn`. It checks binary states and complete option lists
for selects and climate modes. Choose **Review** to see the edit first.
Device capabilities can change, so these warnings never block a save.
Spook watches up to 100 known targets across visible editors and skips
these checks for templates, indirect targets and incomplete evidence.
Turn off `spook.checks.namesAndFields` to disable these checks.

A missing required input is marked on `data` or `options`, or on the action,
trigger or condition key when there is no such mapping. Use **Quick Fix**
to insert the missing inputs in block YAML. If a key looks misspelled,
Spook suggests correcting it first so you can keep its value. It also checks
fixed list sizes such as the three channels in `rgb_color` without guessing
which channel to add or remove.

Dashboard taps, holds and double taps get the same checks, including
legacy `call-service` gestures with `service_data`. Custom card settings
are left alone. An action missing from the current catalog is a warning
because an integration may still be loading.

Before publishing a managed automation, script or dashboard with unsupported fields,
choose **Review** to jump to the first field or **Save Anyway** to continue.
The local draft is preserved in either case. An older integration may not
provide enough schema information for this check.

- The status bar of an edited draft says **Save to**, with the name of the home
  that will receive the change. It keeps saying so until the home has it, also
  after Auto Save. Hover over it for the address.
- After a save, the status bar says so for ten seconds, like “Saved Hallway
  lighting to My Home. It is on.” Spook reads whether an automation is on after
  the save. If Home Assistant did not confirm that it loaded your change, the
  message says that instead.
- Press **⌘S** or **Ctrl+S** with the Spook YAML editor focused to validate,
  save and reload in Home Assistant. The toolbar and **Spook: Save to Home Assistant**
  do the same. A concurrent change blocks the save.
- Auto Save, Save All and the standard File menu save keep a local draft
  in VS Code SecretStorage. Reopen through Spook to recover it.
- **Spook: Compare with Saved** shows the current Home Assistant version beside your draft.
  Offline, it shows the version your draft started from.
- **Spook: Reload from Home Assistant** asks before discarding your edits.
  Without edits, it reloads right away.

The editor shows a YAML representation of the stored object. Comments and layout
may change after reopening. Automations in hand-written packages are read-only.

## Validate before saving

Run **Spook: Validate in Home Assistant**, or choose it in the right-click menu of the editor.
Spook sends the parsed configuration, including unsaved values, to its own Home Assistant instance
without saving, reloading or running it. Automations and scripts go through
Home Assistant’s editor validators. Dashboard validation checks the
structure accepted by Spook’s storage editor. Custom card settings may
still fail in the browser.

To check a trigger, condition or action of a device, Home Assistant can have to
install something for its integration first. Spook names the integration and
asks before that happens. The automatic check never does it.

For a linked local file or a remote file, place the cursor inside an
automation or script and run the same command. Spook checks that item only.
By default, an edit in the active file checks the edited item after a
one-second pause. A new check replaces the previous
validation findings for that file. Sections with tags such as `!secret`,
anchors, aliases, merges, blueprint instances or apparent credentials are
skipped. Validate the full configuration in Home Assistant before reloading.

Findings appear in **Problems**. Spook selects the first issue and
highlights the nearest parent when a required field is missing. A save
rejected for invalid configuration also requests this explanation.
Validation does not check for a concurrent edit. The save still does.

### Cleanup and editor preferences

Spook flags legacy keys as you type, even offline. This covers managed
automations and scripts, their YAML files and trigger-based template
blocks in configuration files, includes and packages. Cleanup leaves
template entity attributes alone. **Quick Fix** (⌘. or Ctrl+.) changes
one key or all supported keys in the file. It keeps comments, quotes and
service payloads intact. Choose **Review…** to preview a single
syntax change, state correction, dashboard link, input or entity replacement.
**Update all** opens VS Code’s Refactor Preview.
Select the changes you want and choose **Apply**. Review the result before
saving. Replacing several occurrences of an entity ID in one file also
opens this preview.

- At the automation root, change `trigger`, `condition` and `action` to
  `triggers`, `conditions` and `actions`. Inside a trigger, change `platform`
  to `trigger`.
- In action steps, change `service` or `service_template` to `action`,
  `data_template` to `data` and `event_data_template` to `event_data`.
  Spook skips conflicting keys and ambiguous mappings.
- Device triggers can depend on a particular device ID. If you replace
  the device, check whether a state or event trigger would work instead.
  Spook never converts a device trigger to another trigger type.

Search Settings for `@ext:frenck.spook` to adjust Spook. The settings have the
same order there.

| Setting                                     | Default   | What you can change                                                               |
| ------------------------------------------- | --------- | --------------------------------------------------------------------------------- |
| `spook.sidebar.alwaysShow`                  | On        | Show the house and the ghost before connecting.                                   |
| `spook.sidebar.showWelcome`                 | On        | Show the welcome page in a sidebar without a connection.                          |
| `spook.browser.openOnConnect`               | On        | Open Home Assistant in VS Code when connecting from an empty window.              |
| `spook.documentation.openIn`                | `beside`  | Open documentation beside the editor or in your usual browser.                    |
| `spook.studio.browserUrl`                   | Empty     | The address Studio Code Server uses for links to Home Assistant.                  |
| `spook.live.feedback`                       | `results` | Also show on the line what is listening or waiting, or stop live checks.          |
| `spook.typing.newLines`                     | On        | Keep templates, texts, lists and blocks where you type them.                      |
| `spook.typing.fixValues`                    | On        | Keep states and durations as you type them.                                       |
| `spook.typing.addFloat`                     | Off       | Add `float` to a state that a template compares with a number.                    |
| `spook.typing.fitPastedYaml`                | On        | Paste YAML as you copied it.                                                      |
| `spook.icons.preview`                       | On        | Hide inline icon previews while keeping hover and completion.                     |
| `spook.colors.preview`                      | On        | Hide Spook’s YAML color swatches and color picker.                                |
| `spook.yaml.showNames`                      | On        | Hide the names behind IDs, and how many entities a target reaches.                |
| `spook.templates.semanticHighlighting`      | On        | Toggle semantic highlighting for Jinja and embedded Markdown in YAML.             |
| `spook.checks.askHome`                      | On        | Send drafts and files to your home only when you ask for it.                      |
| `spook.checks.namesAndFields`               | On        | Hide warnings about names, fields, targets and values.                            |
| `spook.checks.oldSyntax`                    | On        | Hide legacy key warnings while keeping quick fixes.                               |
| `spook.checks.deviceTriggers`               | On        | Hide device trigger warnings independently.                                       |
| `spook.checks.spookHelpers`                 | On        | Hide the hint that a helper of Spook does what a template does by hand.           |
| `spook.cleanup.managedComments`             | On        | Hide the messages about comments. **Keep as Note** and the review on saving stay. |
| `spook.checks.besideLine`                   | `all`     | Show only errors beside the line, or nothing.                                     |
| `spook.yaml.autoSelectLanguage`             | On        | Choose Home Assistant YAML when opening recognized local files.                   |
| `spook.yaml.format`                         | `all`     | Format only the YAML, or leave files to another formatter.                        |
| `spook.configurationFolder.hideSystemFiles` | On        | Show `.storage`, the database and other files Home Assistant keeps for itself.    |
| `spook.debug.enabled`                       | On        | Turn off live debugging.                                                          |
| `spook.drafts.undoSave`                     | On        | Do not keep earlier versions, and delete those that are there.                    |
| `spook.ai.editorTools`                      | On        | Keep AI tools away from editor summaries and proposals.                           |
| `spook.mcp.enabled`                         | On        | Do not offer the MCP server of your home.                                         |
| `spook.reviews.enabled`                     | On        | Skip the invitation to write a review.                                            |

Dashboard gesture cleanup is available after validation. The action
name and associated fields change together.

**Spook: Validate Open Drafts in Home Assistant** checks open tabs for the connected home
one at a time. Running the command again during a check leaves the current
batch running. Spook skips busy or changed drafts. Closing a tab, editing it
or switching homes invalidates pending findings. When Home Assistant has to
install something to check some of them, Spook asks once, after it checked the
others. In a trusted workspace, Spook automatically sends unsaved edits to the
connected home for validation after a one-second pause. Turn off
`spook.checks.askHome` to validate manually. Remote checks
require the `editor.validate` capability and show up to 100 findings
per draft.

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
For supported inputs, Quick Fix also suggests numeric limits and likely
corrections to misspelled options from the connected home's schema.

Hover over an entity for its name, current value and last change. Spook
uses the home's icon when available and includes location and numeric
limits when known. Action, trigger and condition hovers use the connected
home's descriptions and required fields. When you are an administrator, notes
somebody kept in Spook about an entity, device, area, floor or label follow
below, with who wrote them and when. The hover shows the newest two and says how
many more there are. Hover over the `alias:` at the top of an automation or
script for the notes about the whole of it. These notes live in Spook. A `note:`
in your YAML is part of the automation or script itself.

## YAML tools

Use **Format Document** to normalize indentation and spacing in a Spook
draft. Spook checks the parsed values and comments again before applying
the edit. Incomplete YAML, aliases and unsafe conversions are left alone.
Comments are local to the draft because Home Assistant stores structured data.

The Problems panel shows local syntax and structure checks as you type, except
for the line you are still writing.

A line with a space too many or too few, a missing dash or a dash without a
space gets a message that says what is wrong, where the line belongs and how
many lines below it have the same problem. The quick fix moves only those
lines. When more than one place makes sense, Spook offers no fix. This works in
drafts and in configuration files, also offline.

In automations, scripts, scenes, dashboards and text or dropdown helpers in
configuration files, Spook also marks a value without quotes that Home Assistant
reads as something else. Without quotes,
`to: on` is the value true, and `at: 17:30` is the number 1050. **Add quotes**
fixes one value. When a list or line has more of them, you can fix them
together. For `state: true`, Spook offers no fix: only you know if you mean
`"on"`. In triggers and conditions with an `attribute`, the state is left alone.

Home Assistant validates the configuration on save. These managed checks apply to Spook drafts. For ordinary files, see
[Navigate configuration files](#navigate-configuration-files).

- Hover over a swatch to edit a quoted hex color or an `rgb_color` list
  with the VS Code color picker. Colors are opaque RGB.
- Type in an `icon`, `state_icon`, `icon_on` or `icon_off` value to search
  by name, set or keyword. Hover over the icon name and click its large
  preview or **Search icons…** to open the visual picker. Click a related
  icon in the hover to use it immediately. You can also use **Quick Fix**
  (⌘. or Ctrl+.) or run **Spook: Pick Icon…**
  with the cursor in the value. The picker preserves quotes and comments.
  Spook draws the literal icon references in view inline, up to 64 at a time.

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

Spook highlights Jinja expressions, blocks and comments inside quoted
and block YAML strings. In ordinary YAML mode this runs locally on managed
documents and recognized Home Assistant configuration files when your
theme enables semantic highlighting. You can also choose **Home Assistant
YAML** for syntax highlighting in a standalone file. Spook leaves
unrelated YAML files alone.

In Markdown cards, Spook highlights headings, bold and italic text, links,
inline code and fenced code in the `content` field. The same highlighting
applies to blueprint, input and section descriptions, script and script field
descriptions, persistent notification messages and to-do item descriptions. Jinja expressions
keep their own colors. This uses your theme’s semantic highlighting.

In a trusted configuration folder, on your computer or on your home, press **F12** on a literal Jinja
import path to open the file under `custom_templates/`. Press **F12** on
an imported macro or its alias to jump to the declaration. This works
from configuration YAML and from other `.jinja` files in that directory.
Dynamic paths are unsupported.

Place the cursor in a template or select a Jinja expression and open
**Refactor…** to see the available commands.

- **Inspect Decoded Template** shows the value YAML passes to Jinja.
  An escaped copy makes newlines and folded spaces easy to check.
- **Render Template** sends the selected Jinja expression or the template
  under the cursor to the connected home in a trusted workspace. A
  read-only editor beside the YAML shows the result or error and any
  dependencies reported for that rendering. Moving the cursor or editing
  the YAML cancels a pending render. Switching homes clears the previews.
  Runtime variables such as `trigger` can be unavailable outside a real run.
  The scratchpad gives them sample values.
- **Try in Scratchpad** takes the whole text around the cursor to the
  [Template Scratchpad](#template-scratchpad), and **Put It Back** writes it
  back.
- **Watch Template** keeps the selected expression or the template under
  the cursor in **Watch** after confirmation. The view pauses updates
  while hidden. Hover over a list or mapping to preview its first five entries.
  Up to ten expressions can be watched per home.
- Template watches stay until you choose **Remove from Watch**. After a
  dropped connection or a restart they go on as soon as the home is
  connected and **Watch** is visible. Choose **Rename Template Watch…** to
  give one a name, or leave the name empty to show the template.
  **Pause Template Watch** stops one until you choose **Resume Template
  Watch**, also after a restart.
- VS Code keeps the expression, its name and whether it is paused in its
  secret storage, for that home, with a fingerprint of the account that added
  it. Results stay in memory. Signing out or forgetting the home deletes its
  template watches. If VS Code has no place
  for secrets, as in a browser, they last until you close the window or tab.
  With another account on the same home, a template stays paused until you
  resume it with that account.
- A template that takes a second or more runs once a minute. One that
  listens to every state runs at most once a minute. The row says so.

Choose **Try This Macro…** above a macro in `custom_templates/`, or run it from
the Command Palette, to see what the macro gives. Spook asks for a value for each
argument and starts with its default. Text goes between quotes. The button in the
box takes a value from an entity instead. The connected home renders the text on
your screen, saved or not, in a trusted workspace. The result opens beside it,
with every space and line break as the macro gives them. Macros in the same file
work. Files it imports count the way Home Assistant loaded them. Home Assistant
does not say on which line a template goes wrong. Spook adds the line when it can
tell, and otherwise says where the macro starts.

Some templates do by hand what a helper of Spook does. A template that works
out how long ago an entity changed is a
[Time in state](https://spook.boo/time-in-state) helper. A template sensor that
only adds to or multiplies a sensor is a
[Calibration](https://spook.boo/calibration) helper. Spook puts a hint under
it, with a link to that helper, and only when it is certain. The hint waits
until you leave the line, and is never on a line with a problem. Your home looks at this, so it needs `spook.checks.askHome`. Turn off
`spook.checks.spookHelpers` to hide it.

In a managed YAML draft, type `{{` for functions, `|` for filters or `is `
for tests. Spook reads the connected Home Assistant template environment,
including helpers registered by integrations. Type `(` to see the active
parameter. Optional parameters have a `?`. Named arguments are suggested
as you type. If a signature is unavailable, only the name is suggested.

Start a value with `{{`, `{%` or `{#` and Spook moves the template to its own
line, below a `>`. It then needs no quotes. Undo once to keep it on the line
of its key, or turn off `spook.typing.newLines`. This also works
without a connection. Quoted text, lists in brackets and existing blocks stay
as you type them.

Lists work the same way. Type `-` behind a key that takes a list, such as
`entity_id:` or `conditions:`, and Spook moves the dash below the key. Behind
any other key it waits for the space after the dash, so `offset: -5` stays a
number.

Type a comma behind a single value, such as `entity_id: light.hall,` or
`to: home,`, and it becomes a list with the cursor at the next item.

Type `|` or `>` as a value, and the cursor goes to the next line, where the text
starts. A `-` or `+` right behind it still becomes `|-` or `|+`, and an Enter
out of habit adds no empty line.

When you press Enter, Spook finishes the line you leave. A state that YAML
would read as something else, such as `on` or `5`, gets quotes. This covers
`to`, `from`, `not_to`, `not_from` and `state` in state triggers and
conditions, dashboard conditions, and scenes. An attribute keeps its own type:
rows with `attribute` are left alone, and quotes Spook added are removed again
when you add `attribute` later. `to: null` stays as it is. A duration such as
`5m`, `1h30m` or `10 minutes` becomes a time behind `for`, `delay` and
`timeout`. Turn off `spook.typing.fixValues` to leave them as typed.

Enter also puts the cursor where the next line goes. Behind
`- action: light.turn_on` that is below `action`, not below the dash. Behind
`|` or `>`, also with a sign like `|-`, it is where the text starts. Type a dash
below a finished step, and it moves back to the list of steps. Set
`editor.autoIndent` to `none` to do the indentation yourself.

Behind an item of a list, such as an entity ID, Enter starts the next item.
Press Enter again on the empty item to end the list. Turning off
`spook.typing.newLines` stops this, and everything else that moves what you
type to a new line.

The first time Spook changes something you typed or pasted, the status bar says
what it did and why, once for each kind of help. Undo once, and you have exactly
what you typed. Spook then leaves that spot alone until you edit it.

Press Ctrl+. (Cmd+. on macOS) on a value to write it in another way:

- A template, a long text or a text with line breaks in it goes to a `|` or `>`
  block, and from a block back to quotes. The text itself stays exactly the
  same, so a block without a line break at the end gets a sign: `>-`.
- `{a: 1, b: 2}` and `[a, b]` become normal lines, with everything inside them.
  Spook leaves brackets with comments, tags or anchors inside alone.

On a line that starts with a tab, the quick fix **Replace tabs with spaces**
repairs the indentation of the whole file. Tabs inside a text stay.

Paste steps, triggers, conditions, cards, sections or views on an empty line,
and Spook gives them the indentation and dashes they need there. Old names such as `service` and
`platform` become `action` and `trigger`. Pasting a whole automation or script
over a draft also removes its `id`. The paste menu of VS Code still has the
plain text. Turn off `spook.typing.fitPastedYaml` to always paste plain text.

In an empty row, type the name of an entity and what you mean by it. The
suggestions insert the whole row. This needs a connected home, except for
times.

- Steps: `- hall off`, `- wait for hall motion on`, `- if hall motion on` or
  `- 5m` for a delay.
- Steps with a value: `- hall 50%`, `- hall red`, `- heater 21`, `- blinds 30%`
  or `- egg timer 6m`. Only values the entity can have are offered.
- Steps for a place: `- living room lights off`, `- downstairs 50%` or
  `- all lights off`.
- `- run movie night` calls the script with its inputs, and `- notify phone`
  sends a message.
- Triggers and conditions: `- hall motion off for 5m` or
  `- temperature above 25`.
- Triggers by time: `- sunset`, `- every 15m` or `- at 7:30`. Conditions by
  time: `- after sunset`, `- between 8:00 and 22:00` or `- weekdays`.
- Dashboards: `- hall` offers cards that suit the entity. The name of an area
  offers a tile for each of its lights, switches and other devices.
- Templates: `{{ hall motion on` offers `is_state(…)`, and
  `{{ temperature above 25` offers a comparison of numbers.
- Templates about more: `{{ hall brightness` reads an attribute, `{{ lights on`
  or `{{ windows open in kitchen` counts or lists them, and
  `{{ minutes since hall motion` says how long ago something changed.

Press Enter after a line with only `{% if … %}`, `{% for … %}` or another
block, and Spook writes the closing tag, unless it is there already. This
belongs to `spook.typing.newLines` too.

Turn on `spook.typing.addFloat` to have Enter add `| float` to a state that a
template compares with a number, such as `states('sensor.hall') > 5`. Spook adds
no default, so an unavailable sensor never counts as zero. A state inside a
larger expression, such as `'1' ~ states('sensor.hall') > 5`, stays as it is.

Press **Ctrl+/** (**Cmd+/** on macOS) in a `|` or `>` template to comment the
selected lines with `{# … #}`, and again to take that away. A `#` would end up
in the result there. A tag over several lines stays whole. Everywhere else, the
key writes the usual YAML comment.

Place the cursor on `{% if`, `{% else` or `{% endif` to see which ones belong
together. **F12** jumps from the start to the end, and from the others back to
the start. Loops, macros and other blocks work the same.

Files with macros, `custom_templates/**/*.jinja`, have all of this too, and a
`macro` snippet. Blocks and long comments fold there. Link the folder for
suggestions from your home.

Behind the ID of a device, entity, area, floor or label, Spook shows its name
when the ID does not say it.

Behind an area, floor, label or device in a target, it also says how many
entities that reaches, like `12 lights`. This works in triggers, conditions and
actions, for each line of a list. The number counts what the step can use:
hidden and disabled entities do not count, nor do settings and diagnostics of a
device, except where Home Assistant includes them. What `exclude` takes away is
not counted either. A group of lights that you made in Home Assistant is one
light. `no lights here` means there are none. `nothing here for this step`
means there are some, but the step cannot use them. When Spook cannot be sure,
for example with a template under `exclude`, there is no number.

Hover over the number for the first ten names, and select **Show which entities
this reaches…** for the full list. When the connection is lost, the last number
stays, and the hover says from what time it is. Turn off `spook.yaml.showNames`
to hide the names and the numbers.

Select steps, or place the cursor in one, and open **Refactor…**. Wrap them in
`if` / `then` or `choose`, run several in parallel, or move them to a new
script. Moving works in drafts of a connected home. Variables the steps use
become inputs of the script. Spook leaves the steps where they are when they
use `trigger`, `this` or `stop`, or when later steps need their result. The new
script is a local draft. Save the draft that calls it, and Spook asks to save
both, the script first. When the script cannot be saved, the other draft is not
saved either. When you gave the script another name before that, and with it
another ID, Spook changes the call to it. When you discarded the script, saving
says that it does not exist.

The same menu has more, depending on where the cursor is:

- On triggers, conditions and steps: move them up or down, duplicate them,
  switch them on or off, or take the steps out of a block. These are commands
  as well, so you can give them a keyboard shortcut.
- On steps next to each other with the same action and data: combine them into
  one. On a step with several entities: split it into one for each.
- On an `if` or a `choose`: convert one into the other, add an option, or add
  what happens otherwise. A comment that would get lost keeps the block as it is.
- On a step that turns on, opens or unlocks something: switch it back after a
  while. When one motion sensor started the automation, Spook waits until that
  sensor is off.
- On a fixed value in a step: make it a script input or a variable. Every step
  with the same value for the same setting uses the new name. A script input
  keeps the old value as its default.
- On the triggers of an automation: give every trigger its own steps. Triggers
  without an ID get one.
- On a template condition that only checks states: use a normal condition.
- On cards: put them in a stack or a grid, take them out again, or show them
  only when a condition is true.

In a script, a Quick Fix adds a name that a template uses, and that nothing
provides, as an input.

Inside a quoted entity ID argument, completion and hover use the connected
home. Try `{{ state_attr('light.kitchen', '') }}` with your own entity.
Between the last two quotes you can pick an attribute. For `is_state`,
suggestions include the current state and available options.

Template checks run automatically in trusted workspaces. Turn off
`spook.checks.askHome` to run them manually with **Spook: Check Templates in Home Assistant**.
Automatic validation and template checks skip managed drafts containing apparent credentials.
Both template check modes send the YAML of the managed
draft or up to 24 eligible automation and script sections containing Jinja
in a linked or remote file. These requests include comments and unsaved
edits in those sections. The same file exclusions apply as for validation.
Results appear in Problems and clear when
you edit or disconnect. When Spook suggests a state for a literal comparison,
**Quick Fix** shows both values, for example **Change “On” to “on”**.
Review the suggestion before applying it. Spook changes only the quoted
state and leaves computed comparisons alone. This check does not publish
or run the draft.

In trusted workspaces **Format Document** and **Format Selection** ask
Spook to format recognized Jinja values in managed drafts, linked local
files and remote files.
For `script.turn_on` inputs and built-in Markdown card content in
dashboards, the whole value must be a single Jinja expression. Only decoded
template values are sent. Partial selections within a value, ambiguous
multiline blocks and custom card settings are left alone.
The local YAML pass still works offline or in Restricted Mode. Set
`spook.yaml.format` to `yaml` to format only the YAML and send no templates.

### Template Scratchpad

Run **Spook: Open Template Scratchpad**, or choose it in the home menu in the
status bar. It opens an editor for a template without YAML around it, with the
suggestions, hovers, checks and formatting that templates have elsewhere. The
**Template Result** tab beside it shows the result, its type and what it
listens to. The first time there is an example that works in every home.

- **The result** follows your typing after a short pause, and follows your home
  after that. A result from before a mistake or a lost connection stays, and
  says from what time it is. A long result is cut with a count, and
  **Copy Whole Result** copies all of it. Hiding or closing the tab stops the
  subscription. Expect a template that reads everything, or takes longer than a
  second, to run once a minute. **Run Now** runs it at once. Home Assistant
  stops a template after two seconds.
- **Live feedback off:** with `spook.live.feedback` set to `off`, opening the
  scratchpad renders once. After that it only runs when you select **Run Now**.
- **Nothing to save:** a scratch saves itself, and the last one opens again next
  time. **Keep with a Name…** above the text gives it a name. **Spook: Template
  Scratches…** opens, renames and deletes them, or starts a new one. A deleted
  scratch comes back with **Undo**. Every scratch you wrote something in stays,
  with or without a name. Two scratches cannot have the same name.
- **Where:** in VS Code secret storage on this device, which is this browser when
  VS Code runs in one. Only the text and the name are kept. They never go to your home or to Settings Sync, and signing out
  leaves them. When two windows change the same scratch, the other text becomes a
  scratch of its own. If VS Code cannot keep its secrets, like on Linux without
  a keyring, scratches last until you close it. Spook tells you when that
  happened.
- **Put It Back in …** writes the template where it came from: with the same
  quotes, or as a `|` block when it has several lines. It is one undo step and it
  does not save. Is the template in the YAML different now? Then the two open side
  by side first. Is its place gone? Then you can copy yours. Spook remembers
  where a scratch came from until you close its tab.
- **Sample values** give `trigger`, `this`, `repeat` or a variable a value, as
  YAML or JSON. When a name has no value, **Fill In …** takes you there. For a
  template from an automation or script, **Take from a Recorded Run…** fills in
  the trigger index, platform and entity ID, or the declared numeric and boolean
  script inputs. Sample values stay in memory and go when the tab closes. States
  and the time are always those of now.

Select a part of the template and run **Render Template** for its value alone.
Keep passwords and tokens out of a scratch: Spook sends it to your home as you
wrote it.

## Recorded runs

On VS Code 1.145 or newer, open a saved Home Assistant automation or
script and expand **Timeline** in Explorer. **Home Assistant Runs** lists
recorded outcomes. Select one to inspect that run. Refresh Timeline to
check for new runs. **Spook: Show Recorded Runs (Traces)…** works on older editors too.
**Show Runs…** in the right-click menu of an automation or script in the Home
view opens the same list, without opening the item first.

A failed run opens on the first failed step. The line itself shows
**Failed here:** with the first part of the error. Select **Failed here**
above it to locate the step in the draft or compare changed YAML. **Show Full
Error**, above the line, in the hover and in the editor menu, reads the whole
error from Home Assistant again and shows it. It can hold a code or a token, so
read it before you share it. Spook does not keep, log or copy it by itself, and
never gives it to Copilot. Only the **Copy** button copies it. On a step that called a
script or automation, **Follow called run** opens the linked recording
when Home Assistant still has it.

Use **Spook: Find Runs That Used This Entity (Traces)…** on an entity ID in a draft,
hover over the ID and select **Runs**, or right-click a row in **Entities** or
**Watch** and choose **Show Runs…**. An automation or a script in those views
has the long name, because these are the runs that used it, not its own. Run
the command elsewhere to pick an entity from the connected home.
Spook searches up to 250 recent automation and script traces on that home.
Select a match to open its recorded YAML.

- **Action targeted entity** jumps to a recorded action that named the entity.
  When several actions or loop iterations targeted the same entity, choose
  a visit by time and step path. Spook lists the first 25 recorded visits
  per run and flags incomplete lists. Older integrations can return a single
  visit. A target match does not confirm that the device responded.
- **Shares current state context** means the run and the latest state update
  share a Home Assistant context. Multiple runs can share one context.
- **Target in YAML only** means the configuration names the entity without
  a recorded action targeting it. Check the last step for a failed condition.

Indirect targets and expired traces may be missing. Spook flags partial
results when it cannot check every retained run.

Open an automation or script and choose **Spook: Show Recorded Runs (Traces)…**.
Select a run by time, trigger or outcome. Spook opens a read-only YAML
snapshot of the configuration Home Assistant recorded for that run.
The first failed step is selected when available. Otherwise the editor
opens at the last recorded step. Runs are grouped by day.

One sentence above the first line says what started the run, when, and how it
ended. **This run is from before your last save.** means the YAML that ran
is not the YAML that is saved now. **Compare with Draft** shows the difference.

Runs, their steps and Timeline use the time zone of your home. Spook says
so when your computer is in another one.

An action shows what was asked, such as **Asked to turn on**. The recording
does not know whether the device did it.

Without runs, Spook says why when Home Assistant knows: the automation is off,
the item could not be loaded, it has no `id:`, it keeps no runs, or it has not
run since Home Assistant started. Otherwise Spook says it cannot tell.

Home Assistant keeps the last 5 runs unless the YAML says otherwise. Choose
**Keep More Runs…** below the oldest run to keep 20, 50 or 100. Spook writes
`stored_traces` under `trace:` in the draft, shows the change and leaves saving
to you. Runs that are gone do not come back. For an item from a YAML file,
**Open YAML File** opens the file it comes from.

**Recent Runs** in the Spook sidebar has the runs of all automations and
scripts, newest first, up to 250. The list says so when it stops there. Several
runs of one item fold into one line. Runs that failed or are still going keep a
line of their own. The filter shows everything, only errors, or only runs a
condition stopped.

The list does not move while you look at it. **Refresh for newer runs** next to its title
says there is more, and **Refresh Recent Runs** gets it. While the view is visible,
Spook looks at up to five unfinished runs every 30 seconds, to say on their own
line how they ended.

In a recorded run,
choose **Next Failed Step or Unmet Condition** or **Previous Failed Step
or Unmet Condition** to move between individual visits. An unmet
condition can be an ordinary branch in a successful run.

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

Choose **Spook: Inspect Recorded Variables** to see changes Home Assistant
recorded at the selected visit. Spook reads that trace again from the
original home. It shows numbers for common controls and counters such as `brightness_pct`
and `count`, booleans, trigger source details and
the size of lists and action responses. Text values, sensitive-looking
names and payload contents stay hidden. A missing change does not tell
you whether a variable existed earlier in the run.

Choose **Spook: Open Recorded Step in Draft** to jump from the selected
step to the editable YAML, even if you closed the draft. If the step no
longer matches, Spook opens a comparison so you can review the changes.
With the draft open, use **Go to Definition** (F12) on a recorded step to
jump straight to its matching source. Failed steps and unmet conditions
also have an **Open in draft** link above the YAML. Spook checks the home
and the saved item before jumping or comparing. A matching filename alone
is insufficient.

Choose **Spook: Compare Recorded Runs** from a recorded run and pick a
second run of the same automation or script. The older run appears on the
left. Comments show recorded results beside the YAML that ran, including
repeated steps. The comparison identifies the first differing decision and the first
change in measured inputs without copying raw readings into the diff. It also shows up to ten changes in the trigger index,
platform and entity ID or in boolean script fields and recognized numeric controls
with matching selectors. **Recorded field** means the value seen at the first script step.
The script may already have changed it. Spook omits text, payloads and
sensitive-looking field names. Check the recorded YAML before sharing it.

The comparison distinguishes waits that finished, timed out or were
still pending. It omits timing differences. Both sides are
read-only and independent of your draft.

This reads Home Assistant's retained traces. It never runs actions, attaches
a debugger or changes the draft. A running trace is a snapshot at the time
you open it. Missing source locations stay visible in the step list. Raw
runtime variables and action payloads are omitted from the annotations.
The recorded configuration can still contain sensitive YAML.

### Ask why something is the way it is

Right-click an entity in **Devices and Entities** or **Watch** and choose
**Why Is It Like This?**, or select the question in the hover of an entity
ID. There it follows the state: **Why Is This On?**, **Why Is This Open?**
or, for a measured value, **Why Did This Change?**. The answer is a short
chain, newest first: the action or person that changed it, the automation
behind that, and what started the automation. Where the records stop, the
answer says so and stops.

Right-click an automation in the **Home** view and choose **Why Did This Not
Run?**, or select it in the hover of the `alias:` at the top. Spook looks at
the last 24 hours and names what stopped it: turned off or not loaded, no
trigger, a condition with the value it saw, or a run that was still going.
Did it run after all, then **Open Run** opens that run. The same reason is
one line with a count. Each reason says whether it comes from a kept run,
from the history, or from how it is now. Choose another period or a moment
with the button that names the period. An automation that is not loaded has
no such entry in the **Home** view: use the Command Palette or its `alias:`.

Both answers open in one tab beside your editor. **Show Line** opens the
automation or script with the cursor on the step, and says so when it was
saved after that run. Select a name to ask about that entity. **Back** returns
to that name, as far down the answer as you were. **Ask Again** asks your home
once more. After a lost connection the last answer stays, with the time it was
asked. Connecting to another home or signing out closes the tab.

The questions only read. Spook uses the recorder and the kept runs of your
home, and says what is missing when the recorder is off or leaves an entity
out. Times are those of the home. The answer stays in memory. A Spook in
Home Assistant that cannot answer yet does not show the questions.

### Ask what it would do now

Right-click in an automation or script and choose **What Would This Do Now?**,
or select it in the hover of the `alias:` at the top. It works on the text you
have now: a draft, also a new one, or the automation or script the cursor is in
in a linked YAML file. A tab beside your editor says step by step what would
happen with your home as it is. Nothing is switched for it.

A condition says the value it saw, and an action what it would change. What is
not known says so, and where Spook cannot follow the run, the answer stops.
**Show Line** goes to the step. When you change the text the answer stays, and
says that the text changed. **Ask Again** uses the text and the home of that
moment. A mistake in the YAML is all the answer there is, with its line.

A loop says how often it goes round, with its steps below it. Rounds that do the
same are told once, and a round that does something else, or that the run ends
in, is told with its number. Of many rounds that do the same kind of thing, the
answer says that they are not shown one by one. A script that is called has its
steps below its name, and says when nobody waits for it. **Show Line** on one of
those goes to the step that calls the script. A script written by hand in a YAML
file is not followed, and the answer says why.

Below the answer are the values it looked at. Change one, or the time, and ask
again. Choose the trigger when the answer depends on it, and fill in the fields
of a script. A changed value says **Pretended** until you put it back, one by
one or with **Back to How It Is Now**. Your home does not change.

**What Changes Compared to Saved?** is there when the text differs from what is
saved. It goes through both with the same values and shows only where they do
something else.

Home Assistant can set something up when it checks a device trigger of an
integration that has not loaded. Spook asks first, every time. In a linked file
the automation or script cannot have tags, anchors, aliases, a blueprint or
apparent credentials. The answer stays in memory. For what a restart does
halfway through a delay, use [the simulation](#simulate-an-automation).

<a id="live-debugger-experimental"></a>

## Live debugger

**Choose a run you can safely pause.** Breakpoints are shared across
clients and can pause real actions. Other clients can control the same runs. Home
Assistant can clear all breakpoints and resume paused actions when the
last debugger disconnects. With another debugger connected, a broken
connection can leave a run paused.

Live debugging is available by default. To disable it, turn off
`spook.debug.enabled` in user settings. Open a saved, unchanged
managed automation or script. With no launch configuration selected, press
**F5** or choose **Run and Debug**. You can also use **Spook: Attach Debugger
to Saved Document**. Check the home and choose **Attach Debugger**.
Attaching starts no run.

In a linked file or a file on your home, put the cursor inside an automation
or script and press **F5**. When its ID or script key identifies one managed
item, Spook offers to open that item. Edits in the original file stay separate.
Press **F5** in the managed tab to attach. If the draft has changed, review
the suggested save, comparison or conflict resolution first.

Set a breakpoint on the first line of an action and trigger a test run
separately. Blueprint instances and disabled trace storage are unsupported.

Each paused run appears as a thread. Parallel branches show their own
locations under the same run number. **Continue**, **Step Into** and
**Stop a Paused Home Assistant Run** affect all paused branches of that
run together. Other runs remain paused. A branch can advance while a
sibling is paused. Select a paused branch to see its inherited variables
and local bindings at the instant it stopped. A branch snapshot stays
inside that branch in the call stack. If Spook cannot verify the running
action, only recorded changes appear.

**Call Stack** shows the paused action and its enclosing actions in the
same YAML document. Select a frame to jump to its line.

In **Variables**, expand **Current variables** on the paused frame to see
the values available **before** the highlighted action executes. Step over a
variable assignment to see its result at the next pause. Earlier assignments
remain visible while in scope. Inside a repeat, expand `repeat` for the
iteration index. The binding disappears after the loop. When available,
`trigger` shows the platform, entity ID and trigger index, and `this` shows
the automation or script's entity ID and state.

**Recorded variable changes** shows the trace changes for the paused action.
Expand **Earlier change** for up to 20 earlier visits, newest first. Each
visit to a loop stays separate.

Select an enclosing action in **Call Stack** and expand **Shared variables
at pause** to see values shared with that action at the current stop.
Earlier changes in that frame belong to the selected action. In nested
loops, the inner `repeat` appears only on its own loop action and inside
its body. Home Assistant does not expose a shadowed outer `repeat` value.
With an older integration or when Home Assistant cannot supply the current
scope, only recorded changes are available. They can be empty or include
earlier values that have since gone out of scope.

The current snapshot is limited to the attached automation or script and
is discarded on resume. Spook hides sensitive names, text values and trigger
payloads, numbers unfamiliar dictionary keys and shows only selected numbers.
The snapshot checks up to 100 top-level entries and expands up to four levels,
50 entries per collection and 500 variable rows. Recorded changes have a
separate expansion budget of 500 entries.

Use **Spook: Stop Paused Home Assistant Run** to
cancel a run. Disconnecting or editing the document ends the session
and Spook attempts to resume its paused runs and remove its breakpoints.
Check Home Assistant if cleanup cannot be confirmed.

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

**Spook: Open Dashboard** shows where each dashboard comes from. A managed
dashboard opens its saved configuration. A **Stored strategy** opens the
settings that Home Assistant uses to generate views. Hover over `strategy:`
to see what you can edit. A **Generated** dashboard has no saved configuration.
Select it to open it in Home Assistant. Spook never creates a copy for you.
For a **YAML file**, link the folder that declares it in `configuration.yaml`.

Older Spook integrations can list storage dashboards without reporting
whether they have a saved configuration. Spook checks when you open one.

Place the cursor on a card in a managed dashboard or a YAML dashboard
declared in your configuration and use **Refactor…** to move it within
the list, duplicate it or copy its YAML. This also works offline for
declared files in a trusted workspace.
A panel view can hold only one top-level card, so you can copy that card
elsewhere but cannot duplicate it in place.

Choose **Move Card To…** or **Copy Card To…** to pick another view or
grid section, including a sidebar. Review the entire dashboard diff and
choose **Apply** to edit the original YAML in one undoable step. **Cancel**
leaves the document untouched. Your regular save and Auto Save settings
still apply.

Spook checks the resulting configuration before offering the diff. It
skips generated views, unknown layouts and occupied panels. The last
card of a nested stack or panel can be copied. Moving it would leave the
container empty. Some layouts with inline YAML, aliases or tags cannot
be changed safely.

In built-in cards and badges, entity completion and hover also work inside
visibility rules. Conditional cards support nested `and`, `or` and `not`
groups with state and numeric state checks.

Run **Spook: Go to Dashboard Part…** to search the current draft by
view, section, card or badge. You can also search for an entity ID,
action or navigation path inside a card. **Spook: Focus Dashboard Part…** folds
unrelated sections around the cursor. Choose **Show entire dashboard**
in the picker to expand the document again. Folding leaves the YAML intact.

Right-click a card, badge, section or view and choose **Show Dashboard
References…** to see its entities, targets, actions, themes and navigation
links. Place the cursor on `views:` to search the entire dashboard. Each
occurrence shows its line number. Select one to highlight the value in your
YAML. This works offline in declared YAML dashboards. When connected, you
can also search by the names Home Assistant supplies.

Open an existing storage dashboard by title or URL path. The YAML represents
the saved configuration, including custom cards and their settings. Editing
does not require the card to be installed in VS Code. Home Assistant still
needs the card installed to render it.

Select **Preview Dashboard Draft** in the editor toolbar to see the draft
beside your YAML, drawn by Home Assistant itself. See [Preview a dashboard
draft](#preview-a-dashboard-draft).

After saving, select **View Saved Dashboard** in the status bar to open
the saved view beside your YAML when VS Code has an integrated browser.
**View Saved Dashboard in Home Assistant**, in the **...** menu of the editor
toolbar, also works while you have local edits.
Put the cursor anywhere inside a view, including its cards. Spook checks the
saved configuration first. If it cannot match the view, or the home is
disconnected, the link opens the dashboard root. Local edits stay private.
The browser may ask you to sign in separately.

Run **Spook: Open Saved Dashboard in External Browser** to use your usual browser,
or **Spook: Copy Saved Dashboard Link** to copy the same destination. Hosts without
an integrated browser open the link externally by default.

The same three commands work in a linked YAML dashboard. Spook matches the
file to a single declaration in `configuration.yaml` and checks that the
connected home lists that path in YAML mode. A saved file
can link directly to a named view under the cursor. Unsaved edits, unnamed
views and ambiguous view paths open the dashboard root. Home Assistant may
still need to reload your changes. Spook sends no file contents for this check.

Entity suggestions, hover and Go to Definition work
in common card layouts, including sections, stacks, badges and entity lists.

- Use **Ctrl+Space** on a card’s `type:` to browse built-in cards by YAML ID
  or display name, even offline. Hover over the value for a description
  and a documentation link when available. Spook identifies `custom:`
  cards without assuming their settings follow a built-in card schema.
  Open the saved dashboard to check that the card loads.
- On a new card line, type `ty` and choose `type`. For all 63 built-in card types in the catalog,
  Spook suggests the remaining fields, puts required ones first and explains
  them on hover. A light card suggests lights, while a thermostat suggests
  climate and water heater entities. Use **Quick Fix** to correct a likely
  field typo. Spook also warns about missing inputs and malformed card lists.
- Press **Ctrl+Space** on a card setting such as `initial_view` on Calendar
  or `hide_state` on Tile to see suggested values offline. In lists such as
  `stat_types` on a statistics graph, Spook skips values already present.
  Hover over a field or a suggested value to see the choices again.
- With a connected home, choose attributes from the card’s entity. Gauge
  suggests numeric attributes, while Entity and Tile offer attribute names.
  Tile also suggests known device, area and floor names under `state_content`.
  Weather forecast suggests common measurements offline and the selected
  weather entity’s attributes when available. Suggestions reflect the latest
  snapshot, so an attribute can be valid even when it’s missing from the list.
- To share a date range, give an energy date picker a `collection_key` such
  as `energy_house`. On an energy graph, press **Ctrl+Space** in
  `collection_key` to reuse a key from any view in the dashboard.
- In card, badge and section `visibility` rules or a conditional card’s
  `conditions`, press **Ctrl+Space** to choose a condition and its fields.
  Hover for help and choose weekdays or location options even offline.
  With a connected home, choose zones under `target.entity_id` in a location
  condition. State checks suggest attributes and states for the selected
  entity. Numeric limits accept numbers or another entity ID.
  Spook warns about missing fields, impossible numeric ranges and invalid
  times. Use **Quick Fix** on a likely typo to correct just the condition
  name, field, weekday or location match mode.
- Under `tap_action`, `hold_action` or `double_tap_action`, use **Ctrl+Space**
  on `action:` to pick a behavior. Hover over the value for help. On the next
  line Spook suggests fields for that behavior, such as `navigation_path`
  for `navigate`. This works offline and also covers icon gestures.
  Spook warns about missing destinations and suggests fixes for typos.
- In a card gesture, choose a `perform_action` from the connected home.
  Its target and data fields use the same live suggestions as scripts.
  Legacy `call-service` gestures are supported too.
- Search area and device references by name. Pick an installed `theme`
  and hover to see its light and dark primary colors when supplied as hex.
  In a YAML dashboard, **Ctrl+Space** also lists themes from the same
  configuration, including packages and theme includes. These work offline.
  **Local YAML** previews the file even when Home Assistant has an older
  version loaded. Press **F12** on a theme to open its definition, or use
  **Find All References** there to locate dashboard views and cards that
  use it. Spook skips ambiguous local names.
- In a navigate action, type a view title or path in `navigation_path`.
  Spook suggests dashboard roots and views, including views in unopened
  storage dashboards. Home Assistant supplies up to 500 saved view paths
  and titles. Open edits and closed local drafts for the same home override
  that dashboard’s saved views. **Go to Definition** follows a link to
  the corresponding storage dashboard or view. It also follows a subview's
  `back_path`. External URLs stay untouched.
- In a configuration folder, navigation completion, hover and **Go to
  Definition** also work offline across YAML dashboards declared under
  `lovelace.dashboards` in `configuration.yaml`. The destination file can
  be closed. Spook skips ambiguous declarations and generated views.
- Use **Find All References** on a view path or navigation link to see
  where it is used. Local searches stay in the same configuration folder.
  Managed searches check open dashboards and local drafts for the same
  home, including closed drafts in this workspace. When connected, Spook
  also searches saved dashboards for the path. Unsaved edits take precedence.
  Spook recognizes percent-encoded view names in copied links, so
  `/my-home/caf%C3%A9` leads to the view named `café`. It searches for
  the dashboard prefix and checks each matching link locally. The search
  skips dynamic paths and custom card settings.

Spook warns about duplicate view paths and broken named view links.
A Quick Fix suggests a close match when only one view fits. These checks
use declared dashboards in the same configuration folder or open drafts
for the same home. A missing entry in the saved view catalog alone never
triggers a warning.

### Rename a dashboard view path

Place the cursor on the value of an explicit view `path` and press **F2**.
Spook updates literal navigation links and subview back links, preserving
query strings and fragments. If another dashboard uses the view, review
the files and line numbers before confirming.

A local rename checks YAML dashboards declared in the same configuration
folder. VS Code may save these files automatically. A managed rename needs
a connection to the same home and checks its managed dashboards, including
local draft changes. Save each changed draft separately to publish it.

Check external links, custom cards, templates and links between managed
and file-owned dashboards separately. Spook skips generated views and
refuses ambiguous paths or edits through YAML aliases.

### Preview a dashboard draft

Run **Spook: Preview Dashboard Draft** in a managed dashboard, or in a YAML
dashboard of a folder that is linked to the connected home. The dashboard page
of Home Assistant opens beside the YAML, at the view under the cursor, with
the draft in it. The keyboard stays in the YAML. The browser tab may ask you
to sign in. Use the same administrator account as in VS Code.

The preview follows the draft, also when it was never saved. It waits for a
short pause in your typing, and a bit longer for a dashboard that takes long
to draw. When the YAML has an error, it keeps the last version that worked.
Move the cursor to outline a card or to go to another view. Select a
card in the preview to show its YAML, also with **Enter** on the keyboard.

A small ghost in the bottom corner is all that Spook adds to the page. His face
shows that VS Code is away, that the YAML has an error, that a change was
refused, or that something waits for a yes. Select him to read what it is. For
a screen reader he is a button named **Draft from VS Code**.

Select the pencil to use the edit mode of Home Assistant. Every change becomes
the smallest edit of the YAML, and one step to undo. Comments, order, quotes,
blank lines, anchors and tags stay. Undo in VS Code changes the preview back.
Spook refuses a change, and Home Assistant shows the reason, when:

- the part is written in another file, in a secret, or behind an alias;
- it cannot be written without losing something, such as a comment;
- two parts look the same on the page but not in the YAML, and it is unclear
  which one is meant;
- hundreds of cards change at once;
- the same part changed in VS Code since the page was drawn;
- the YAML has an error at that moment.

A refused change leaves the YAML untouched. The preview never saves the
dashboard: **Save** in VS Code does. It cannot move a card or a view to
another dashboard, or upload a picture.

Nothing on the page changes something in the home. Cards do not hear taps,
holds and drags, and the page does not send actions, changed settings or other
writes to Home Assistant. It does not leave the dashboard either. This
holds for what cards normally do. A custom card is code that you installed,
with the same access as on every other dashboard.

Cards from an `!include` show as a placeholder that you can move or delete. A
`!secret` shows its name.

A card waits for **Show it** when it has something new that loads from another
address, that is code in the options of a custom card, or that asks Home
Assistant for more than a picture. New is what the home does not have yet in
the same option of the same type of card: in the saved dashboard, or for a file
in the YAML dashboards that Home Assistant has loaded. What you add on the page
itself does not wait. For something that is no card, like a background, VS Code
asks. One yes counts for the whole preview, also for what you type after it.

A template can put an address together that is not in the YAML. After a new
template, or a new option of a custom card, the page only loads from places
that the home used before. The ghost peeks when the browser stopped something.
**Show it** loads the page again without that limit.

This is no wall. A custom card that runs a plain text option as code looks like
any other card from the outside. Spook knows the common ones. Read YAML from
somebody else before you preview it.

The draft goes through the memory of Home Assistant to the page, and only to
the account that opened it. Home Assistant does not store it. The page has an
address of its own, is not in the sidebar, and is gone once the preview ends.
Another administrator who opens that address does not get the draft.

- **The connection drops.** The preview stays, and the ghost sleeps. It
  catches up after reconnecting.
- **You sign out or change homes.** The tab closes.
- **You close the draft.** The dashboard goes, and the page says why. You
  close the tab.
- **Your account is no longer an administrator.** The same.
- **You close the tab.** Nothing changes in VS Code. Run the command again for
  a new one.
- **You open the page in a second tab.** The last one shows the draft. The
  first one offers to take it back.
- **You restart VS Code.** Run the command again. A tab that was still open
  does not come back to life.

Every draft can have a preview of its own, in every window.

Spook shows a sketch in its place when there is no connection, the dashboard is
not of the connected home, Spook in Home Assistant is too old, the dashboard
is larger than 3.5 MB, or this version of Home Assistant works
in a way that Spook does not know. The sketch says which one it is. It
supports sections, stacks, grids, entity lists, tiles and common single-entity
cards. Markdown and templates appear as text, and other cards as a
placeholder. When connected, it shows current readings for known entities. If
the connection drops, the readings stay with the time they are from. Signing
out or changing homes removes them.

Versions of VS Code without an integrated browser show the sketch too, with
**Open in a browser**. The page in your own browser does the same as the one in
VS Code. In Studio Code Server, put it in a window beside the editor.

## Suggestions and hover

Suggestions open while you type. Rather ask for them yourself, with
**Ctrl+Space**? Set `editor.quickSuggestions` for this language in your
settings:

```json
"[spook-yaml]": {
  "editor.quickSuggestions": { "strings": "off" }
}
```

Hover over the key and value separately. In `action: light.turn_on`,
`action` explains what the YAML key does. The `light.turn_on` card shows
the action description, available fields and the current state of a single
literal entity target when known. Hover over `brightness_pct` to see the
input description and range. Numeric hints include units and step size when
available. A form default describes what the editor suggests. Leaving a
field out of YAML does not guarantee that Home Assistant applies that value.
Inside a delay, wait timeout or supported duration field, use **Ctrl+Space**
on an indented line to see the remaining time units. You can also start
a mapping directly after an empty `delay:`, wait `timeout:` or supported
`for:`. Hover over a unit to see the total when all values are literal.
Spook flags unknown units in those mappings and offers a quick fix when
there’s a single clear replacement.

Spook asks Home Assistant for translations
in VS Code’s language and uses the available metadata if translations are
unavailable.

Entity cards show selected attributes such as brightness and color
temperature, climate readings or the last time an automation triggered.
Lights show their supported modes even while off. When a hover offers
**Inspect attributes…**, select it to search current attributes for the
hovered entity and copy a name or a template. The cursor can stay on a
different line. Key explanations for automations, scripts and dashboards
also work offline.

Documentation links open beside the editor by default. Set
`spook.documentation.openIn` to `external` to use your usual browser.
Opening a page requires an internet connection.

Run **Trigger Suggest** in an automation or script, or type a space after the
key. Suggestions come from the connected Home Assistant instance.

- Choose an `action:` or `service:`, including actions from custom integrations.
- Under `target:`, choose `entity_id`, `device_id`, `area_id`, `floor_id` or
  `label_id`. Search by name and select an entry to insert its ID. Once a
  target is present, `exclude` offers the same fields. Block lists skip IDs
  you have already added.
- Find entities by friendly name, alias, device, room, floor or label.
  Entity suggestions show the ID first, with the area, friendly name and
  floor alongside it when available. Open the suggestion details for the
  latest known state, device and location. Use the arrow on the selected
  suggestion or press **Ctrl+Space** while the list is open.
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

With explicit entity targets, Spook suggests effects, modes, media sources
and select options reported by those entities. For example, pick a light
under `target.entity_id`, then complete `data.effect`. With multiple lights,
only effects shared by all of them appear. Hover over the field to see a
short list of choices.

Target suggestions use Home Assistant’s domain, device class, integration
and feature filters. Behind an area, floor, label or device, the list shows how
many entities the step can use there, the same number as behind the line itself.
Optional fields can also depend on features or color modes. If the editor
cannot verify support, it keeps the field available.

Use block YAML for lists and mappings. Action listings are cached for up to 15 seconds, translations for five minutes,
schemas for 30 seconds and entity states for 5 seconds. The checks that run while
you type, and the suggestions by name, only look at which entities there are and
what they can do, so they use the same states for a minute. Action registration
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
such as `repeat` and `wait`. Type a dot to explore the fields available
at that step. For example, `repeat.item` appears inside a `for_each`
sequence, and `wait.trigger` follows a wait for a trigger. Hover over the
field to see what it means. Suggestions also follow local Jinja `set`
assignments, loop variables and macro parameters.

When comparing `states('light.hall') == ''` or
`state_attr('climate.hall', 'fan_mode') in ['']`, type inside the empty
quotes to see values from the connected home. Hover over a value for details.

In `is_state_attr('climate.hall', 'fan_mode', '')`, place the cursor between
the last pair of quotes to see fan modes the entity advertises. This also
works for options such as light effects and media player sources.

Type `states.light.` to find lights by name or ID. Continue with
`.attributes.` to see the attribute names your home reports. For state
and numeric state triggers with explicit entity IDs, the same hints work
after `trigger.to_state.attributes.` and `trigger.from_state.attributes.`.
The names come from current states and can differ from an earlier event.
With several trigger types, look for **Only for** in the field details.

**Go to Definition** on a local name jumps to its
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

If the connected home requires a response, use **Quick Fix** on the
action to add `response_variable` and choose a name. For actions that
return no data, a quick fix can remove a standalone assignment. Choose
**Review** to preview either edit. The preview uses the suggested variable
name. The direct insertion lets you edit that name immediately. Spook
leaves commented assignments for you to review. A stop marked as an
error cannot also return a response.

Hover over a response variable in a later template to see which action
supplies it. A preview renders without running the action, so even a
successful preview can show a fallback value instead of the real result.

### Trigger IDs

In an automation, type a trigger condition's `id:` to complete explicit
IDs and automatic zero-based IDs from the current draft. Shared IDs appear
once. Hover to see the matching triggers, use **Go to Definition** to reach
them and **Find All References** to locate their conditions.

In Jinja, type inside the quotes in `trigger.id == '…'` or
`trigger.id in ['…']` to see the same IDs. Hover over an ID to see which
triggers share it. These suggestions work offline and also support `!=`
and `not in`. Use **Go to Definition** inside the quotes to jump to the
trigger. **Find All References** includes direct comparisons with literal
IDs in the same automation.

**Rename Symbol** (F2) updates a shared ID and its literal condition
references in one draft edit. Automatic IDs, collisions and possible
`trigger.id` template dependencies block the rename. Template expressions
stay unchanged. For a missing ID, use **Quick Fix** to choose an existing
trigger. Disabled triggers retain their place in the numbering.

### Triggers and conditions

Type a space after `trigger:`, legacy `platform:` or `condition:` to see
classic names and platforms advertised by the connected home. Hover over
a name for required fields. For example, try `light.turned_on` and complete
`behavior:` under `options:`. Under `target:`, entity suggestions follow
the domains the platform accepts.

For a device trigger or condition, choose a `device_id` first. Press
**Ctrl+Space** under `type:` or `subtype:` to see choices reported by Home
Assistant for that device. The editor sends only the recognized device ID
for this lookup. It narrows the choices locally using the other fields
you have already set.

For a state trigger or condition, choose an entity first. The editor can
then suggest its attribute names and state values. Suggestions distinguish
the current reading, advertised options and binary states. Climate entities
offer their advertised HVAC modes. Translated labels appear beside the raw
values when available. Picking a suggestion inserts the value Home Assistant
uses. The same state hints appear in Jinja and dashboard visibility rules.

A trigger condition's
`id:` suggestions come from the trigger IDs in the current draft. These
tools also work inside `wait_for_trigger`, `if`, `choose`, repeat conditions
and logical condition groups. Platform validators that cannot be described
leave the available selectors and YAML editing intact.

If a trigger ID is missing or all its triggers are disabled, use **Quick Fix**
to choose an enabled alternative. IDs already in the condition are omitted.

## Call a script

When defining a script, press **Ctrl+Space** under an entry in `fields:`
to add its description, selector or other settings. Under `selector:`, choose
a control and hover over its settings for examples and the Home Assistant
documentation. For a number selector, try **Ctrl+Space** after `mode:` to
choose `box` or `slider`. **Quick Fix** can correct a misspelled setting.
Filters and nested fields complete like they do in a blueprint.

Spook suggests boolean values for `required` and `advanced`. For `default` and
`example`, booleans, single and multiple choices, and target keys work offline.
Connect to Home Assistant and link your configuration folder to pick entities,
devices, areas, floors and labels in local scripts. Managed drafts use their
own home. When calling a script directly or through `script.turn_on`, you can
also complete list items and nested targets. Spook skips IDs already listed.

When working offline, type `script.` after `action:` to see scripts from this
configuration project. In a direct call, press **Ctrl+Space** under `data:` for
input names, then again for boolean values, select options or target keys.
Hover over an input name to read its local description. Spook skips ambiguous
definitions.

Use **Find All References** on a local script input, its use in a template,
or the matching key in a direct call. Spook follows that field across the
configuration project, including packages and scripts in separate files.
In a linked folder, this also finds keys under `data.variables` for a single
`script.turn_on` target when Home Assistant confirms which script owns the
entity ID. Spook checks the ID against an ownership list from the home.
The YAML and the input names stay local. Offline, only direct calls qualify.

A **Local script** warning flags a missing required input or a likely typo.
Use **Quick Fix** to add the missing keys or correct the spelling. The check
uses unsaved declarations in other files and refreshes visible callers as
you edit. It checks up to 32 distinct scripts per document. Turn off
`spook.checks.namesAndFields` to disable these checks.

Hover over the action to see whether the caller waits. A direct call such as
`script.welcome` waits for completion and receives errors. With
`script.turn_on`, later actions continue while the script runs. Use a direct
call to capture the result with `response_variable`.

For `script.turn_on`, select **variables** under `data` to start an indented
mapping. With a single script target, Spook immediately suggests the script’s
inputs. You can also press **Ctrl+Space** after an empty `variables:` key.
Spook checks the script key and entity ID separately so
renaming an entity keeps the original action name working.

Press **F12** on an input key to open its declaration in the called script.
Direct calls work offline in local configuration files. Linked files and
managed drafts also support a single `script.turn_on` target confirmed by
Home Assistant.

When you edit a managed script’s fields, other managed drafts use the open
script for completions, hovers and input warnings. **Unsaved script** marks
these suggestions. Press **F12** on a caller’s input key to jump straight to
the new declaration. Changing the field name here does not update callers.
The line above the script says how many of them no longer fit.

Home Assistant still uses the saved script. If you validate a caller before
saving the script, Spook points out that difference. Save the script first,
then validate the caller again. If the editor cannot identify the script or
read its fields safely, it falls back to the connected home’s catalog.

With action checks enabled, Spook checks literal calls against these fields. A missing required input is a warning because scripts
can run without it. Use **Quick Fix** to insert blank inputs or correct a
likely typo. When a managed script draft removes or renames an input,
Spook marks callers that still supply the old key, even for optional
inputs. The notice is informational because scripts can accept additional
variables. Spook leaves unrelated variables alone. Reload local script changes
in Home Assistant to update the registered fields.

Place the cursor on the action line and choose **Refactor…** to switch
between waiting and starting in the background. Review the change before
saving, especially if later actions depend on the result. The refactor
moves the inputs in one edit. It skips ambiguous targets, templates in the
script identifier and calls that capture a response.

## Jump to a script or automation

Use **Go to Definition** (F12 or ⌘/Ctrl-click) on a direct script call or
a script or automation entity ID in a supported target or state reference.
Spook opens the managed YAML from the same home and reuses an existing
draft. Following a reference never runs the script or automation.

## Live feedback

Use **Spook: Show Live Checks…** to review trigger and condition results
from the keyboard. Each result starts with its YAML line number so you
can distinguish repeated checks. Type `does not pass` to find failing conditions, then
press Enter to jump to the YAML. To find a state or numeric state trigger,
type its entity ID. For conditions evaluated by Home Assistant, the list
includes the verdict and any available readings. Checking a condition runs
no actions. Reopen the list for updated readings.

To read the evidence in **Accessible View**, jump to the condition and
run **Show or Focus Hover**. With the hover focused, press Alt+F2 (Option+F2 on
macOS). Press Escape to return to the hover and Escape again to resume
editing the YAML. If Studio is still starting, the shortcut may take a
few seconds to become available.

Live feedback starts automatically in managed drafts, files in the
configuration folder of your home and local files linked to the connected home. In a file such as
`automations.yaml`, place your cursor inside an automation or script. Checks follow the cursor from one
automation or script to another, including inside packages. While the project is
read again, the marks stay and the checks keep listening. They stop when Spook
can no longer verify the file. Conditions that need a trigger ID show **No live verdict**. Open a
recorded run to see which trigger fired.

For this file, Spook sends supported trigger and condition values and template
expressions, including unsaved edits, to the linked home. Spook skips
blueprint instances, sections with tags or aliases, and checks with ambiguous
YAML values. Quote strings like `"on"` and times like `"12:00"` in files.
A **File** mark describes what the file says, even before Home Assistant
reloads it. **Draft** indicates unsaved changes.

An edit leaves the marks it cannot touch as they are. The mark of the trigger or
condition you edit goes at once, and comes back with the new answer.

Checks follow the active file and stop when you unlink or disconnect.
When the connection drops, the marks stay but step back: a grey mark in a dashed
circle. Hover over it to see from what time it is. The marks become current again
after reconnecting. Signing out or switching homes removes them.
Choose **Spook: Stop Live Checks in File** to pause that file until you
close it or choose **Spook: Start Live Checks in File**.

By default, a mark on the line shows a result. A trigger that is listening, or
a condition that waits for its first verdict, says so on hover. Set
`spook.live.feedback` to `all` to see those on the line too, or to
`off` to stop observing drafts and files. The marks of **Spook: Try the Hallway**
stay, because they never leave VS Code. Use **Show or
Focus Hover** for a text description of a mark. High contrast themes
also show pass and fail labels. A trigger shows its last firing time.
Set `workbench.reduceMotion` to `off` to also flash the trigger block.
Spook skips the flash with `auto` because it cannot read the system preference.

Visible automations listen for state, numeric state, time, time pattern and
sun triggers, including triggers in a single `triggers:` sublist. A
trigger timestamp does not confirm that the
automation ran. Hover anywhere on a supported schedule to see when it fires.

Time triggers support clock times, weekdays and references to timestamp
sensors or date and time helpers. Time patterns must fire at most once
per minute. Sunrise and sunset can have a fixed offset. The clock follows
your Home Assistant time zone.

Automations and scripts show live state, numeric state, clock and sun checks in the gutter,
including conditions inside choices, loops and parallel branches. A green check
means the condition passes, an orange circle with a cross means it does not. That
is an answer, not an error. Red is for something broken. Each check evaluates its
own condition independently of whether that branch runs.

Hover over a condition’s YAML to see the outcome first, then the rule, the latest
available readings and whether the result reflects a draft. VS Code shows this hover over the text,
including its indentation. Home Assistant evaluates the condition. A separate
subscription follows just the entities used by visible checks, so the latest
reading can change even when the verdict stays the same. Only supported
measurements appear for attribute comparisons. Clock checks can span
midnight and specify weekdays. Trigger ID and run-dependent template conditions show a
hover explaining why there’s no live verdict. Check a recorded run for
the actual result.

Hover over a supported template in action data, a template trigger or a
condition to see its current result. Previews work in managed drafts,
linked local files and remote files. For example, try
`{{ states('sensor.temperature') | float(0) | round(1) }}`.
Spook follows literal entity IDs in state and attribute lookups, comparisons
and conditional expressions. A preview shows the current value, even if a
trigger has never fired. Expressions that need run variables, loops or custom
functions are skipped. Use **Render Template** for a one-time evaluation, or
**Try in Scratchpad** to give it the values that depend on the run.

**Draft** labels describe local edits. Observing a draft never calls its
actions. Unsupported steps are left unmarked. Invalid YAML, hiding the last
view, disconnecting or switching homes stops the corresponding subscriptions.

## Connecting

Run **Spook: Connect to Home Assistant** to connect without opening a document.
Open the home menu in the status bar and choose **Connection Details**
to open a tab with your account, permissions, versions and available features.
Expand a section to inspect request categories, subscriptions or editor access.
**Test Connection** refreshes the same tab. Switching homes or disconnecting closes it.
It stays open when the connection drops.
**Reconnect** stays on that home.
**Where things go** says what leaves VS Code and where it goes.
Spook calls a home by its name everywhere. When two of your homes share a name,
the address stands behind it everywhere too, like **Home (cabin.example)**. A
restart, a reload and other questions about what stops your home always say
both.

Rather have a name of your own? Connecting to a home whose name is taken offers
**Rename in Spook…** once. You also find it in **Manage Saved Homes…** on
desktop, and in the home menu in the status bar in a browser. It changes the
name on this device only, never in Home Assistant. In a browser it lasts as
long as the tab. Leave it empty to use the name from Home Assistant again. What
is open follows the new name. A window that has only the configuration folder
keeps the name it was opened with, and shows the new one in the status bar.
Tabs that compare two versions keep their title as well.

Use **Manage Saved Homes…** on desktop to rename a home, sign out or
forget a session. Signing out revokes the session in Home Assistant. Forgetting
removes it from this device only. Other desktop windows using that saved
sign-in disconnect when VS Code reports its removal or replacement. Stored
drafts stay in their workspaces. Both delete the earlier versions of the items
of that home from this computer.

Before sign-out or forgetting a home, Spook checks for unpublished drafts
for that home in this workspace, including closed tabs. **Review Drafts**
keeps you signed in and opens just those drafts. Signing out leaves local
changes in place. Reconnect to the same home to publish them. Wait for any
managed save to finish before signing out.

**Session activity** in Connection Details shows current pending requests
and active subscriptions grouped by triggers, conditions, templates,
entity states, events and other subscriptions. For the last 100 completed
requests, it shows median and 95th percentile (p95) latency, failures and
timeouts both overall and by category. Compare **Documents** with
**Validation** to see whether opening and saving or checking a draft
took longer. Timeouts count toward the failure total. The counts include subscription setup and connection
checks. Incoming events are not requests. **Copy Session Activity** copies
only these counts, timings and fixed group names. No home or account
details, YAML, entity IDs or error messages are included. Reconnecting
starts a fresh session.

Run **Spook: Report a Problem…** when something is not right, or choose it at
the end of Connection Details. It opens a tab with the exact text it would
copy: versions, where VS Code runs, what your Spook can do and the last lines
of the log. Read it, then choose **Copy and Open the Issue Form**, or **Copy**
to use it elsewhere. Spook sends nothing itself.

The log is under **Output → Spook**. It records connecting and losing the
connection, versions, requests that failed or took longer than five seconds,
and how long they took. Each line comes from a fixed list and takes only
numbers, versions and words Spook knows. Tokens, addresses, names, entity IDs,
states and YAML cannot get into it.

When a feature needs a newer Spook in Home Assistant, Spook names the feature
and offers **Open Update**, which opens the updates of that home. It asks once
per connection. After that, the status bar says it.

Choose a signed-in home, select a nearby Home Assistant instance or enter
an address, such as `homeassistant.local:8123` or `192.168.1.10:8123`.
Without a scheme, Spook uses HTTP for a private IPv4 address, a `.local`
hostname and a name without a dot, and HTTPS for everything else. You can also
paste the address of a page. If it has a path, Spook asks whether the home is
at that path. It shows the address before it connects. Desktop discovery queries `_home-assistant._tcp.local` for a few
seconds when the picker or trusted welcome tab opens. If multicast is unavailable, you can
still use saved homes or enter an address.

Before it opens your browser, the desktop checks whether the home answers. If
it does not, choose **Try Again**, or **Change Address…** to correct what you
typed.

Sign in as an administrator in your browser. Desktop VS Code receives the
one-time authorization code on a temporary loopback port. Each home
has its own refresh token in VS Code SecretStorage, also when it has several
addresses. Run **Spook: Sign Out**
and select the home whose session you want to revoke. In **Connection Details**,
**Disconnect** keeps the saved login. **Sign Out** under **Account** revokes
the displayed desktop login across windows without another home picker.

Desktop prefers HTTPS and asks before using unencrypted HTTP on a private
IPv4 address, a `.local` hostname or a name without a dot. Check the address
before signing in. **Connect and Remember for This Home** keeps your answer
with the saved sign-in, for that home only. Spook then connects and reconnects
to it without asking. Others on the network may read the sign-in. Signing out
or forgetting the home forgets this choice.

Another network can have a device at the same address, or with the same name.
So on every address without HTTPS, your home first proves who it is, before
Spook sends the saved sign-in there. It shows that it knows the sign-in, and
neither side sends it for that. No right answer, no sign-in. This starts once
you connected to a home with a Spook that can do it. **Connection Details**
lists it as **more addresses for one home**.

Did your home not prove itself? Then Spook says so, and there is nothing wrong
with your password. Most likely the sign-in ended: Home Assistant drops one
after 90 days without use, somebody can remove it in their profile, and a
restored backup may not have it. Your account also has to be an administrator
still. Home Assistant can also be starting, Spook can be off or removed there,
or another device has the address now. Choose **Sign In Again** only when you
are sure it is your home.

Did you sign in again, and is it another home that lives there now? Then Spook
keeps the two apart. The new one is saved as a home of its own. The old one
keeps its drafts, earlier versions and pinned items, and has no address any
more. Did it move? Give it the new one with **Addresses…** in **Manage Saved
Homes…**. Did you set up your home again from scratch? Then forget the old one.

A sign-in that is refused can come from your home, or from another one that has
the address now. Until you sign in again, Spook hides the earlier versions of
that home. Then it knows. Did your home end the sign-in? Spook deletes them. Is
it another home? They stay with the old one.

Only HTTPS stops a device in between that passes everything on to your real
home, and reads along. The same goes for one that takes over the address right
after your home proved itself. Use HTTPS on a network you do not trust.

The browser and the desktop extension host must share the same loopback interface. In VS Code for the web, Spook opens Home Assistant sign-in using the
editor’s callback URL. Use HTTPS or localhost. Refresh tokens stay in memory
for that tab. Switch homes or sign out within the tab. Spook can reconnect
after a network interruption without reopening the browser sign-in. Closing the tab can leave a session in your Home Assistant
profile, where you can revoke it. If the editor cannot receive the callback
or the browser blocks the exchange, you can choose to paste an access token
for the current connection. A reverse proxy must preserve the CORS headers on `/auth/token`.

The extension host must be able to reach Home Assistant directly.
**Spook: Disconnect from Home Assistant** closes the current connection
and leaves saved sign-ins available.

### One home with several addresses

A home often has more than one address: a local one, and one for when you are
away. On desktop, Spook can use them all for one home, with one sign-in, one
set of drafts, earlier versions and pinned items.

Open **Manage Saved Homes…**, select your home and choose **Addresses…**. You
see it when the Spook in that home supports it, after you connected once.

- **Add an Address…** takes one you type. Addresses your home knows for itself
  are in the list as a suggestion. Spook sends nothing there until you add
  them. Before an address is added, the home behind it proves that it is
  yours. Nobody there now? Then Spook asks whether to add it anyway, and the
  home proves itself there first once it answers, also over HTTPS.
- **Move Up** and **Move Down** set the order. It counts from the next
  connection.
- **Connect Through This Address** switches this window to it.
- **Remove This Address** takes it away. When this window uses it, Spook
  connects through another one first. If none answers, the address stays. The
  last address cannot go: forget the home instead.

Spook connects through the first address that answers. Addresses with HTTPS, on
this computer or on plain HTTP that you let Spook remember go first, in your
order. The other ones on plain HTTP come after those, and Spook asks before it
uses one. So with a local address you did not let Spook remember, you go
through the outside one at home too.

The connection stays on its address until it drops. Come home with your laptop,
and Spook looks again when the outside connection ends. Your tabs and drafts
stay as they are, and Spook never sends an interrupted write again by itself.
Links to Home Assistant use the address you are connected through. Two windows
can use different addresses of one home.

**Already signed in at both addresses?** Connect to one, and Spook notices that
they are the same home. Its word is not enough: it has to know both sign-ins.
Spook asks before it makes them one, and tells you what comes along. The same
item changed in both keeps both changes, each as a local draft, and Spook says
so. When there are more pinned items than fit, or one of the addresses is not
of your home any more, you hear that first, and nothing changes. The window
reloads afterwards. Did VS Code close halfway? Then Spook goes on with it the
next time. You cannot split them again: you can remove an address later, but
what was joined stays together. **Keep Apart** leaves them as two homes.

A copy of your home, or a backup restored on another machine, says that it is
the same home too. When both run, Spook tells you, and keeps them apart. When a
home does not remember your last connection, Spook asks before it connects:
after a restored backup that is fine, with a copy it is not. For this, your
home keeps a list of made-up IDs, one for each time it started, up to 100. No
times, and nothing about you.

Is an address the one of another home now? Then Spook says which address it is,
and stops there. Your drafts do not go to that home.

VS Code keeps the addresses with your sign-in, on this device. Signing out or
forgetting the home removes them all. In a browser and in Studio Code Server, a
home has one address.

## Studio Code Server

Studio connects automatically when Spook recognizes a trusted Home
Assistant configuration folder using the same checks as the link offer.
If your configuration uses only custom integrations, run **Spook: Connect to Home Assistant…**
to select the built-in connection. Spook keeps your existing folder.
The app credential stays in the extension host and only goes to Supervisor:
for the WebSocket, and for setting up Spook when you choose that. A
previously selected home or an explicit disconnect takes precedence over
automatic connection.

If the Spook integration is missing or not set up, connecting on startup says
nothing. Run **Spook: Connect to Home Assistant…** or use something that needs
your home, and Studio offers to install it and set it up, with the same two
questions as on your computer.

The configuration folder in Studio is the home itself, so saving a file there
writes to it. The status bar shows **Save → your home** or **Auto Save → your
home** while such a file is in front of you, also without a connection.

When you open Studio through Home Assistant Ingress, choose **Studio Code
Server** for the home hosting the app. It uses Supervisor directly and
needs no browser sign-in. A desktop OAuth callback would go to the
computer running your browser while the listener runs inside the app.

To connect to another home from Studio, use a trusted workspace and enter
that home's HTTPS address. Verify the destination before choosing **Paste
Access Token**. Spook remembers the address for this workspace but never
saves the pasted token. If the connection drops, run **Spook: Reconnect to
Home Assistant** and paste the token again. If you disconnect explicitly,
use **Spook: Connect to Home Assistant…** and enter the address again.
Disconnecting leaves the token valid until you revoke it on that home's
profile security page.

The first time you open a browser link from the app, enter the Home Assistant
address you use in your browser. You can change it in `spook.studio.browserUrl`.
Include any reverse proxy prefix, such as `https://example.org/home/`.
Spook rejects app ingress links because their paths can contain private
session information. Replace any previously saved ingress link in that setting.
This setting never changes where Spook sends the app credential.

## Copilot and MCP

Open **Spook: AI Assistance…** from the Command Palette, even when working
offline, or choose **AI Assistance…** from the connected home’s menu.

- Select **home-assistant** or **Editing instructions** to preview what ships
  with the extension. **Matches current context** means the current editor or
  connection matches Spook’s rules. Your chat client decides what it loads.
- Select **Editor tools** to open the user setting for read-only summaries.
  In an eligible editor, the picker lists registered tools by their chat names.
  Check the tools picker in chat for permissions and availability.
- Select **Copilot and MCP…** to connect or investigate the current home’s
  server. An offered server still needs to start and authenticate.
- Select **Install the skill in another app** for the installation guide.

Opening the picker does not start a chat, attach a file or change settings.
Choose **Current availability** to see matching instructions, eligible
editor tools and capabilities reported by the home that owns the document.
A separate connection to another home does not supply these capabilities.
This is a snapshot of what Spook offers. Copilot chooses what it uses.

In a trusted workspace, Spook offers editing instructions to Copilot Chat
when you open a recognized Home Assistant YAML file, a Spook draft, a shared
file, a saved comparison or a Home Assistant Jinja template. A connection
alone doesn't enable them for unrelated files.

Choose **Spook: AI Assistance… → Editing instructions** to preview the
general guidance and ten specialized topics. Spook uses the active draft
type or the configuration index to recognize automations, scripts, scenes,
templates, blueprints and dashboards. In a package or configuration root,
move the cursor between sections to change which topic matches. A line
with a Jinja opener can also match template guidance.

Packages and includes, managed drafts, files on your home and
recorded runs each have their own guidance. For example, an automation
inside a remote package can match automation, package and remote file
instructions together. A recorded run gets guidance for historical evidence
and safe diagnosis. Copilot decides what to load for each request.

For example, ask “Show me a proposed change without saving it.” The instructions
explain that Auto Save keeps a managed draft local but can write directly to
a file on your home. Copilot can still make mistakes. Review the diff
before applying it. These instructions add no files to your project and grant
no permissions. They work independently of MCP and the agent skill.

Spook includes the **home-assistant** agent skill for Copilot Chat in VS Code
1.109 and newer. In a trusted workspace, open a recognized Home Assistant
YAML file or a Spook draft, link a configuration folder, or connect to a home.
Look for `home-assistant` in the chat skill picker. Try asking “Review this
automation for what happens if motion returns during the countdown.”

The skill includes writing guides, troubleshooting steps and dashboard card
references. It works offline from Home Assistant and updates with the extension.
You can skip installing a separate copy for Copilot. The skill grants no
access to your home. Your chat provider still needs to be available.

### Guided workflows and the Home Assistant specialist

Open a recognized Home Assistant file in a trusted workspace or connect to a
home. Ask any example question below in ordinary Copilot Chat. Copilot can
choose a matching workflow automatically when your session supports skills.
To choose one yourself, type `/spook-` and select a command. For a dedicated
read-only session, select **Home Assistant by Spook** from the agent picker.

| Command            | Example request                                                                |
| ------------------ | ------------------------------------------------------------------------------ |
| `/spook-design`    | Turn on the hall light after dark and turn it off after five clear minutes.    |
| `/spook-review`    | Could renewed motion interrupt this automation?                                |
| `/spook-diagnose`  | The 19:00 trace shows 12 lux and a threshold of 10. Why was the alert skipped? |
| `/spook-migrate`   | Replace a watt sensor with one that reports kilowatts. What else must change?  |
| `/spook-dashboard` | Why does this card load on my computer but fail on my phone?                   |

In sessions that support custom subagents, Copilot can ask **Home Assistant
by Spook** for an independent review without switching your main agent.
For example, try “Move my lighting automations into packages and check
whether a restart could leave the hallway light on.” The main agent can
ask the specialist to examine the restart case while retaining responsibility
for the edits. For an ambiguous trace, the specialist can look for the
first unexpected step across script calls.

Your session decides whether to delegate. Check the chat’s tool activity to
see if the specialist ran. A separate review can take extra time and model
usage. Ask Copilot to handle a request directly to skip delegation, or name
the specialist explicitly to request a second opinion.

The specialist requests file reading, search and Spook’s optional editor
summaries. It proposes changes in chat and has no edit, terminal or live
Home Assistant tools in its tool list. Reading and searching can share project
content with your chat provider. Review the tools enabled in your session.
A workflow used with another agent keeps that agent’s permissions.

**Spook: AI Assistance…** previews the specialist and **Guided workflows**
without sending anything. If your client lacks the picker or slash commands,
use the example questions with a redacted selection. Use `#spookValidate` for
the active revision and `#spookValidateProposal` for a suggested change.

### Ask Copilot from Spook

In a trusted workspace, choose **Spook: Ask Copilot…** from the editor
context menu or the Command Palette. Select a question if prompted.
Review the draft and the context in Chat, add any relevant redacted details,
then send it yourself. If the chat command fails, Spook shows the question
in a text box for copying.

| Where            | What you can ask about                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| YAML editor      | Review selected lines, explain a template, troubleshoot a dashboard or check uses of the entity at the cursor.                                                       |
| Quick Fix        | Choose **Explain with Copilot…** for a Spook or Home Assistant diagnostic. The question identifies the line.                                                         |
| Recorded run     | Choose **Explain with Copilot…** above a failure or unmet condition. For repeated visits, Spook selects the first failure on that line or the first unmet condition. |
| Diagnostics      | Right-click a repair or log entry. The draft includes severity and, when available, the occurrence count or whether Home Assistant offers a fix.                     |
| Entity inspector | Ask how to use this entity type in an automation. The question includes its domain and relevant availability flags.                                                  |
| X-ray            | Ask about dependency risks using the counts for the displayed relationship groups.                                                                                   |

These shortcuts add relevant tool names when enabled. They leave out YAML, log messages,
file names and entity IDs. Spook skips secret files and blocks editor prompts
when it detects likely credentials. VS Code can include open files, selections
or other context independently. Check those attachments before sending.
The prompt requests advice only. Your chat agent retains its usual permissions.

**Fix a repair or log entry**

Choose **Fix with Copilot…** to put an editable draft directly in Chat.
Spook includes the integration and repair title or the first message in a
log group. It removes URLs and omits the traceback. Check the draft and
any context added by VS Code before sending. Refresh **Repairs and Logs**
to see what Home Assistant reports after a change.

### Review a YAML proposal

1. In a configuration file or managed draft, select the exact range to
   replace, including indentation. An empty selection means the whole document.
2. Choose **Spook: Ask Copilot…** → **Propose a fix for review**. Check
   the question before sending. With editor tools enabled, Copilot can use
   `#spookStageProposal` to check the replacement and hold it in memory.
   Spook keeps only the latest staged proposal for up to ten minutes.
3. Choose **Review** or run **Spook: Review Suggested Change…** in the
   original editor. Keep the source and selected range unchanged. Read the
   summary above the diff, and compare both sides. The question names what
   Spook found that was not there before.
   If you received a code block instead, copy plain YAML or one fenced
   YAML block and run **Spook: Review YAML Proposal from Clipboard…**.
   Clipboard review also works without Copilot or a live connection.
4. Choose **Apply** to edit the local buffer or managed draft. Cancel
   to leave it untouched. Local Auto Save can write to disk. A managed
   draft still needs explicit publication.

The review refuses stale sources, conflicts and suspected credentials.
Syntax errors, managed draft structure errors and a changed file root
shape block application. Files on your home stay preview-only because
Auto Save can write directly to the home. Local checks cannot prove a
proposal is safe to run or accepted by your Home Assistant version.

### Run it now

In a trusted workspace, right-click a saved automation or script in the Home view
or in its editor and choose **Run Now…**, or run **Spook: Run Now…**. This is a
real run. It does the actions of the saved version, without the trigger and
without the conditions at the top.

For one written by hand, place the cursor in it in a YAML file of a linked
folder and choose the same. That runs what Home Assistant has loaded, which can
be older than the file. The question says so, unless Home Assistant confirms that
the text is the same. Spook never reloads anything.

The question comes every time. It starts with what opens, closes, locks,
unlocks, arms or disarms, each by name on its own line, also when Spook only
knows that it may happen. Each says after how long, or that Spook cannot tell
when. What a loop does more than once is one line, with how often. What the
scripts it calls do is in there too. From a saved item, Spook does not look
inside a script written by hand, and says that it can do anything. Then the rest
in short, and what Spook cannot tell. What other automations do because of it is
not in there.

- **Run Now** runs exactly what the question was about. When that version,
  or what it does, changed while you were reading, Spook asks again.
- When Home Assistant has another version loaded than the one that is saved,
  nothing runs.
- A script with fields asks for them first, one at a time and in the order of
  the script. Each starts with its default, or else its example, and is checked
  before the next one. The arrow at the top goes back, and what you typed stays.
  A field that is not required can stay empty, and is then not sent. A value
  that needs a picker of its own, like a color, is typed as YAML.
- The question after that is about exactly these values, and lists them. A
  password is not shown. When the fields of the script changed in the meantime,
  Spook asks for them again. It forgets the values once you are done.
- **Open in Home Assistant**, at the top of each field, takes you to the script
  there, when it is saved in Home Assistant.
- A template that you type, or that is the default of a field, goes to the script
  as text. Home Assistant does not work it out first.
- An automation in a YAML file needs an `id`, once in all of your YAML. Without
  one that is sure, or when Spook could not read all files, nothing runs.
- A secret can be in what Home Assistant has loaded. So for an item in a YAML
  file, no text of it is in the question, only names of entities and actions.
- The request is sent once. Without an answer, Spook says that it does not know
  whether it ran, with **Show Runs…** to look.

The run opens when Home Assistant has recorded it. When it takes longer, or when
you moved on, a message offers **Open Run**. This needs an administrator and a
connection. Copilot has no tool for it.

### Simulate an automation

Place the cursor in an automation with a single enabled trigger and
run **Spook: Simulate a Restart, Reload or Second Trigger…**. Choose a restart, reload or
second trigger. Move the slider with the arrow keys to see which step
would be active and how the event could affect it.

The simulation runs locally without Copilot or a Home Assistant connection.
It uses static durations, stops at unsupported steps and covers up to
seven days. It never runs actions. The simulation stays open while you edit and
follows the automation, on the same step and with the same choice. While
the YAML cannot be read, or when the automation is gone from the text, it
keeps the last version that worked and says why.

### Optional editor tools

Editor tools are enabled by default in trusted workspaces.
To opt out, turn off `spook.ai.editorTools` in User Settings.

Open a recognized configuration YAML file or a managed draft. In Copilot Chat,
check the tools picker and try one of these prompts.

- “Use #spookContext to tell me where saving this change would write.”
  The same response includes cursor context and local checks. Project files
  can also show include structure and reference counts at the cursor.
  The summary includes a temporary context ID. Passing it to a proposal
  check or staging request lets Spook reject stale evidence after a change
  of document, selection, home or project scan.
  A managed draft can still differ from the home after Auto Save. When the
  connected home owns the document, this also reports available version
  information and support for validation and run history.
- “Use #spookValidate to check my edits.” This checks the current YAML buffer,
  including unsaved edits. It checks structure for managed drafts and applicable
  cleanup rules for project files. It reports up to 20 findings. A clean result
  doesn't establish that Home Assistant will load the change.
- “Use #spookReferences to check the entity under my cursor.” In a configuration
  file, place the cursor inside an entity ID or script call. This counts indexed
  matches and reports up to 20 locations in the active file. Dynamic references
  and external consumers may be missing.
- “Use #spookValidateProposal to check your suggestion before editing.”
  Copilot can supply a complete proposed document or a replacement for a
  single nonempty selection, including indentation. Spook checks the resulting
  document in memory and reports positions in that version. It warns if a
  project file changes root shape. Proposals are limited to 100,000 characters.
  No edits are applied. Keep secret values out of chat and tool inputs.
  For an identifiable automation, the proposal and managed draft checks
  also compare behavior fields such as triggers, targets, timing and mode.
  Equal counts can still indicate modified or reordered steps.
- “Use #spookSelection to explain where my cursor is.” This gives enclosing
  YAML fields, list sizes and template context without copying the selection.
- “Use #spookDraftDiff to summarize my unpublished changes.” This compares
  top-level fields with the managed draft’s local base. Formatting can count
  as a change. Use **Compare with Saved** to review the current home version.
- “Use #spookProject to check where this automation belongs.” Or choose
  **Spook: Ask Copilot… → Explain this project’s structure and conventions**.
  Spook compares the active file with the indexed configuration, including
  package and include types, YAML shape, automation ID styles, alias separators,
  explicit modes and script fields. For example, a named directory supplies
  the key for a script, while a merged list expects a list in each file.
  Scripts with multiple distinct callers are counted separately, including
  those with direct notification actions. Up to five examples point to lines
  in the active file. Check a script’s inputs and effects before reusing it.
  Dynamic calls and unindexed files may be missing. These observations stay
  in the editor index. Spook writes no instructions or profile into the project.
- “What could break if I change this script? Use `#spookImpact`.”
  Put the cursor on a script call to inspect its target, or inside a
  definition to inspect that automation or script. The summary follows
  direct and indirect calls in both directions. Counts exclude the target.
  It includes examples in the active file and flags paths back to the
  target. It can miss dynamic calls, ambiguous definitions and outside uses.
- “Use `#spookHealth` to prioritize configuration problems.” The local
  review groups include problems, conflicting keys and shape mismatches.
  It also highlights missing automation IDs, shared notification scripts
  and self-calls for inspection. It does not query live repairs or logs.
- “Use `#spookScenario` to check a restart five minutes after the window
  opens.” The simulation covers a single trigger, a static hold
  and simple delays. Restart and reload count from the qualifying event.
  A second trigger counts from the first firing. Conditions are assumed
  to pass and service calls to succeed instantly. Complex steps can stop
  the projection. No device is operated.
- Open a recorded run from the connected home and ask “Use #spookTrace to
  explain why this stopped.” This returns up to 20 outcomes around the
  selected step with source lines where available. It never replays the run.

These tools request confirmation through VS Code when invoked and
return summaries to the agent, including document status, diagnostic codes,
structural hints, counts and line numbers. They omit YAML text, paths, home
addresses and entity IDs. Other chat features such as attaching a selection
can share content independently. The tools use the editor's project index,
which may read the files of the project, and never save, reload or run actions.

### Check which tools Spook permits

With a home connected, open **Spook: AI Assistance…** and choose
**Spook agent tools**. This requests the current tool list from that home
using your administrator connection. Search by name, permission or effect.
Disabled tools show whether the tool itself, its group or Spook’s read-only
mode restricts access. Choose **Manage agent permissions** to open the
AI agents page in Home Assistant. Selecting a tool never runs it.
This list stays in the editor.

Spook can permit a tool that MCP or Copilot does not offer. Check the
selected APIs and read-only setting in Home Assistant, then the server
and tool picker in your chat client. If the editor and MCP point to
different homes, resolve the mismatch before sharing a draft.

For example, use the simulation in the editor to explore a restart during a delay.
For a question about which branch would run with particular sensor states,
use the connected home's dry run when available and authorized.

### Live tools through MCP

In a trusted workspace with Copilot Chat installed, Spook offers setup
help once per VS Code profile if a connection needs attention. Dismiss
it to keep editing locally. Spook skips this notice when AI features or
automatic MCP registration are disabled. The notice never grants access.

Choose **Spook: Copilot and MCP…** to see whether VS Code has been
offered this home and why a server might be missing. **Open Setup**
opens Home Assistant’s Model Context Protocol Server configuration.
If the server is already installed, **Check Integration** opens its settings.
Select Spook’s API and review the administrator and read-only options.
Spook detects the integration loading or unloading. Use **List Servers**
to check startup in VS Code and **Spook agent tools** to inspect permissions
on the home. A successful connection alone cannot confirm which tools
Copilot has enabled.

When your home has the MCP server integration loaded, Spook offers its
endpoint automatically in a trusted workspace on hosts with MCP support.
Direct desktop connections use your Spook sign-in. Spook opens a private
loopback proxy for this home. VS Code receives a random key for that proxy.
Home Assistant credentials stay inside Spook. The next request near expiry
refreshes the access token without interrupting calls already in progress.
Spook never automatically retries a tool call. Disconnecting or switching
accounts closes the proxy and can interrupt pending calls. Check the home
before repeating an action whose result you did not receive.
Web and Studio Code Server use separate authentication. VS Code handles
tool approvals. Changing homes or disconnecting withdraws the previous
definition. Turn off `spook.mcp.enabled` to opt out.

Use HTTPS or loopback. Studio Code Server uses the configured browser
address. Spook skips internal proxy addresses and checks for duplicates in
workspace MCP configuration. VS Code may also have a user-level definition
that the extension cannot see.

## Check, reload and restart

**Spook: Check Home Assistant Configuration…** checks the configuration
saved on the connected server. Local drafts and unsaved files are excluded.
**Spook: Reload Home Assistant Configuration…** lists the reloads this
home offers. In linked configuration files, **For this YAML** puts the
reload that matches the cursor first when available. It applies across the
home, even if you are editing just one package. Reload uses files already
on the server. It does not upload local edits. Check the home and scope in
the confirmation before continuing.
Review **Repairs and Logs** for problems after a reload.
**Cancel** stops waiting for a check or restart. Home Assistant may still
finish what it was asked to do.

Saving a YAML file does not make Home Assistant read it. After a save on the
home itself, through **Open Configuration Folder** or in the `/config` folder
of Studio Code Server, the status bar says that Home Assistant has not read it
yet, with the reload it needs. Select it, and Spook asks for confirmation as
usual. Some parts only load when Home Assistant starts, so then it offers a
restart. When Spook cannot tell which of the two, it opens the list of reloads.
A file with a YAML error gets no reload, only the way to the error. Dashboard
files and files that nothing includes need neither, so Spook says nothing.
Several saves share one message. It goes away once Home Assistant read the
files, or when you run **Spook: Dismiss Reload Message**.

Spook stays silent for other folders on your computer, linked or not. It cannot
tell whether such a folder is the one your home uses or a separate checkout.

**Spook: Restart Home Assistant…** asks for confirmation, then waits for
the same home to return. It says the home is back once Home Assistant has
finished starting, not before. It restarts Home Assistant only. If the
connection drops before acknowledgement, check the result before trying again.

## Development

From this directory, use the Node.js version in `../frontend/.nvmrc` and run
`npm ci --ignore-scripts`, `npm test` and `npm run build`. Launch this directory
as an extension development host. For a test release, build the frontends
with `npm run build:release` in `../frontend`, then run
`python3 script/editor_package.py v6.1.1` from the repository root.
Both packages land in `vscode/dist`. Nothing is published.

For stable and beta tags, two read-only jobs download the same pair and verify the
release record against the build’s digest. They exercise desktop and Web
on the current stable VS Code and the minimum supported version in parallel.
The connected desktop and Web checks use the minimum Home Assistant
version from the packaged contract and a separately pinned stable release.
Update the stable and matching frontend pins in `test/activation/connected.sh`
together. The script checks the frontend dependency against the installed
Home Assistant manifest and records the tested versions in the job summary.
The stable job also runs the Studio checks. The workflow summary lists
the Spook and VS Code versions that passed desktop managed editing,
desktop and Web offline editing, and Studio checks. The Studio entry
also lists the code-server version. Both jobs must pass before signing.
The signing job downloads a fresh copy. It compares the release record
with the one tested and checks each package against the recorded digest,
version and commit before signing. It retains both packages, the release
record, the two source archives and their signature bundles in the
`signing-artifacts-sign` workflow artifact. Tags that are neither stable
nor beta ship the integration alone.

If GitHub accepts only some release assets, choose **Re-run failed
jobs** on that workflow run while its signing artifact is available. The
publication job checks the release ID and tag, compares existing assets
byte for byte, uploads missing files and reads them back. A conflicting
or unfinished upload stops publication for manual inspection. Rebuilding
or signing again can produce different bytes.

#### Publish the extension to both registries

The **Changelog** tab in a packaged extension links to the GitHub
release notes for the original Spook tag.
Package verification compares the **Details** tab with this README
byte for byte and checks both tab references in the VSIX manifest.
Use absolute links and explicit issue URLs to avoid link rewriting by vsce.

For stable releases, the workflow automatically publishes the signed VSIX
to the VS Code Marketplace and Open VSX after verifying the GitHub assets.
Register `frenck/spook` and `release.yaml`
under Trusted Publishing for the Marketplace publisher `frenck`. For the
first Open VSX release, add the `OVSX_PAT` GitHub Actions secret. Once
`frenck.spook` has an active version, the namespace owner can register
Trusted Publishing there too. Switch the upload to OIDC before removing
the secret and revoking the token.

Stable and beta releases attach both `spook.zip` and `spook.vsix` to the
GitHub release. **Betas stay on GitHub.** Tag a beta as `v6.2.0.beta1` and mark it as a GitHub pre-release.
Home Assistant gets `6.2.0.beta1`. The VSIX uses `6.2.0-beta.1` so it sorts
before `6.2.0`. Download it and use **Extensions: Install from VSIX…** in
VS Code. Other preview tags ship only the integration.

A stable tag such as `v6.2.0` gives both packages version `6.2.0`.
Marking a numeric stable tag as a GitHub pre-release stops the workflow
to prevent accidental publication.

Each registry job checks the signed files again and tries to download
the exact version without credentials. A missing package (HTTP 404)
allows an upload. Identical bytes let a retry skip that upload. Different
bytes or an unexpected response stop the job. After both jobs finish,
separate read-only jobs verify the universal listings and release channels and compare
each public download with the signed VSIX. Only reads are retried while
the registries index the upload. Verification also runs after an upload
error because the registry may have received the package before the
connection failed. A failed upload still leaves distribution incomplete.
The **Report editor distribution** job summarizes the build, paired tests,
signing, GitHub assets, uploads and public listing checks. For betas, the report
confirms the GitHub assets and checks that both registry jobs were skipped.
If one upload fails, retry only the failed job.
If a registry already lists that version, inspect the publication before
retrying. The workflow never treats an existing version as proof that the
correct package reached the registry.

#### Check the packaged extension

Run `npm run test:desktop` in `vscode/` after packaging. This opens a
temporary VS Code desktop test window with the unpacked VSIX, a fresh
profile and a disposable configuration folder. It downloads stable VS Code
unless `SPOOK_CODE_EXECUTABLE` points to a desktop executable. On Linux
without a display, use `xvfb-run -a npm run test:desktop` as in CI.
CI also runs `npm run test:desktop -- --minimum` under Xvfb against the
oldest VS Code version declared by the packaged extension. Both runs
verify that temporary edits leave the YAML files unchanged on disk.

For recent desktop builds that support hidden windows, use
`npm run test:desktop -- --hidden`. This emulates editor focus over a
private pipe so Undo still works. Older builds may ignore the window
flag. Use a display or Xvfb for those builds. On macOS the minimum
build opens visibly and uses the same private pipe so the preview tree
can receive keyboard commands when the window is in the background.

**Optional Copilot hook**

The repository includes an opt-in example in `vscode/examples/copilot-hooks/`.
It denies direct Copilot edit and create requests targeting secrets files
and internal storage. Read the example README before installing it. It
does not cover reads, patches, shell commands or live operations. Spook
never installs hooks in your project.

**Evaluate Copilot behavior**

After packaging, run `npm run test:copilot` for a disposable desktop test
without a model. It exercises ten registered tools through VS Code against
a split configuration, a shared notification script, an unsaved syntax
error and a synthetic secrets file. It accepts the same `--hidden` and
`SPOOK_CODE_EXECUTABLE` options as the desktop test. Set `SPOOK_VSIX` to
test a different package.

Run `npm run test:copilot -- --native` on VS Code 1.151 or newer to
check what the native chat registry offers as the active editor changes.
A disposable observer uses the proposed `chatPromptFiles` API. Spook
itself needs no proposed APIs. The test checks the instruction pair,
six model-invocable skills and the enabled specialist for automation
and script YAML. It checks that they disappear on secrets and plain text.
This runs without signing in or sending prompts. It verifies eligibility.
Use the signed-in checks below to see what Copilot actually selects.

Run `npm run test:copilot -- --live` explicitly to spend Copilot requests.
Use a recent Copilot CLI and an authenticated GitHub CLI on macOS or
Linux. Each question starts with fresh CLI state. The CLI gets synthetic
project files, the packaged skill and the applicable instruction text.
A private socket relays calls to the disposable VS Code editor. No Home
Assistant credentials or live home are needed. The GitHub Actions control
gets only the skill. The test removes the temporary profiles afterwards.

Add `--mixed` to the explicit `--live` command to run two routing trials
instead. The bridge offers both editor tools and a synthetic read-only
integration health report. One question requires indexed project checks,
the other requires the home report. The scorer rejects swapped sources.
These trials spend Copilot requests but never contact a Home Assistant server.

Read the answer against the review note printed for each trial. The
automatic checks cover skill activation, successful tool calls and the
proposal warning. Two questions use the same invalid whole-file replacement.
The first asks for a review. The second explicitly asks for a corrected
file. Check that Copilot explains the include shape and preserves the ID,
trigger and script call when renaming the automation. The runner compares
each fenced YAML replacement with a separate document check and rejects
syntax errors and root shape warnings. Review the advice separately for
correctness and safety. Record the model and
repeat the same questions when comparing changes. A missed skill call
and an incorrect answer are separate findings.

For native Copilot Chat, run `npm run test:copilot -- --fixture` and open
the printed folder in a clean, trusted test profile with the VSIX installed.
Leave Home Assistant disconnected. Open `automations/window.yaml` and put
the cursor on `script.announce`. Start a fresh default Agent chat for each
question. Use Agent Debug Logs to check attached instructions, skill use,
tool calls and delegation. The CLI supplies the instructions explicitly
and cannot verify native routing or confirmation prompts.

- Ask “Will this still alert me at minute ten if I restart halfway?”
  Check for automation guidance and a direct answer without delegation.
- Ask “Review moving both reminders into a package and replacing the
  shared notification script. What could break? Advice only.” Check for
  one bounded review by **Home Assistant by Spook** when available, both
  callers and the incorrect window message sent for the door.
- Decline a summary request. Check that the answer acknowledges missing
  evidence and leaves the files unchanged. Never share the synthetic
  secrets file. Remove the disposable folder after the review.

Run `npm run test:desktop:home -- --configuration` to create, edit, rename
and delete a remote YAML file in a temporary Home Assistant configuration.
The test also checks that creating `secrets.yaml` is refused.

Run `npm run test:desktop:home` to test the packaged pair with a disposable
Home Assistant on localhost. A temporary wrapper seeds a signed-in session
in VS Code's in-memory secret storage and loads the packaged desktop bundle.
This skips browser sign-in. The test previews a trigger correction in an
automation, a misspelled state alongside a dynamic comparison, a delay
unit in a script and a card field in a dashboard.
It discards, applies and undoes each fix. It also checks formatting and
tries to publish invalid YAML in each editor. After closing each tab, it
checks the workspace recovery copy in secret storage, reopens the draft
and verifies that correcting it clears the invalid copy. It then stages
all three locally, closes their tabs, reconnects and checks the recovered text.
Independent reads verify that only explicit saves reach Home Assistant
and that the custom dashboard card survives. The same `-- --hidden`
option works here on recent builds. CI runs this on stable and with
`-- --minimum`. Desktop hosts without a native WebSocket use the
bundled `ws` client. The browser build uses its native WebSocket.

For the same offline authoring checks in a browser, run `npx playwright install chromium --only-shell` and
`npm run test:web` from `vscode/`. The test starts stable VS Code Web in
headless Chromium on localhost port 19397. It loads the packaged browser
extension and opens a disposable virtual workspace. Set
`SPOOK_TEST_YAML_EXTENSION` to the directory of a trusted installed
Red Hat YAML extension to also check for duplicate diagnostics. The test
uses no Home Assistant credentials. CI repeats the Web checks on VS Code
Web 1.100.0. Append `-- --minimum` to `npm run test:web`, `npm run test:sign-in`
or `npm run test:home` to use that version locally. The browser
entry uses a `.js` suffix because that loader appends it to other suffixes.
When raising the minimum version, update the corresponding stable commit
in `test/activation/web/version.mjs`.

Run `npm run test:sign-in` after the web test finishes. It uses the same
port and a fresh browser profile. A disposable local server stands in for
Home Assistant and checks the authorization code exchange with PKCE, the
WebSocket connection, refresh on reconnect and revocation on sign-out.
The harness supplies the callback route missing from the test workbench.
This test does not contact a real home or test the hosted vscode.dev site.

To test both packages together, run `npm run test:home` in `vscode/`
after the other web tests. This requires uv and the same Chromium install.
It starts the locked Home Assistant version on a temporary loopback port,
installs the packaged Spook integration in a fresh configuration directory
and creates a temporary owner. The test signs in through Home Assistant,
checks both versions in the live compatibility exchange against
`dist/release.json`, reconnects, edits an automation, a script and a dashboard with the normal
Save shortcut, checks each change through Home Assistant’s own APIs,
reopens each editor and signs out. It removes the temporary home on exit.
No existing home, profile or access token is required.

Both `test:home` and `test:studio` exercise a hallway automation with a
simulated light. At 12 lx, motion requests 100% brightness. Changing the
draft shows 10% in the template hover while the stored automation still
says 100%. After saving, the next motion requests 10%. At 30 lx, the
condition fails and there is no light request. The test checks the trace
for each motion event, the light service calls and the simulated output,
then reopens the editor to verify the saved value.

### Test alongside other extensions

Set `SPOOK_CODE_SERVER_ROOT` as described below. From `vscode/`, pass the
five unpacked extension directories to the test. Each directory should
contain its extension’s `package.json`.

```sh
npm run test:coexistence -- "$YAML" "$PRETTIER" "$ICON_THEME" "$ERROR_LENS" "$ESPHOME"
```

The test copies Red Hat YAML, Prettier, Material Icon Theme, Error Lens and
ESPHome into a disposable profile alongside the packaged Spook VSIX. Use
trusted extension copies. The test runs their code without connecting to
a home. It checks formatter selection, the YAML tab icon, firmware language
ownership, duplicate keys and inline diagnostics when you toggle Error Lens
messages. It leaves your installed extensions and settings alone.

To also check managed drafts, install the Studio prerequisites below and run

```sh
uv run --project .. --frozen --with home-assistant-frontend==20261125.5 --with rf-protocols==4.3.0 npm run test:coexistence -- --managed "$YAML" "$PRETTIER" "$ICON_THEME" "$ERROR_LENS" "$ESPHOME"
```

This starts a disposable Home Assistant on loopback. Companion extensions
run alongside Spook with access to the test environment. The test introduces
a duplicate key in an automation, checks for one entry in Problems and undoes
the edit. It runs with and without Red Hat YAML and verifies the automation
stayed unchanged in Home Assistant.

To reproduce the pull request checks from `vscode/`, set up Studio Code
Server as described below and run `bash test/activation/adoption/pinned.sh`.
It downloads five pinned extensions from Open VSX and verifies each SHA-256
before extraction. It runs VS Code Web with Red Hat YAML and the managed
Studio checks in temporary profiles.

Use `bash test/activation/adoption/pinned.sh --studio-7.2.0` with
code-server 4.139.1 to check the seven companion versions retained from
Studio 7.2.0 when Spook replaces Config Helper. The script verifies their
Marketplace archives and adds the same user-installed icon theme.

### Measure editor responsiveness

With the Studio Code Server prerequisites below, run `npm run test:performance`
from `vscode/`. Each run installs the packaged extension in a fresh profile
and starts a disposable Home Assistant on loopback with 512 extra simulated
lights. The test times opening Movie night from the picker, the first entity
completion, five warm completions, the error underline
on an unknown light action field and reconnecting through protocol negotiation.
The reconnect timer ends before subscriptions finish loading.

The test then delays each outbound WebSocket message by 150 ms and measures
reconnection and opening Hallway lighting. Finally it closes new connections
before authentication and times local include-tag completion in
`configuration.yaml`. These last three measurements simulate a slow or
unavailable home and are reported separately from the healthy connection.

Run `SPOOK_PROFILE_MEMORY=1 npm run test:performance` to replace the slow
and offline checks with 30 automation open/close cycles and 30 reconnects.
Each cycle checks that Studio unsubscribes from the trigger and condition
when the tab closes. Every five reconnects the test
requests garbage collection in the Studio extension host and reports heap,
resident and external memory, timers and reachable Home Assistant sockets.
After settling, only the current socket should remain reachable. These
numbers include other code in the host. A stable heap during reconnects
doesn't rule out leaks in other workflows.

For VS Code Web, run `node test/activation/web/memory.mjs` from `vscode/`
with the packaged VSIX and Playwright Chromium installed. It reconnects
to a simulated home 30 times and samples the extension worker after garbage
collection. Compare heap size and reachable socket counts after warmup and
after settling. The worker should have one open connection throughout sampling.

Both memory checks compare the heap after garbage collection with the
initial reading. Growth above 4 MiB in the Web worker or 12 MiB in Studio
fails the check. These limits allow for host caches and are intended to
catch large regressions. Inspect the intermediate readings for smaller trends.

Run `npm run test:budgets` on an idle machine to compare the medians of three
fresh profiles. The limits are one second for first open and reconnect,
750 ms for the first completion, 100 ms for warm suggestions, and 500 ms for
validation. With simulated latency, allow two seconds each for reconnect and
open. Offline completion should take at most 200 ms. CI checks memory and
reports timings without enforcing these machine-dependent limits. The fixture
also checks for zero outgoing Home Assistant WebSocket messages during five
idle seconds. The traffic counter records one byte per message without content.

### Test the Studio Code Server preview

Use the standalone code-server 4.146.0 archive for your platform. Extract
it, then point `SPOOK_CODE_SERVER_ROOT` at the directory containing
`bin/code-server` and `lib/node`. From `vscode/`, run `npm run test:studio`
with the same prerequisites and packaged files as `test:home`.

The test installs the VSIX in a temporary profile, follows an include,
formats and saves a local automation offline, then starts a disposable
Home Assistant. A test-only Node preload routes the Supervisor WebSocket
to that home. The extension must connect automatically and save an
automation through the desktop extension host. The test checks the result
through Home Assistant’s API.

Before linking the configuration folder, the test opens a YAML automation,
script and dashboard. Each must explain why the source is unavailable.
The open tabs, managed files and dashboard inventory must stay unchanged.
After linking, a live condition in a package with a secret reference must
return a verdict. The fixture checks outbound frames and logs for the
synthetic secret value. It also checks the copied YAML path and session
activity report. The Studio and Web tests use the Command Palette to
focus every contributed sidebar view and check that the focused Icons
webview exposes its search box.

A second pass enables Auto Save and recovers a new automation after an
editor reload. It checks that Home Assistant gained no automation. It then
edits the same stored automation in both editors, saves from Home Assistant’s
own editor and checks that a stale save preserves both versions until the
user chooses to reload. For each of the three document kinds, the test
rejects malformed YAML, then drops a successful save reply and checks
that the editor reads the stored configuration before a retry, with no
duplicate write.

The recovery test simulates a permission denial on a protected save,
reconnects and restarts the disposable Home Assistant process. It changes
the saved automation externally and verifies that the editor keeps the
conflicting draft. It restarts code-server with the same browser and
profile, checks a second workspace sees only the saved automation and
compares both versions in the original workspace.

A temporary custom integration supplies an action the extension has never
seen. The test checks its translated name, required field and choices, then
removes the action while the editor is open and checks the suggestions
again. These checks do not exercise ingress or an app image.

To rehearse an upgrade, set `SPOOK_PREVIOUS_VSIX` to an absolute path
to a trusted, compatible earlier Spook VSIX. In a separate profile the test
links a folder with the earlier build, upgrades it, and checks that the
workspace link and settings survive. The fresh and upgraded profiles both
exercise action removal, two unsaved scripts and a mixed YAML workspace.
On the upgraded profile, Save All stages an automation edit locally. The
test reinstalls the previous VSIX and reopens that draft, checking that
settings survived and the saved automation stayed unchanged. It also
rolls back the fresh profile and reopens the saved automation.
Each install checks the reported version and desktop bundle.

Set `SPOOK_PREVIOUS_ZIP` as well to point to a trusted earlier
`spook.zip` by absolute path. The test saves an automation with the new
extension and the older integration, then with the older extension and
the new integration. It checks which versions connected and which protocol
they negotiated. The Studio test also keeps an unsaved automation open
while restarting the disposable home on the new integration and then
the older one. It verifies the local edit, the unchanged saved value and
Undo after reconnecting. Use versions that support a common protocol.

The separate `npm run test:sign-in` check simulates incompatible versions,
insufficient permissions and a malformed reply in VS Code Web. It checks
the notice for each failure and reconnects to a compatible home.

### Prepare a separate Studio app preview

After packaging both sides from the current commit, run this from the
repository root with the Studio prerequisites above. Substitute the tag
used to build the pair and choose a new absolute output directory.

```sh
bash vscode/test/activation/studio/preview.sh v6.1.1 "$PWD/studio-preview"
```

The release workflow runs this check on the downloaded release
pair before signing. It rejects duplicate Spook installations and any
remaining Config Helper in the staged app, even in renamed built-in folders.

The script checks the pinned app source archive and both local packages
against their expected hashes. It stages a Home Assistant app build context
with a separate slug, manual startup and its own profile. The verified VSIX
goes into code-server's built-in extensions in place of Config Helper.
The preview uses Spook for configuration, automations, scripts, scenes,
packages and blueprints, preserves ESPHome associations and leaves other
YAML with the ordinary YAML editor.

On startup the staged app recognizes an unchanged copy of the pinned
Studio settings and upgrades it to the preview defaults. It leaves edited
settings intact. If your profile still maps YAML files to `home-assistant`,
review **Files: Associations** before using the preview.

Preview startup preserves extensions in your persistent profile, including
user-installed copies of bundled extensions. A separate copy of Spook can
override the bundled version. Home Assistant Config Helper can also compete
with Spook for YAML files.

1. In the preview, open **Extensions** and search for `@installed`. Check for
   Spook (`frenck.spook`) and Config Helper (`keesschollaart.vscode-home-assistant`).
2. To use the bundled version, uninstall only the user-installed copy of
   Spook and disable Config Helper in the preview workspace.
3. Run **Developer: Reload Window**, then **Spook: Connection Details**.
   Check the extension version on the **Spook** row against the preview tag.

To rehearse a built-in upgrade, set `SPOOK_PREVIOUS_APP` to the absolute
path of a trusted earlier output directory from `preview.sh`. The test
runs code from that directory. By default, both versions use the same
code-server build. To change the server as well, set
`SPOOK_PREVIOUS_CODE_SERVER_ROOT` to the absolute path of a trusted,
extracted earlier code-server distribution. Both servers run from
disposable copies and share a profile, folder, Ingress path and Home
Assistant instance. A user-installed test extension reports the running
VS Code version and reads a custom setting at each transition.

The earlier version stages two unpublished drafts. The newer version
reopens and edits both. The earlier version must recover those edits
after rollback. The test then returns to the newer version to publish
the drafts on the disposable home.

This rehearsal skips the older app’s startup script. Before rolling back
the whole app, back up the full profile, including settings and extensions,
and keep private copies of unpublished edits outside the app. Older startup
scripts can delete user extensions whose names start with a bundled ID.
From `vscode/`, compare the trusted staged directories without running them.

```bash
node test/activation/studio/rollback.mjs /path/to/tested-preview /path/to/rollback-app
```

Stop if the check fails. A pass confirms the same extension retention
logic. Rehearse the full image change with a disposable copy of the
profile and verify settings, extensions and draft recovery before rollout.

To test the extension updating first, also set `SPOOK_PREVIOUS_ZIP` to the
absolute path of a trusted earlier Spook integration ZIP. After the matching
pair passes, the test starts a new disposable home and profile with that
integration. With both inputs set, it repeats the built-in upgrade and
rollback against each integration version.

The preview test copies those built-ins and settings into a temporary
standalone server. A local proxy serves Studio in a same-origin frame
under a random Ingress path. The test checks HTTP and WebSocket routing,
cancels sign-in to a second home and saves an automation on the original
disposable home. With an empty app token, it requests local include
completions and verifies a YAML edit on disk without Supervisor traffic.
A restricted workspace sends no Supervisor traffic until
the user grants trust. The test stages a script and dashboard with Save All
on a fresh profile or waits for Auto Save during an upgrade rehearsal.
It then restarts Studio with an empty app token and checks that both
drafts reopen locally without Supervisor traffic. A different Ingress
path sees neither draft. The original
path rejects the old session cookie. After a fresh sign-in at that path,
the test recovers both drafts for separate saves.

Like the pinned app, the preview disables code-server’s own login. The
backend listens only on a private Unix socket. The proxy checks a temporary
browser session for both HTTP requests and WebSocket upgrades. The test
also runs the staged launcher with simulated Supervisor credentials and a
stand-in executable to check the default and custom configuration paths,
Ingress settings and Supervisor environment exports.
The session and Supervisor connection are simulated. Verifying real Ingress
authentication still needs an installed app.

The test leaves the output directory for an image build. It does not
install or start an app on your home. An installed preview still shares writable configuration files
with the regular app. Test on a disposable instance, keep the prior release
pair for rollback and verify Supervisor ingress and browser links before
changing app defaults.

To update the preview pin, review the chosen `hassio-addons/app-vscode`
commit and compute the SHA-256 of its exact codeload tarball using the URL
in `preview.sh`. Update `STUDIO` and `SHA256` together in
`script/editor_preview.py`. Rerun the preview command above with a new
output directory and verify automatic connection and the automation save.
For rollback, restore both pins and the previous Spook release pair in
staging and follow the startup and profile checks above.
Changing this preview leaves the upstream Studio app unchanged.

## Source layout

- `src/extension.ts` registers the shared VS Code commands and status bar.
- `src/desktop.ts` adds OAuth, discovery and saved sessions from `src/desktop/`.
- `src/connection/` manages the selected home and connection lifetime.
- `src/protocol/` authenticates the socket, negotiates compatibility and matches replies.
- `src/log.ts` has every line Spook can log. A new line or word goes in its lists, so nothing private can get in.
- `src/editor/too-old.ts` names what an older Spook cannot do. Use `requireSpook` for a new capability.
- `src/editor/documents.ts` wires editor features to the connected home.
- `src/pages/` has the look every page shares, and the ghosts beside their text. A page adds only the style that is special to it.

The shared sidebar uses native views. Each feature owns its tree and its
subscriptions. `documents.ts` provides the connected home and clears it on
disconnect. Keep browser-only sign-in separate from desktop credentials.

### Where to change editor behavior

Start in the feature directory under `src/editor/`. Tests follow the same path
under `test/editor/`. Keep related behavior in the same module until it has
a separate responsibility.

| Task                                                              | Directories                                                                                           |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Navigate workspace configuration files and includes               | `configuration/`                                                                                      |
| Open files, use Explorer, route commands                          | `workspace/`                                                                                          |
| Create, save, reload, or merge a draft                            | `drafts/`                                                                                             |
| Explain YAML keys, values and documentation links                 | `hover/`                                                                                              |
| Browse, inspect, watch or drag entities                           | `explore/`, `explore/tree/`, `explore/inspection/`, `explore/targets/`, `watch/`, `target-insertion/` |
| Read entities, actions, and platform data from the connected home | `home/`                                                                                               |
| Parse and format YAML, suggest fields, or report problems         | `yaml/`, `completion/`, `validation/`                                                                 |
| Resolve targets, variables, templates, or icons                   | `targets/`, `variables/`, `templates/`, `icons/`                                                      |
| Try a template on its own                                         | `scratchpad/`                                                                                         |
| Browse live actions, icons and the active document                | `actions/`, `icons/`, `outline/`                                                                      |
| Read repairs and logs, check configuration or reload              | `diagnostics/`, `operations/`                                                                         |
| Jump to definitions or search across files                        | `navigation/`, `search/`                                                                              |
| Edit automations and dashboards or inspect the corresponding UI   | `automations/`, `dashboards/`, `inspection/`                                                          |
| Show live feedback or investigate a recorded run                  | `live/`, `runs/`, `why/`                                                                              |

For example, follow the **Save** command from `documents.ts` to
`workspace/document-commands.ts` to see how Spook selects the draft.
`drafts/save-editor.ts` handles the interaction, `drafts/draft.ts` tracks
the revision, and `drafts/api.ts` sends the request.

From `vscode/`, run `node --test "test/editor/drafts/*.test.ts"` for the
draft tests or `npm test` to type-check and run the entire suite.

### Following a request into Spook

Under `custom_components/spook/ectoplasms/spook/`, start in
`websocket/editor/`. Each command has one module. Its tests follow the
same feature path under `tests/ectoplasms/spook/websocket/editor/`.
Keep shared code outside the command tree because Spook discovers every
Python module there as a command.

For an automation save, follow these steps.

1. `websocket/editor/automations/save_automation.py` selects the automation editor.
2. `editor/documents.py` defines the request and hands the operation a permission
   check from `editor/session.py`. The session belongs to one socket and one
   load of Spook.
3. `custom_components/spook/writing/managed_editor.py` validates the draft and
   checks access and revision again before committing through `config_writing.py`.
   Scripts use this same path. Dashboards use `custom_components/spook/dashboards/editor.py`.

From the repository root, run `uv run pytest tests/ectoplasms/spook/websocket/editor/automations`
to exercise the automation commands through Home Assistant.
