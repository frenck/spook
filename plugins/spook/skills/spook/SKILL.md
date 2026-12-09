---
name: spook
description: Knows Spook, the Home Assistant custom integration (domain spook) that finds ghosts (references to things that no longer exist, and leftovers nobody uses) and reports them as Repairs, and that adds over a hundred actions plus triggers, conditions and helpers. Use when Spook is installed and you manage Home Assistant from an agent (HA-MCP, Home Assistant's MCP server, the API), for example to call Spook actions like homeassistant.add_label_to_entity, repairs.list or light.set_brightness, to write automations with spook.* triggers and conditions such as spook.cron or spook.is_available, to read, explain, fix or ignore the repair issues Spook raised, or to write or change an automation, script, scene, template or dashboard, with its guide to writing those well for the Home Assistant of today, starting with whether an automation should be idempotent.
license: MIT
---

# Spook

Spook is a custom integration for Home Assistant. It does two things:

- **Finds ghosts.** It watches automations, scripts, dashboards, helpers, groups, scenes, the energy dashboard and more for references to entities, devices, areas, floors, labels, actions, triggers and conditions that do not exist. It also points out leftovers: empty areas and floors, unused labels and blueprints, orphaned statistics. Every finding is an issue in Repairs, under the `spook` domain.
- **Adds the tools Home Assistant leaves out.** Actions, automation triggers and conditions, and a few helpers (attribute as sensor, calibration, count, inverse, read-only copy, recurring task, time in state).

Reach for this skill when Spook is installed and the job is cleaning up a Home Assistant instance, managing its registries (areas, floors, labels, categories, entity IDs) from an agent, or writing automations that need something core does not offer.

Not sure Spook is there? Its actions only exist when it is: look for `spook.boo` or `repairs.list` among the actions, or a `spook` config entry.

## Actions

Call them like any core action: `domain.action`, fields under `data`, entities under `target`.

- Most of them live on the domain they act on, not on `spook`. `homeassistant.add_label_to_entity`, `homeassistant.create_area`, `repairs.list`, `light.set_brightness`, `input_select.random`. The UI marks them with a 👻 after the name.
- One on another domain only exists while that integration is loaded. No `light` integration, no `light.set_brightness`.
- Registry actions (create, delete, rename, labels, aliases, areas, floors, categories, entity IDs) need an admin user. So do `repairs.list`, `repairs.ignore_all` and `repairs.unignore_all`.
- Some hand back a response. A few only answer, like `repairs.list` and `homeassistant.list_orphaned_database_entities`, and fail when called without asking for it; others answer on request, like `calendar.delete_event`. The reference says which, per action. Ask with `response_variable` in YAML, `return_response` over the API.
- An ID that does not exist is usually an error, and the error names what is missing. Not always: `group.remove_members`, for one, accepts a member that is already gone, on purpose. Follow each action's reference rather than assume.
- Home Assistant's own MCP server offers the Assist tools and exposed scripts, not every action. To reach a Spook action from there, wrap it in a script and expose that.
- From Home Assistant 2026.11, Spook also brings its own tools, as an API of its own (`spook`, shown as "Spook") for conversation agents and Home Assistant's MCP server. Somebody has to select it there, next to Home Assistant's administrator API (`homeassistant`); the MCP server also serves it at `/api/mcp/spook`. When they are there, prefer them over calling actions by hand. `spook__check_draft` checks a draft automation, script, scene or dashboard card without saving it: for ghosts, and for steps that fail every time, settings that do nothing, and what Home Assistant removed, deprecated or renamed. `spook__best_practices` has the best practices for writing automations, scripts, scenes, templates and dashboards for the Home Assistant of today, by topic, `spook__format_template` formats every template you write or change in one readable house style without changing what it renders, and `spook__migration_check` holds everything saved to the rules that say something is wrong. It leaves the advice out unless you ask for it, with the family `advice` or one rule by name, and it never gives advice on what a blueprint made: that is for the author of the blueprint. `spook__save_config` saves an automation, script or scene through Home Assistant's own editor code, with the checks of `spook__check_draft` built in: a ghost stops the save, and what the linter finds comes back without stopping it. It says whether it loaded, and returns what was there before, so saving that back undoes it. `spook__delete_config` deletes one after showing what uses it, and returns what it deleted. `spook__diagnose_automation` gives a verdict on an automation that does not do what it should, and `spook__test_condition` and `spook__test_trigger` try a condition or trigger without running anything. Before renaming an entity ID, device, area, floor or label, `spook__rename_impact` tells what follows and what breaks. The tools, by what they are about:
  - Ghosts and repairs: `spook__overview`, `spook__list_ghosts`, `spook__explain_ghost`, `spook__ignore_ghost`, `spook__unignore_ghost`, `spook__fix_ghost`, `spook__find_usages`, `spook__replace_reference`, `spook__remove_reference` and `spook__dashboard_problems`.
  - Checking and writing: `spook__check_draft`, `spook__migration_check`, `spook__best_practices`, `spook__format_template`, `spook__list_features`, `spook__search_catalog`, `spook__catalog_detail`, `spook__save_config` and `spook__delete_config`.
  - Your home: `spook__manifest`, `spook__xray_overview`, `spook__xray_neighbours`, `spook__xray_path`, `spook__xray_between`, `spook__xray_weak_links`, `spook__xray_impact`, `spook__automation_reach`, `spook__xray_single_points`, `spook__xray_power_now`, `spook__xray_energy_today`, `spook__xray_always_on`, `spook__health`, `spook__describe`, `spook__search`, `spook__list_devices_and_entities`, `spook__timeline`, `spook__why`, `spook__why_not`, `spook__rename_impact` and `spook__next_steps`.
  - Integrations, devices and entity settings: `spook__remove_config_entry`, `spook__remove_device` and `spook__update_entity_settings`.
  - Automations and scripts: `spook__diagnose_automation`, `spook__automation_runs`, `spook__test_condition`, `spook__test_trigger`, `spook__schedule_script_run`, `spook__list_scheduled_script_runs` and `spook__cancel_scheduled_script_run`.
  - Helpers: `spook__list_helpers`, `spook__suggest_helper`, `spook__helper_candidates`, `spook__create_helper`, `spook__update_helper`, `spook__delete_helper` and `spook__set_timer_remaining`.
  - Dashboards: `spook__list_dashboards`, `spook__get_dashboard`, `spook__save_card`, `spook__save_view` and `spook__list_resources`.
  - Energy: `spook__energy_validate`, `spook__energy_gaps`, `spook__create_energy_sensor`, `spook__add_to_energy` and `spook__energy_setup`.
  - Updates and backups: `spook__list_updates`, `spook__release_notes`, `spook__install_update`, `spook__skip_update`, `spook__list_backups` and `spook__create_backup`.
  - Home Assistant's Marketplace: `spook__marketplace_search`, `spook__marketplace_info`, `spook__marketplace_installed`, `spook__marketplace_warnings`, `spook__marketplace_install`, `spook__marketplace_set_version`, `spook__marketplace_uninstall` and `spook__marketplace_add_repository`.
  - Apps (formerly add-ons): `spook__app_search`, `spook__app_info`, `spook__app_stats`, `spook__app_install`, `spook__app_uninstall`, `spook__app_set_options` and `spook__app_set_settings`.
  - People, users and zones: `spook__whoami`, `spook__list_people`, `spook__list_users`, `spook__list_sessions`, `spook__sign_out`, `spook__list_zones`, `spook__create_zone` and `spook__update_zone`.
  - Voice: `spook__list_pipelines`, `spook__pipeline_runs`, `spook__test_sentence`, `spook__exposure_audit`, `spook__set_exposure`, `spook__assistant_setup_check` and `spook__announce`.
  - To-do lists: `spook__add_todo_items`, `spook__copy_todo_items`, `spook__set_todo_items_status` and `spook__shift_todo_due`.
  - Diagnostics and the database: `spook__get_diagnostics`, `spook__database_usage` and `spook__statistics_problems`.
  - Home Assistant Labs: `spook__list_preview_features` and `spook__set_preview_feature`.
  - Ideas and notes: `spook__list_ideas`, `spook__start_idea`, `spook__ignore_idea`, `spook__unignore_idea`, `spook__notes`, `spook__add_note` and `spook__delete_note`.
  - Sidebar and browser tab: `spook__list_sidebar`, `spook__update_sidebar_item`, `spook__create_sidebar_shortcut`, `spook__update_sidebar_shortcut`, `spook__delete_sidebar_shortcut`, `spook__get_browser_tab` and `spook__set_browser_tab`.
- Through an MCP endpoint that serves several APIs at once, the tools keep their names: Home Assistant only puts the API's name in front of a tool whose name another API uses too, and no other API has a `spook__` tool.

Every action, with its fields: [references/actions.md](references/actions.md).

## Triggers and conditions

They use the new-style syntax, with `spook.<name>` as the platform, options under `options:` and the target under `target:`.

```yaml
triggers:
  - trigger: spook.cron
    options:
      schedule: "0 7 * * 1-5"
conditions:
  - condition: spook.is_available
    target:
      entity_id: media_player.bathroom
  - condition: spook.cooldown
    options:
      duration: "00:30:00"
actions:
  - action: media_player.play_media
    # ...
```

Some take other triggers or conditions as options, like `spook.all_of`, `spook.sequence`, `spook.debounce` and `spook.condition_met`. Those nest in the same shape as the automation they sit in.

Every trigger and condition, with its options: [references/triggers.md](references/triggers.md) and [references/conditions.md](references/conditions.md).

## Helpers

Spook ships helpers of its own, each an integration: calibration, inverse, time in state, read-only copy, attribute as sensor, count and recurring task. Make one under Settings > Devices & services > Helpers. Every helper, with its options: [references/helpers.md](references/helpers.md).

## Writing for Home Assistant

Before writing or changing an automation, script, scene, template or dashboard, read [references/guide.md](references/guide.md). It opens with the first decision for any automation: idempotent, or an event. Then it has a page per topic, from triggers, conditions and waits to templates, dashboards and what is outdated. Each line says what to write, what not to, why, and the page of Home Assistant's documentation that says so.

Using a custom dashboard card, like Mushroom, Bubble Card, button-card, card-mod or apexcharts-card? The guide has a page per popular card, listed under Custom cards: what it is for, what Home Assistant does without it, its card types and the options that matter, examples, and what changed between versions. Each is checked against the card's current version, and says so.

It is the guide `spook__best_practices` serves, word for word. With Spook's tools at hand, ask that instead: it answers for the version of Spook that is installed. Where a line names a rule, `spook__check_draft` holds a draft to it, so the guide and the check never disagree. One exception: a draft made from a blueprint is only the inputs of that blueprint, so there the check looks for ghosts and holds nothing to the rules.

## Repairs

Spook raises issues under the `spook` domain. The issue ID starts with the kind of repair, followed by what it was found in.

- **Unknown references** (`*_unknown_*`): something points at a thing Home Assistant does not know. Usually it was renamed or removed. Find what it became and fix the reference, rather than deleting the automation that holds it.
- **Leftovers** (`empty_areas`, `empty_floors`, `unused_labels`, `unused_blueprints`, `orphaned_statistics`): nothing uses them. Could be a plan, could be junk. Ask before removing.
- **Fixable** repairs offer a fix in the Repairs dashboard: remove, keep and stop telling me, or fix it myself. Most of the ones that remove something look again first, and leave alone what came back.

Reading them: `repairs.list` with `domain: spook` hands back the open issues with `issue_id`, `title`, `severity`, `is_fixable`, `learn_more_url` and `ignored`. Add `include_ignored: true` to see ignored ones too.

Ignoring is per finding, not per place. Ignoring "unknown entity in automation X" silences that entity in that automation. A new unknown entity in the same automation raises a new issue. That is on purpose: one shrug should not hide the next real break.

Your own issues, with `repairs.create` and `repairs.remove`:

- `repairs.create` stores the `issue_id` with a `user_` prefix, and files it under `spook` whatever `domain` you gave.
- `repairs.list` shows that prefixed ID. Drop one `user_` before handing it to `repairs.remove` or `repairs.create`.
- Created issues are gone after a restart unless `persistent: true`.

Every kind of repair, what it means and where it is documented: [references/repairs.md](references/repairs.md).

## Rules

1. **Do not rename entity IDs to make a repair go away.** Entity IDs are what automations and dashboards hold on to. Fix the reference, or ask.
2. **Leave alone what you did not create.** Labels, areas and automations are somebody's setup.
3. **Check before you remove.** A leftover today can be next week's plan, and orphaned statistics are history that does not come back.
4. **Read the reference, do not guess field names.** The references are generated from Spook's own definitions.

Full documentation: https://spook.boo
