"""Move Spook's modules into packages, and every reference to them along.

`custom_components/spook/` used to keep everything in one flat folder. The
modules moved into packages by what they are about, with their tests.
`MOVES` below is the list of what went where. It stays, so a branch from
before the move can catch up, and grows when a module moves again.

    uv run python script/move_modules.py mv        # git mv what is listed
    uv run python script/move_modules.py rewrite   # fix every reference
    uv run python script/move_modules.py check     # list what still points
                                                   # at an old name

Run `rewrite` again on any branch after it rebased over a move: it only
turns old names into new ones, so running it twice changes nothing.

What `rewrite` touches:

- Imports, relative and absolute. Relative stays relative, at the depth of
  where the file lives now. A module imported by its own name keeps that
  name (`from .voice import tools as voice_tools`), so no code below the
  imports changes.
- Dotted names in Python strings, like `patch("custom_components.spook.x.y")`.
- Paths and dotted names in other text: workflows, the frontend, Markdown,
  YAML.

`script/reader_differential.py` is left alone: it names the readers by their
old and their new name on purpose, to compare a version from before a move
with one from after.
"""

from __future__ import annotations

import argparse
import ast
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import cache
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).parents[1]
SPOOK = "custom_components.spook"

# What moved where, old dotted name to new dotted name. A module is matched
# by its exact name only: `xray` became `xray.model`, and `xray.links` is
# not something that was in `xray.py`.
MOVES: dict[str, str] = {
    # Spook editor sessions and commands.
    "custom_components.spook.ectoplasms.spook.editor": "custom_components.spook.ectoplasms.spook.editor.session",
    "custom_components.spook.ectoplasms.spook.inspection": "custom_components.spook.ectoplasms.spook.editor.inspection",
    "tests.ectoplasms.spook.test_editor": "tests.ectoplasms.spook.websocket.editor.test_compatibility_access",
    "custom_components.spook.ectoplasms.spook.websocket.editor_compatibility": "custom_components.spook.ectoplasms.spook.websocket.editor.compatibility",
    "custom_components.spook.ectoplasms.spook.websocket.editor_open_automation": "custom_components.spook.ectoplasms.spook.websocket.editor.automations.open_automation",
    "custom_components.spook.ectoplasms.spook.websocket.editor_create_automation": "custom_components.spook.ectoplasms.spook.websocket.editor.automations.create_automation",
    "custom_components.spook.ectoplasms.spook.websocket.editor_save_automation": "custom_components.spook.ectoplasms.spook.websocket.editor.automations.save_automation",
    "custom_components.spook.ectoplasms.spook.websocket.editor_delete_automation": "custom_components.spook.ectoplasms.spook.websocket.editor.automations.delete_automation",
    "custom_components.spook.ectoplasms.spook.websocket.editor_open_script": "custom_components.spook.ectoplasms.spook.websocket.editor.scripts.open_script",
    "custom_components.spook.ectoplasms.spook.websocket.editor_create_script": "custom_components.spook.ectoplasms.spook.websocket.editor.scripts.create_script",
    "custom_components.spook.ectoplasms.spook.websocket.editor_save_script": "custom_components.spook.ectoplasms.spook.websocket.editor.scripts.save_script",
    "custom_components.spook.ectoplasms.spook.websocket.editor_delete_script": "custom_components.spook.ectoplasms.spook.websocket.editor.scripts.delete_script",
    "custom_components.spook.ectoplasms.spook.websocket.editor_open_dashboard": "custom_components.spook.ectoplasms.spook.websocket.editor.dashboards.open_dashboard",
    "custom_components.spook.ectoplasms.spook.websocket.editor_create_dashboard": "custom_components.spook.ectoplasms.spook.websocket.editor.dashboards.create_dashboard",
    "custom_components.spook.ectoplasms.spook.websocket.editor_save_dashboard": "custom_components.spook.ectoplasms.spook.websocket.editor.dashboards.save_dashboard",
    "custom_components.spook.ectoplasms.spook.websocket.editor_rename_dashboard": "custom_components.spook.ectoplasms.spook.websocket.editor.dashboards.rename_dashboard",
    "custom_components.spook.ectoplasms.spook.websocket.editor_delete_dashboard": "custom_components.spook.ectoplasms.spook.websocket.editor.dashboards.delete_dashboard",
    "custom_components.spook.ectoplasms.spook.websocket.editor_files": "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.files",
    "custom_components.spook.ectoplasms.spook.websocket.editor_search": "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.search",
    "custom_components.spook.ectoplasms.spook.websocket.editor_audit": "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.audit",
    "custom_components.spook.ectoplasms.spook.websocket.editor_validate": "custom_components.spook.ectoplasms.spook.websocket.editor.workspace.validate",
    "custom_components.spook.ectoplasms.spook.websocket.editor_action_schema": "custom_components.spook.ectoplasms.spook.websocket.editor.catalog.action_schema",
    "custom_components.spook.ectoplasms.spook.websocket.editor_platform_schema": "custom_components.spook.ectoplasms.spook.websocket.editor.catalog.platform_schema",
    "custom_components.spook.ectoplasms.spook.websocket.editor_structure": "custom_components.spook.ectoplasms.spook.websocket.editor.catalog.structure",
    "custom_components.spook.ectoplasms.spook.websocket.editor_target_registry": "custom_components.spook.ectoplasms.spook.websocket.editor.catalog.target_registry",
    "custom_components.spook.ectoplasms.spook.websocket.editor_template_functions": "custom_components.spook.ectoplasms.spook.websocket.editor.catalog.template_functions",
    "custom_components.spook.ectoplasms.spook.websocket.editor_icon_provider": "custom_components.spook.ectoplasms.spook.websocket.editor.icons.icon_provider",
    "custom_components.spook.ectoplasms.spook.websocket.editor_icon_response": "custom_components.spook.ectoplasms.spook.websocket.editor.icons.icon_response",
    "custom_components.spook.ectoplasms.spook.websocket.editor_icons": "custom_components.spook.ectoplasms.spook.websocket.editor.icons.icons",
    "custom_components.spook.ectoplasms.spook.websocket.editor_mdi_paths": "custom_components.spook.ectoplasms.spook.websocket.editor.icons.mdi_paths",
    "custom_components.spook.ectoplasms.spook.websocket.editor_inspect": "custom_components.spook.ectoplasms.spook.websocket.editor.inspection.inspect",
    "custom_components.spook.ectoplasms.spook.websocket.editor_point": "custom_components.spook.ectoplasms.spook.websocket.editor.inspection.point",
    "custom_components.spook.ectoplasms.spook.websocket.editor_preview_card": "custom_components.spook.ectoplasms.spook.websocket.editor.inspection.preview_card",
    "custom_components.spook.ectoplasms.spook.websocket.editor_entity_runs": "custom_components.spook.ectoplasms.spook.websocket.editor.runs.entity_runs",
    "custom_components.spook.ectoplasms.spook.websocket.editor_linked_runs": "custom_components.spook.ectoplasms.spook.websocket.editor.runs.linked_runs",
    "tests.ectoplasms.spook.websocket.test_editor_compatibility": "tests.ectoplasms.spook.websocket.editor.test_compatibility",
    "tests.ectoplasms.spook.websocket.test_editor_delete_automation": "tests.ectoplasms.spook.websocket.editor.automations.test_delete_automation",
    "tests.ectoplasms.spook.websocket.test_editor_create_dashboard": "tests.ectoplasms.spook.websocket.editor.dashboards.test_create_dashboard",
    "tests.ectoplasms.spook.websocket.test_editor_rename_dashboard": "tests.ectoplasms.spook.websocket.editor.dashboards.test_rename_dashboard",
    "tests.ectoplasms.spook.websocket.test_editor_inspect": "tests.ectoplasms.spook.websocket.editor.inspection.test_inspect",
    # Assist pipelines.
    "custom_components.spook.assistant_setup": "custom_components.spook.assist.assistant_setup",
    "custom_components.spook.pipeline_writing": "custom_components.spook.assist.pipeline_writing",
    "custom_components.spook.voice_tools": "custom_components.spook.assist.tools",
    "tests.test_voice_tools": "tests.assist.test_tools",
    # ai/
    "custom_components.spook.conversation_agent_changes": "custom_components.spook.ai.conversation_agent_changes",
    "custom_components.spook.conversation_agents": "custom_components.spook.ai.conversation_agents",
    # base/
    "custom_components.spook.configuration_cache": "custom_components.spook.base.configuration_cache",
    "custom_components.spook.core_compat": "custom_components.spook.base.core_compat",
    "custom_components.spook.customize_reloads": "custom_components.spook.base.customize_reloads",
    "custom_components.spook.errors": "custom_components.spook.base.errors",
    "custom_components.spook.integration_linking": "custom_components.spook.base.integration_linking",
    "custom_components.spook.listeners": "custom_components.spook.base.listeners",
    "custom_components.spook.settings": "custom_components.spook.base.settings",
    "custom_components.spook.setup_helpers": "custom_components.spook.base.setup_helpers",
    "custom_components.spook.websocket": "custom_components.spook.base.websocket",
    # controls/
    "custom_components.spook.condition_watching": "custom_components.spook.controls.condition_watching",
    "custom_components.spook.cycling": "custom_components.spook.controls.cycling",
    "custom_components.spook.entity_settings": "custom_components.spook.controls.entity_settings",
    "custom_components.spook.fading": "custom_components.spook.controls.fading",
    "custom_components.spook.holding": "custom_components.spook.controls.holding",
    "custom_components.spook.setpoints": "custom_components.spook.controls.setpoints",
    "custom_components.spook.target_watching": "custom_components.spook.controls.target_watching",
    "custom_components.spook.targets": "custom_components.spook.controls.targets",
    "custom_components.spook.temperature_targets": "custom_components.spook.controls.temperature_targets",
    "custom_components.spook.timed_states": "custom_components.spook.controls.timed_states",
    "custom_components.spook.trigger_nesting": "custom_components.spook.controls.trigger_nesting",
    # dashboards/
    "custom_components.spook.dashboard_cards": "custom_components.spook.dashboards.cards",
    "custom_components.spook.dashboard_extraction": "custom_components.spook.dashboards.extraction",
    "custom_components.spook.dashboard_layout": "custom_components.spook.dashboards.layout",
    "custom_components.spook.dashboard_lifecycle": "custom_components.spook.dashboards.lifecycle",
    "custom_components.spook.dashboard_names": "custom_components.spook.dashboards.names",
    "custom_components.spook.dashboard_resources": "custom_components.spook.dashboards.resources",
    "custom_components.spook.dashboard_tools": "custom_components.spook.dashboards.tools",
    "custom_components.spook.dashboard_writing": "custom_components.spook.dashboards.writing",
    "custom_components.spook.resource_changes": "custom_components.spook.dashboards.resource_changes",
    "custom_components.spook.resource_usage": "custom_components.spook.dashboards.resource_usage",
    # energy_dashboard/
    "custom_components.spook.energy_checks": "custom_components.spook.energy_dashboard.checks",
    "custom_components.spook.energy_device_gaps": "custom_components.spook.energy_dashboard.device_gaps",
    "custom_components.spook.energy_devices": "custom_components.spook.energy_dashboard.devices",
    "custom_components.spook.energy_findings": "custom_components.spook.energy_dashboard.findings",
    "custom_components.spook.energy_planning": "custom_components.spook.energy_dashboard.planning",
    "custom_components.spook.energy_preferences": "custom_components.spook.energy_dashboard.preferences",
    "custom_components.spook.energy_report": "custom_components.spook.energy_dashboard.report",
    "custom_components.spook.energy_tools": "custom_components.spook.energy_dashboard.tools",
    # frontend/
    "custom_components.spook.browser_tab": "custom_components.spook.frontend.browser_tab",
    "custom_components.spook.dashboard_bundle": "custom_components.spook.frontend.dashboard_bundle",
    "custom_components.spook.panel": "custom_components.spook.frontend.panel",
    "custom_components.spook.sidebar_items": "custom_components.spook.frontend.sidebar_items",
    "custom_components.spook.sidebar_shortcuts": "custom_components.spook.frontend.sidebar_shortcuts",
    "custom_components.spook.sidebar_tools": "custom_components.spook.frontend.sidebar_tools",
    "custom_components.spook.star_ask": "custom_components.spook.frontend.star_ask",
    "custom_components.spook.static_files": "custom_components.spook.frontend.static_files",
    # house/
    "custom_components.spook.house_diagnostics": "custom_components.spook.house.integration_diagnostics",
    "custom_components.spook.house_matching": "custom_components.spook.house.matching",
    "custom_components.spook.house_tools": "custom_components.spook.house.tools",
    "custom_components.spook.inventory": "custom_components.spook.house.inventory",
    "custom_components.spook.maintenance_counters": "custom_components.spook.house.maintenance_counters",
    "custom_components.spook.network_devices": "custom_components.spook.house.network_devices",
    "custom_components.spook.network_sources": "custom_components.spook.house.network_sources",
    "custom_components.spook.next_steps": "custom_components.spook.house.next_steps",
    "custom_components.spook.note_tools": "custom_components.spook.house.note_tools",
    "custom_components.spook.notes": "custom_components.spook.house.notes",
    "custom_components.spook.place_ordering": "custom_components.spook.house.place_ordering",
    "custom_components.spook.thing_tools": "custom_components.spook.house.things",
    # icons/
    "custom_components.spook.icon_checking": "custom_components.spook.icons.checking",
    "custom_components.spook.icon_cleaning": "custom_components.spook.icons.cleaning",
    "custom_components.spook.icon_composing": "custom_components.spook.icons.composing",
    "custom_components.spook.icon_drawing": "custom_components.spook.icons.drawing",
    "custom_components.spook.icon_search": "custom_components.spook.icons.search",
    "custom_components.spook.icon_uploads": "custom_components.spook.icons.uploads",
    "custom_components.spook.icon_usage": "custom_components.spook.icons.usage",
    "custom_components.spook.iconify": "custom_components.spook.icons.iconify",
    "custom_components.spook.iconify_words": "custom_components.spook.icons.iconify_words",
    "custom_components.spook.local_icon_writing": "custom_components.spook.icons.local_icon_writing",
    "custom_components.spook.local_icons": "custom_components.spook.icons.local_icons",
    "custom_components.spook.picture_tracing": "custom_components.spook.icons.picture_tracing",
    "custom_components.spook.service_icons": "custom_components.spook.icons.service_icons",
    # ideas/
    "custom_components.spook.device_kinds": "custom_components.spook.ideas.device_kinds",
    "custom_components.spook.house_ideas": "custom_components.spook.ideas.house_ideas",
    "custom_components.spook.idea_catalogue": "custom_components.spook.ideas.finding",
    "custom_components.spook.idea_looks": "custom_components.spook.ideas.looks",
    "custom_components.spook.idea_overlap": "custom_components.spook.ideas.overlap",
    "custom_components.spook.idea_tools": "custom_components.spook.ideas.tools",
    "custom_components.spook.notification_scripts": "custom_components.spook.ideas.notification_scripts",
    # issues/
    "custom_components.spook.dismissals": "custom_components.spook.issues.dismissals",
    "custom_components.spook.exclusions": "custom_components.spook.issues.exclusions",
    "custom_components.spook.issue_ignoring": "custom_components.spook.issues.ignoring",
    "custom_components.spook.issue_tools": "custom_components.spook.issues.tools",
    "custom_components.spook.repair_documentation": "custom_components.spook.issues.documentation",
    "custom_components.spook.state_change_wakes": "custom_components.spook.issues.state_change_wakes",
    # llm_tools/
    "custom_components.spook.cloud_tools": "custom_components.spook.llm_tools.cloud",
    "custom_components.spook.config_entry_tools": "custom_components.spook.llm_tools.config_entries",
    "custom_components.spook.listen_tools": "custom_components.spook.llm_tools.listening",
    "custom_components.spook.llm_api": "custom_components.spook.llm_tools.api",
    "custom_components.spook.llm_api_selection": "custom_components.spook.llm_tools.api_selection",
    "custom_components.spook.llm_tools": "custom_components.spook.llm_tools.base",
    "custom_components.spook.marketplace_tools": "custom_components.spook.llm_tools.marketplace",
    "custom_components.spook.people_tools": "custom_components.spook.llm_tools.people",
    "custom_components.spook.zone_tools": "custom_components.spook.llm_tools.zones",
    # recorder_database/
    "custom_components.spook.house_recorder": "custom_components.spook.recorder_database.database",
    "custom_components.spook.recorder_questions": "custom_components.spook.recorder_database.questions",
    "custom_components.spook.statistics_explaining": "custom_components.spook.recorder_database.statistics_explaining",
    "custom_components.spook.statistics_fixing": "custom_components.spook.recorder_database.statistics_fixing",
    "custom_components.spook.statistics_sources": "custom_components.spook.recorder_database.statistics_sources",
    # references/
    "custom_components.spook.action_extraction": "custom_components.spook.references.action_extraction",
    "custom_components.spook.attribute_checking": "custom_components.spook.references.attribute_checking",
    "custom_components.spook.attribute_value_checking": "custom_components.spook.references.attribute_value_checking",
    "custom_components.spook.custom_integration_usage": "custom_components.spook.references.custom_integration_usage",
    "custom_components.spook.device_references": "custom_components.spook.references.devices",
    "custom_components.spook.entity_filtering": "custom_components.spook.references.entity_filtering",
    "custom_components.spook.entity_renames": "custom_components.spook.references.entity_renames",
    "custom_components.spook.entity_suggestions": "custom_components.spook.references.entity_suggestions",
    "custom_components.spook.platform_validation": "custom_components.spook.references.platform_validation",
    "custom_components.spook.reference_extraction": "custom_components.spook.references.extraction",
    "custom_components.spook.registry_usage": "custom_components.spook.references.registry_usage",
    "custom_components.spook.removal_evidence": "custom_components.spook.references.removal_evidence",
    "custom_components.spook.state_checking": "custom_components.spook.references.state_checking",
    "custom_components.spook.trigger_ids": "custom_components.spook.references.trigger_ids",
    "custom_components.spook.user_references": "custom_components.spook.references.users",
    # runs/
    "custom_components.spook.automation_run_tools": "custom_components.spook.runs.automation_run_tools",
    "custom_components.spook.automation_runs": "custom_components.spook.runs.automation_runs",
    "custom_components.spook.run_history": "custom_components.spook.runs.history",
    "custom_components.spook.scheduled_runs": "custom_components.spook.runs.scheduled_runs",
    "custom_components.spook.timeline_tools": "custom_components.spook.runs.timeline",
    "custom_components.spook.trace_errors": "custom_components.spook.runs.trace_errors",
    "custom_components.spook.trace_runs": "custom_components.spook.runs.trace_runs",
    "custom_components.spook.why_tools": "custom_components.spook.runs.why",
    # search/
    "custom_components.spook.catalog_detail": "custom_components.spook.search.catalog_detail",
    "custom_components.spook.catalog_search": "custom_components.spook.search.catalog_search",
    "custom_components.spook.catalog_search_words": "custom_components.spook.search.catalog_search_words",
    "custom_components.spook.home_search": "custom_components.spook.search.home_search",
    "custom_components.spook.home_search_synonyms": "custom_components.spook.search.home_search_synonyms",
    "custom_components.spook.marketplace_search": "custom_components.spook.search.marketplace_search",
    "custom_components.spook.place_names": "custom_components.spook.search.place_names",
    "custom_components.spook.word_matching": "custom_components.spook.search.word_matching",
    "custom_components.spook.word_search": "custom_components.spook.search.word_search",
    # system/
    "custom_components.spook.app_tools": "custom_components.spook.system.apps",
    "custom_components.spook.backup_tools": "custom_components.spook.system.backup_tools",
    "custom_components.spook.backups": "custom_components.spook.system.backups",
    "custom_components.spook.host_supervisor": "custom_components.spook.system.host_supervisor",
    "custom_components.spook.host_tools": "custom_components.spook.system.host",
    "custom_components.spook.resolution_tools": "custom_components.spook.system.resolution",
    "custom_components.spook.serial_port_apps": "custom_components.spook.system.serial_port_apps",
    "custom_components.spook.sessions": "custom_components.spook.system.sessions",
    "custom_components.spook.update_tools": "custom_components.spook.system.update_tools",
    "custom_components.spook.updates": "custom_components.spook.system.updates",
    "custom_components.spook.user_settings": "custom_components.spook.system.user_settings",
    # templates/
    "custom_components.spook.helper_candidates": "custom_components.spook.templates.helper_candidates",
    "custom_components.spook.limited_template_functions": "custom_components.spook.templates.limited_functions",
    "custom_components.spook.never_true_templates": "custom_components.spook.templates.never_true",
    "custom_components.spook.rendered_in_full": "custom_components.spook.templates.rendered_in_full",
    "custom_components.spook.states_compared_with_numbers": "custom_components.spook.templates.states_compared_with_numbers",
    "custom_components.spook.states_used_as_numbers": "custom_components.spook.templates.states_used_as_numbers",
    "custom_components.spook.template_doubt": "custom_components.spook.templates.doubt",
    "custom_components.spook.template_reading": "custom_components.spook.templates.reading",
    "custom_components.spook.unknown_template_functions": "custom_components.spook.templates.unknown_functions",
    "custom_components.spook.unknown_template_variables": "custom_components.spook.templates.unknown_variables",
    # ui_helpers/
    "custom_components.spook.flow_walking": "custom_components.spook.ui_helpers.flow_walking",
    "custom_components.spook.helper_collections": "custom_components.spook.ui_helpers.managing",
    "custom_components.spook.helper_flows": "custom_components.spook.ui_helpers.flows",
    "custom_components.spook.helper_needs": "custom_components.spook.ui_helpers.needs",
    "custom_components.spook.helper_options": "custom_components.spook.ui_helpers.options",
    "custom_components.spook.helper_sources": "custom_components.spook.ui_helpers.sources",
    "custom_components.spook.helper_tools": "custom_components.spook.ui_helpers.tools",
    "custom_components.spook.helper_writing": "custom_components.spook.ui_helpers.writing",
    # usage/
    "custom_components.spook.entity_renaming": "custom_components.spook.usage.entity_renaming",
    "custom_components.spook.group_members": "custom_components.spook.usage.group_members",
    "custom_components.spook.reference_fixing": "custom_components.spook.usage.reference_fixing",
    "custom_components.spook.reference_removing": "custom_components.spook.usage.reference_removing",
    "custom_components.spook.reference_replacing": "custom_components.spook.usage.reference_replacing",
    "custom_components.spook.registry_removing": "custom_components.spook.usage.registry_removing",
    "custom_components.spook.rename_tools": "custom_components.spook.usage.rename_tools",
    "custom_components.spook.target_touching": "custom_components.spook.usage.target_touching",
    "custom_components.spook.usage_finding": "custom_components.spook.usage.finding",
    "custom_components.spook.usage_roles": "custom_components.spook.usage.roles",
    # writing/
    "custom_components.spook.blueprint_writing": "custom_components.spook.writing.blueprint_writing",
    "custom_components.spook.config_views": "custom_components.spook.writing.config_views",
    "custom_components.spook.config_writing": "custom_components.spook.writing.config_writing",
    "custom_components.spook.draft_checking": "custom_components.spook.writing.draft_checking",
    "custom_components.spook.draft_findings": "custom_components.spook.writing.draft_findings",
    "custom_components.spook.guide": "custom_components.spook.writing.guide",
    "custom_components.spook.lint_rules": "custom_components.spook.writing.lint_rules",
    "custom_components.spook.migration_checking": "custom_components.spook.writing.migration_checking",
    # xray/
    "custom_components.spook.device_availability": "custom_components.spook.xray.device_availability",
    "custom_components.spook.xray": "custom_components.spook.xray.model",
    "custom_components.spook.xray_always_on": "custom_components.spook.xray.always_on",
    "custom_components.spook.xray_energy": "custom_components.spook.xray.energy",
    "custom_components.spook.xray_problems": "custom_components.spook.xray.problems",
    "custom_components.spook.xray_tools": "custom_components.spook.xray.tools",
    "custom_components.spook.xray_unreachable": "custom_components.spook.xray.unreachable",
    "custom_components.spook.xray_usage": "custom_components.spook.xray.usage",
    # Tests and their helpers.
    "tests.test_fix_flow_placeholders": "tests.test_repairs_fix_flow_placeholders",
    "tests.test_inspection_turn": "tests.test_repairs_inspection_turn",
    "tests.test_reload_looks": "tests.test_repairs_reload_looks",
    "tests.test_rules_on_and_off": "tests.test_repairs_rules_on_and_off",
    "tests.test_service_registration_errors": "tests.test_services_registration_errors",
    "tests.test_service_translations": "tests.test_services_translations",
    "tests.test_spook_devices": "tests.test_entity_devices",
    "tests.test_configuration_cache": "tests.base.test_configuration_cache",
    "tests.test_core_compat": "tests.base.test_core_compat",
    "tests.test_customize_reloads": "tests.base.test_customize_reloads",
    "tests.test_listeners": "tests.base.test_listeners",
    "tests.test_platform_forwarding": "tests.base.test_setup_helpers_forwarding",
    "tests.test_settings": "tests.base.test_settings",
    "tests.test_websocket": "tests.base.test_websocket",
    "tests.test_websocket_issue_owners": "tests.base.test_websocket_issue_owners",
    "tests.test_websocket_rules": "tests.base.test_websocket_rules",
    "tests.websocket_helpers": "tests.base.websocket_helpers",
    "tests.cycling_helpers": "tests.controls.cycling_helpers",
    "tests.entity_settings_helpers": "tests.controls.entity_settings_helpers",
    "tests.test_condition_watching": "tests.controls.test_condition_watching",
    "tests.test_entity_settings_tools": "tests.controls.test_entity_settings_tools",
    "tests.test_setpoints": "tests.controls.test_setpoints",
    "tests.test_timed_states": "tests.controls.test_timed_states",
    "tests.thermostat_helpers": "tests.controls.thermostat_helpers",
    "tests.test_dashboard_extraction": "tests.dashboards.test_extraction",
    "tests.test_dashboard_tools": "tests.dashboards.test_tools",
    "tests.test_automation_tools": "tests.ectoplasms.automation.tools.test_diagnose_automation",
    "tests.nested_trigger_helpers": "tests.ectoplasms.spook.triggers.nested_trigger_helpers",
    "tests.todo_helpers": "tests.ectoplasms.todo.todo_helpers",
    "tests.test_energy_preferences": "tests.energy_dashboard.test_preferences",
    "tests.test_browser_tab": "tests.frontend.test_browser_tab",
    "tests.test_dashboard_bundle": "tests.frontend.test_dashboard_bundle",
    "tests.test_panel": "tests.frontend.test_panel",
    "tests.test_sidebar_shortcuts": "tests.frontend.test_sidebar_shortcuts",
    "tests.test_static_files": "tests.frontend.test_static_files",
    "tests.happiness_helpers": "tests.happiness.happiness_helpers",
    "tests.test_happiness_catalogue": "tests.happiness.test_catalogue",
    "tests.test_happiness_configuration": "tests.happiness.test_catalogue_configuration",
    "tests.test_happiness_gathering": "tests.happiness.test_gathering",
    "tests.test_happiness_model": "tests.happiness.test_model",
    "tests.test_happiness_recoverable": "tests.happiness.test_catalogue_recoverable",
    "tests.test_happiness_reliable": "tests.happiness.test_catalogue_reliable",
    "tests.test_happiness_secure": "tests.happiness.test_catalogue_secure",
    "tests.test_happiness_things": "tests.happiness.test_things",
    "tests.test_happiness_timeline": "tests.happiness.test_timeline",
    "tests.test_happiness_up_to_date": "tests.happiness.test_catalogue_up_to_date",
    "tests.test_happiness_batteries": "tests.happiness.sources.test_batteries",
    "tests.test_happiness_mesh": "tests.happiness.sources.test_mesh",
    "tests.test_happiness_system": "tests.happiness.sources.test_system",
    "tests.test_house_tools": "tests.house.test_tools",
    "tests.icon_helpers": "tests.icons.icon_helpers",
    "tests.test_icon_cleaning": "tests.icons.test_cleaning",
    "tests.test_icon_composing": "tests.icons.test_composing",
    "tests.test_icon_uploads": "tests.icons.test_uploads",
    "tests.test_icon_usage": "tests.icons.test_usage",
    "tests.test_iconify": "tests.icons.test_iconify",
    "tests.test_local_icon_writing": "tests.icons.test_local_icon_writing",
    "tests.test_local_icons": "tests.icons.test_local_icons",
    "tests.test_picture_tracing": "tests.icons.test_picture_tracing",
    "tests.test_service_icons": "tests.icons.test_service_icons",
    "tests.test_idea_catalogue": "tests.ideas.test_finding",
    "tests.test_idea_search_benchmark": "tests.ideas.test_finding_benchmark",
    "tests.exclusion_helpers": "tests.issues.exclusion_helpers",
    "tests.test_dismissals": "tests.issues.test_dismissals",
    "tests.test_dismissals_of_one_thing": "tests.issues.test_dismissals_of_one_thing",
    "tests.test_exclusions": "tests.issues.test_exclusions",
    "tests.test_exclusions_by_their_own_id": "tests.issues.test_exclusions_by_their_own_id",
    "tests.test_exclusions_of_one_rule": "tests.issues.test_exclusions_of_one_rule",
    "tests.test_repair_documentation": "tests.issues.test_documentation",
    "tests.test_state_change_wakes": "tests.issues.test_state_change_wakes",
    "tests.test_llm": "tests.llm_tools.test_base",
    "tests.test_house_recorder_tools": "tests.recorder_database.test_database_tools",
    "tests.test_recorder_questions": "tests.recorder_database.test_questions",
    "tests.template_configs": "tests.references.template_configs",
    "tests.test_attribute_checking": "tests.references.test_attribute_checking",
    "tests.test_attribute_references": "tests.references.test_extraction_attributes",
    "tests.test_attribute_value_checking": "tests.references.test_attribute_value_checking",
    "tests.test_device_id_shape": "tests.references.test_devices_id_shape",
    "tests.test_entity_filtering": "tests.references.test_entity_filtering",
    "tests.test_entity_renames": "tests.references.test_entity_renames",
    "tests.test_entity_suggestions": "tests.references.test_entity_suggestions",
    "tests.test_filter_subtrees": "tests.references.test_extraction_filter_subtrees",
    "tests.test_never_an_entity": "tests.references.test_extraction_never_an_entity",
    "tests.test_not_entity_ids": "tests.references.test_extraction_not_entity_ids",
    "tests.test_pattern_references": "tests.references.test_extraction_patterns",
    "tests.test_platform_validation": "tests.references.test_platform_validation",
    "tests.test_reference_extraction": "tests.references.test_extraction",
    "tests.test_removal_evidence": "tests.references.test_removal_evidence",
    "tests.test_shorthand_conditions": "tests.references.test_extraction_shorthand_conditions",
    "tests.test_state_checking": "tests.references.test_state_checking",
    "tests.test_state_references": "tests.references.test_extraction_states",
    "tests.test_template_construct_matrix": "tests.references.test_extraction_template_construct_matrix",
    "tests.test_unknown_registry_ids": "tests.references.test_extraction_unknown_registry_ids",
    "tests.test_util": "tests.references.test_entity_filtering_util",
    "tests.scheduled_run_helpers": "tests.runs.scheduled_run_helpers",
    "tests.test_scheduled_runs": "tests.runs.test_scheduled_runs",
    "tests.test_timeline_tools": "tests.runs.test_timeline",
    "tests.test_trace_errors": "tests.runs.test_trace_errors",
    "tests.test_why_tools": "tests.runs.test_why",
    "tests.catalog_search_catalog": "tests.search.catalog_search_catalog",
    "tests.home_search_homes": "tests.search.home_search_homes",
    "tests.test_catalog_search_benchmark": "tests.search.test_catalog_search_benchmark",
    "tests.test_home_search_benchmark": "tests.search.test_home_search_benchmark",
    "tests.test_marketplace_search": "tests.search.test_marketplace_search",
    "tests.test_marketplace_search_benchmark": "tests.search.test_marketplace_search_benchmark",
    "tests.test_place_names": "tests.search.test_place_names",
    "tests.test_app_tools": "tests.system.test_apps",
    "tests.template_construct_matrix": "tests.templates.template_construct_matrix",
    "tests.template_reading_helpers": "tests.templates.template_reading_helpers",
    "tests.template_reading_old_answers": "tests.templates.template_reading_old_answers",
    "tests.test_limited_template_functions": "tests.templates.test_limited_functions",
    "tests.test_states_compared_with_numbers": "tests.templates.test_states_compared_with_numbers",
    "tests.test_states_used_as_numbers": "tests.templates.test_states_used_as_numbers",
    "tests.test_template_doubt": "tests.templates.test_doubt",
    "tests.test_template_reading": "tests.templates.test_reading",
    "tests.test_template_reading_in_repairs": "tests.templates.test_reading_in_repairs",
    "tests.test_template_reading_side_by_side": "tests.templates.test_reading_side_by_side",
    "tests.test_template_reading_views_in_repairs": "tests.templates.test_reading_views_in_repairs",
    "tests.test_template_sureness": "tests.templates.test_doubt_sureness",
    "tests.test_unknown_template_functions": "tests.templates.test_unknown_functions",
    "tests.test_themes": "tests.themes.test_themes",
    "tests.helper_options_helpers": "tests.ui_helpers.helper_options_helpers",
    "tests.test_helper_source_repairs_smoke": "tests.ui_helpers.test_sources_repairs_smoke",
    "tests.test_helper_tools": "tests.ui_helpers.test_tools",
    "tests.test_helper_writing": "tests.ui_helpers.test_writing",
    "tests.test_helper_writing_people_and_tags": "tests.ui_helpers.test_writing_people_and_tags",
    "tests.test_core_references": "tests.usage.test_finding_core_references",
    "tests.test_shadowed_states": "tests.usage.test_finding_shadowed_states",
    "tests.test_usage_roles": "tests.usage.test_roles",
    "tests.test_config_tools": "tests.writing.test_config_writing_tools",
    "tests.test_guide": "tests.writing.test_guide",
    "tests.test_device_availability": "tests.xray.test_device_availability",
    "tests.test_xray": "tests.xray.test_model",
    "tests.test_xray_always_on": "tests.xray.test_always_on",
    "tests.test_xray_always_on_recorder": "tests.xray.test_always_on_recorder",
    "tests.test_xray_benchmark": "tests.xray.test_model_benchmark",
    "tests.test_xray_energy": "tests.xray.test_energy",
    "tests.test_xray_energy_today": "tests.xray.test_energy_today",
    "tests.test_xray_focus": "tests.xray.test_model_focus",
    "tests.test_xray_problems": "tests.xray.test_problems",
    "tests.test_xray_unreachable": "tests.xray.test_unreachable",
    "tests.test_xray_usage": "tests.xray.test_usage",
    "tests.xray_energy_home": "tests.xray.xray_energy_home",
    "tests.xray_problems_house": "tests.xray.xray_problems_house",
    "tests.xray_usage_home": "tests.xray.xray_usage_home",
    "tests.test_xray_connections": "tests.xray.connections.test_reading",
    "tests.test_xray_reach_domains": "tests.xray.connections.test_reached_domains",
    "tests.test_xray_reached": "tests.xray.connections.test_reached",
    "tests.xray_connections_cases": "tests.xray.connections.xray_connections_cases",
    "tests.test_xray_links": "tests.xray.links.test_link",
    "tests.test_xray_links_bluetooth": "tests.xray.links.test_bluetooth",
    "tests.test_xray_links_hue": "tests.xray.links.test_hue",
    "tests.test_xray_links_overkiz": "tests.xray.links.test_overkiz",
    "tests.test_xray_links_routers": "tests.xray.links.test_router",
    "tests.test_xray_links_unifi": "tests.xray.links.test_unifi",
    "tests.test_xray_links_zigbee2mqtt": "tests.xray.links.test_zigbee2mqtt",
    "tests.test_xray_links_zwave": "tests.xray.links.test_zwave_js",
    "tests.test_xray_matter": "tests.xray.links.test_matter",
    "tests.xray_bluetooth": "tests.xray.links.xray_bluetooth",
    "tests.xray_hue": "tests.xray.links.xray_hue",
    "tests.xray_matter": "tests.xray.links.xray_matter",
    "tests.xray_overkiz": "tests.xray.links.xray_overkiz",
    "tests.xray_routers": "tests.xray.links.xray_routers",
    "tests.xray_unifi": "tests.xray.links.xray_unifi",
    "tests.xray_zigbee": "tests.xray.links.xray_zigbee",
    "tests.xray_zigbee2mqtt": "tests.xray.links.xray_zigbee2mqtt",
    "tests.zwave_network": "tests.xray.links.zwave_network",
}

# Folders that moved as a whole, with everything in them.
FOLDERS: dict[str, str] = {
    "custom_components.spook.xray_connections": "custom_components.spook.xray.connections",
    "custom_components.spook.xray_links": "custom_components.spook.xray.links",
}

# Ruff's, the default.
LINE_LENGTH = 88

# Never rewritten. See the docstring.
LEFT_ALONE = frozenset(
    {
        "script/move_modules.py",
        "script/reader_differential.py",
    }
)

# Where references live, besides Python.
TEXT_SUFFIXES = frozenset(
    {".md", ".yaml", ".yml", ".json", ".jsonl", ".toml", ".ts", ".js", ".vue", ".sh"}
)

# Generated, or not ours to edit.
SKIPPED_FOLDERS = ("documentation/translations/output/",)


class NeedsAHandError(Exception):
    """An import that cannot be rewritten for sure, like one that is ambiguous."""


@dataclass(frozen=True)
class Move:
    """One module or folder that moved."""

    old: str
    new: str
    is_folder: bool


def _path_of(dotted: str) -> Path:
    """Return where a dotted name lives on disk, without `.py`."""
    return ROOT.joinpath(*dotted.split("."))


@cache
def _moves() -> list[Move]:
    """Return the moves that happened, the longest old name first.

    One listed but not moved yet changes nothing: its old name is still
    the right one. Read once: a run moves nothing while it rewrites.
    """
    return sorted(
        (entry for entry in _listed() if not _still_there(entry)),
        key=lambda entry: len(entry.old),
        reverse=True,
    )


def _still_there(entry: Move) -> bool:
    """Return if a listed module or folder is still where it was.

    Git leaves a folder that moved behind when Python's ignored
    `__pycache__` is in it. Without a module in it, it moved.
    """
    path = _path_of(entry.old)
    if entry.is_folder:
        return any(path.rglob("*.py"))
    return path.with_suffix(".py").is_file()


def _listed() -> list[Move]:
    """Return every listed move."""
    return sorted(
        [
            *(Move(old, new, is_folder=False) for old, new in MOVES.items()),
            *(Move(old, new, is_folder=True) for old, new in FOLDERS.items()),
        ],
        key=lambda entry: len(entry.old),
        reverse=True,
    )


def _renamed(dotted: str) -> str | None:
    """Return the new name of a dotted module name, if it moved."""
    for entry in _moves():
        if dotted == entry.old:
            return entry.new
        if entry.is_folder and dotted.startswith(f"{entry.old}."):
            return entry.new + dotted[len(entry.old) :]
    return None


def _is_module(dotted: str) -> bool:
    """Return if a dotted name is a module or package on disk."""
    path = _path_of(dotted)
    return path.with_suffix(".py").is_file() or (path / "__init__.py").is_file()


def _dotted_of(path: Path) -> list[str]:
    """Return the dotted name of the module a file is, as parts."""
    parts = list(path.relative_to(ROOT).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return parts


def _old_dotted_of(path: Path) -> list[str]:
    """Return the dotted name a file had before it moved, as parts.

    Its relative imports were written from there.
    """
    dotted = ".".join(_dotted_of(path))
    for entry in _moves():
        if dotted == entry.new:
            return entry.old.split(".")
        if entry.is_folder and dotted.startswith(f"{entry.new}."):
            return (entry.old + dotted[len(entry.new) :]).split(".")
    return dotted.split(".")


# Imports.


def _absolute(node: ast.ImportFrom, package: list[str]) -> str:
    """Return the absolute dotted name an import reads from."""
    if not node.level:
        return node.module or ""
    base = package[: len(package) - (node.level - 1)]
    return ".".join([*base, *(node.module.split(".") if node.module else [])])


def _relative(target: str, package: list[str]) -> str:
    """Return how a file in a package writes a relative import of a target."""
    parts = target.split(".")
    common = 0
    while common < min(len(parts), len(package)) and parts[common] == package[common]:
        common += 1
    level = len(package) - common + 1
    return "." * level + ".".join(parts[common:])


def _render(
    module: str, names: list[ast.alias], package: list[str], *, relative: bool
) -> str:
    """Return one `from ... import ...` line."""
    source = _relative(module, package) if relative else module
    listed = ", ".join(
        f"{alias.name} as {alias.asname}" if alias.asname else alias.name
        for alias in names
    )
    return f"from {source} import {listed}"


def _rewrite_import(
    node: ast.ImportFrom, old_package: list[str], new_package: list[str]
) -> list[str] | None:
    """Return the lines an import becomes, or None when it stays as it is."""
    relative = bool(node.level)
    target = _absolute(node, _written_from(node, old_package, new_package))
    statements: list[tuple[str, list[ast.alias]]] = []

    if (renamed := _renamed(target)) is not None and not _already_moved(
        target, node.names
    ):
        # `from .old import thing`: the module moved, the names stay.
        statements.append((renamed, node.names))
    else:
        # `from . import old, other`: the names are modules, some moved.
        # In their own order: of two bound to the same name, the last wins.
        for alias in node.names:
            if (renamed := _renamed(f"{target}.{alias.name}")) is None:
                if statements and statements[-1][0] == target:
                    statements[-1][1].append(alias)
                else:
                    statements.append((target, [alias]))
                continue
            parent, _, name = renamed.rpartition(".")
            bound_as = alias.asname or alias.name
            statements.append(
                (
                    parent,
                    [ast.alias(name, None if name == bound_as else bound_as)],
                )
            )

    # Nothing it names moved: the file itself may have, which changes how
    # deep a relative import reaches.
    if not statements:
        statements.append((target, node.names))

    rendered = [
        _render(module, names, new_package, relative=relative)
        for module, names in statements
    ]
    original = _render(
        "." * node.level + (node.module or ""),
        node.names,
        new_package,
        relative=False,
    )
    return None if rendered == [original] else rendered


def _written_from(
    node: ast.ImportFrom, old_package: list[str], new_package: list[str]
) -> list[str]:
    """Return the package a relative import was written from.

    From where the file was, unless it already finds what it names from
    where the file is now. When it finds something from both, and those
    are not the same module, which one it meant is a guess. A wrong guess
    imports the wrong module without a sound: that stops the rewrite.
    """
    if not node.level:
        return old_package

    meant_now = _meaning(node, new_package, moved_counts=True)
    if meant_now is None:
        return old_package

    meant_before = _meaning(node, old_package, moved_counts=True)
    if old_package != new_package and meant_before not in (None, meant_now):
        msg = (
            f"line {node.lineno} finds {_absolute(node, old_package)} from "
            f"where the file was and {_absolute(node, new_package)} from "
            "where it is: write it as an absolute import, then run again"
        )
        raise NeedsAHandError(msg)
    return new_package


def _meaning(
    node: ast.ImportFrom, package: list[str], *, moved_counts: bool
) -> tuple[str, ...] | None:
    """Return what a relative import reads, read from a package, by today's names.

    None when it does not find all it names. Read from where a file was,
    what it names may have moved since (`moved_counts`): `from .settings`
    still means `settings.py` after that moved into a package.
    """
    target = _absolute(node, package)

    def found(dotted: str) -> bool:
        return _is_module(dotted) or (moved_counts and _renamed(dotted) is not None)

    if node.module:
        if not found(target):
            return None

        # A package finds only what it holds. Once the moves fill a package
        # named like a file's old sibling (`writing/` for `.writing`), the
        # file's rewritten imports would find that package from where the
        # file was, without the names they import from it.
        current = _current(target)
        if (_path_of(current) / "__init__.py").is_file() and not all(
            _is_module(f"{current}.{alias.name}") or alias.name in _defined_in(current)
            for alias in node.names
        ):
            return None
        return (current,)

    meant: list[str] = []
    for alias in node.names:
        if found(name := f"{target}.{alias.name}"):
            meant.append(_current(name))
        elif alias.name in _defined_in(_current(target)):
            meant.append(f"{_current(target)}:{alias.name}")
        else:
            return None
    return tuple(meant)


def _current(dotted: str) -> str:
    """Return the name a module has today."""
    return _renamed(dotted) or dotted


@cache
def _defined_in(package: str) -> frozenset[str]:
    """Return the names a package's `__init__.py` defines or imports.

    `from .. import LOGGER` finds Spook's `LOGGER`, which is no module.
    """
    init = _path_of(package) / "__init__.py"
    if not init.is_file():
        return frozenset()
    names: set[str] = set()
    for node in ast.parse(init.read_text(encoding="utf-8")).body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            names.update(
                alias.asname or alias.name.partition(".")[0] for alias in node.names
            )
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            names.update(
                target.id for target in targets if isinstance(target, ast.Name)
            )
    return frozenset(names)


def _already_moved(target: str, names: list[ast.alias]) -> bool:
    """Return if an import already reads from a moved module's new package.

    `xray.py` became the package `xray/`, with `xray/model.py` in it. Once
    rewritten, `from .xray import model as xray` imports from `.xray` again;
    that is the new package, not the old module, and stays.
    """
    if _path_of(target).with_suffix(".py").is_file():
        return False
    return all(_is_module(f"{target}.{alias.name}") for alias in names)


def _rewrite_imports(path: Path, source: str, problems: list[str]) -> str:
    """Return a Python file with its imports of moved modules rewritten.

    An import that cannot be rewritten for sure stays as it is, and goes in
    the problems.
    """
    tree = ast.parse(source)
    old_package = _old_dotted_of(path)
    new_package = _dotted_of(path)
    if path.name != "__init__.py":
        old_package, new_package = old_package[:-1], new_package[:-1]

    # The AST counts columns in bytes of UTF-8, so the edits are made on
    # those: a `"👻"` before an import on its line shifts characters only.
    encoded = source.encode()
    offsets = _line_starts(encoded)

    edits: list[tuple[int, int, bytes]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom):
            continue
        try:
            rendered = _rewrite_import(node, old_package, new_package)
            if rendered is not None:
                edits.append(_edit(encoded, offsets, node, rendered))
        except NeedsAHandError as error:
            problems.append(f"{path.relative_to(ROOT)}: {error}")

    for start, end, replacement in sorted(edits, reverse=True):
        encoded = encoded[:start] + replacement + encoded[end:]
    return encoded.decode()


def _line_starts(encoded: bytes) -> list[int]:
    """Return where each line of encoded source starts."""
    starts = [0]
    for line in encoded.splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    return starts


def _edit(
    encoded: bytes, offsets: list[int], node: ast.ImportFrom, rendered: list[str]
) -> tuple[int, int, bytes]:
    """Return where an import sits in the encoded source, and what replaces it."""
    line_start = offsets[node.lineno - 1]
    start = line_start + node.col_offset
    end = offsets[node.end_lineno - 1] + node.end_col_offset  # type: ignore[operator]
    before = encoded[line_start:start].decode()
    replaced = encoded[start:end].decode()
    after = encoded[end:].decode().partition("\n")[0].strip()
    if "#" in replaced and after and not after.startswith("#"):
        # Its comments would go after the new statements, and comment out
        # what follows them on the line.
        msg = (
            f"line {node.lineno} has comments inside the import and more code "
            "after it: put the import on lines of its own, then run again"
        )
        raise NeedsAHandError(msg)
    return start, end, _joined(rendered, replaced, before).encode()


def _joined(rendered: list[str], replaced: str, before: str) -> str:
    """Return the statements an import becomes, where the old one was.

    Each on a line of its own at the indent of the old one. After something
    else on the line, like `if enabled: from ...`, on that same line: a new
    line would leave the suite. Comments inside the parentheses of the old
    import, like the ones that quiet the linters on an import inside a
    function, go along.
    """
    comments = " ".join(re.findall(r"#[^\n]*", replaced))
    suffix = f"  {comments}" if comments else ""
    if before.strip():
        return "; ".join(rendered) + suffix
    return f"\n{before}".join(
        _wrapped(line, before, suffix)
        if suffix and len(before + line) > LINE_LENGTH
        else line + suffix
        for line in rendered
    )


def _wrapped(line: str, indent: str, suffix: str) -> str:
    """Return an import too long for one line, a name a line, its comment on top.

    Ruff's formatter wraps a long line itself, but puts the comment after
    the closing parenthesis. A `# noqa: F401` there covers none of the
    names, and the next `ruff check --fix` deletes them.
    """
    source, _, listed = line.partition(" import ")
    names = "".join(f"{indent}    {name},\n" for name in listed.split(", "))
    return f"{source} import ({suffix}\n{names}{indent})"


# Names and paths in text.


def _rewrite_names(text: str) -> str:
    """Return text with dotted names and paths of moved modules rewritten."""
    for entry in _moves():
        # Most files name no moved module at all; finding that out with one
        # plain search keeps a run over the whole repository short.
        if entry.old.rpartition(".")[2] not in text:
            continue

        # A dotted name stands on its own; a path may come after `./`,
        # `../` or a folder, like `../../custom_components/spook/xray.py`.
        for old, new, before, after in (
            (entry.old, entry.new, r"(?<![A-Za-z0-9_./])", r"(?![A-Za-z0-9_])"),
            (
                entry.old.replace(".", "/") + ("/" if entry.is_folder else ".py"),
                entry.new.replace(".", "/") + ("/" if entry.is_folder else ".py"),
                r"(?<![A-Za-z0-9_])",
                "",
            ),
        ):
            pattern = re.compile(before + re.escape(old) + after)

            def _replace(match: re.Match[str], old: str = old, new: str = new) -> str:
                return (
                    match.group(0)
                    if _is_new_name(match.string, match, old, new)
                    else new
                )

            text = pattern.sub(_replace, text)
    return text


def _is_new_name(text: str, match: re.Match[str], old: str, new: str) -> bool:
    """Return if a match of an old name is in fact a new one.

    A module that became a package of the same name (`xray` became
    `xray.model`) still matches as `xray`: in `xray.model`, and in
    `xray.links.hue`, where what follows is a module of the new package.
    And as where a `from ... import` reads from: the imports are rewritten
    before this, and know which one they mean.

    On its own, like the `sys.modules` key `"custom_components.spook.xray"`,
    it is the old module. The new package holds nothing but a docstring, so
    nothing has a reason to name it.
    """
    if text.startswith(new, match.start()):
        return True
    rest = text[match.end() :]
    if new.startswith(f"{old}.") and re.match(r"(?:[ \t]|\\\n)+import\b", rest):
        return True
    following = re.match(r"\.([A-Za-z_][A-Za-z0-9_]*)", rest)
    return following is not None and _is_module(f"{old}.{following.group(1)}")


def _split_paths(path: Path, source: str) -> list[str]:
    """Return the file names of moved modules a Python file joins to a folder.

    `SPOOK / "lint_rules.py"` names a module no matching can find. Write it
    whole, `ROOT / "custom_components/spook/lint_rules.py"`, and `rewrite`
    takes it along.
    """
    names = {
        f"{entry.old.rpartition('.')[2]}.py"
        for entry in _moves()
        if not entry.is_folder
    }
    return [
        f"{path.relative_to(ROOT)}:{node.lineno}: {node.value!r} is half a path "
        "to a moved module, write the path whole"
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Constant) and node.value in names
    ]


# Commands.


def _tracked_files() -> list[Path]:
    """Return the files git knows, that may hold a reference."""
    listed = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.splitlines()
    return [
        ROOT / name
        for name in listed
        if name not in LEFT_ALONE
        and not name.startswith(SKIPPED_FOLDERS)
        and (name.endswith(".py") or Path(name).suffix in TEXT_SUFFIXES)
        and (ROOT / name).is_file()
        and not (ROOT / name).is_symlink()
    ]


def rewrite() -> tuple[list[Path], list[str]]:
    """Rewrite every reference to a moved module.

    Returns what changed, and what needs a hand.
    """
    changed: list[Path] = []
    problems: list[str] = []
    for path in _tracked_files():
        before = path.read_text(encoding="utf-8")
        after = before
        if path.suffix == ".py":
            after = _rewrite_imports(path, after, problems)
            problems.extend(_split_paths(path, after))
        after = _rewrite_names(after)
        if after != before:
            path.write_text(after, encoding="utf-8")
            changed.append(path)
    return changed, problems


def check() -> list[str]:
    """Return every place that still names a module by its old name."""
    found: list[str] = []
    for path in _tracked_files():
        text = path.read_text(encoding="utf-8")
        if path.suffix == ".py":
            rewritten = _rewrite_names(_rewrite_imports(path, text, found))
            found.extend(_split_paths(path, text))
        else:
            rewritten = _rewrite_names(text)
        if rewritten == text:
            continue
        # An import may become more lines, or fewer: line up what changed,
        # not the lines at the same number.
        lines = text.splitlines()
        changes = SequenceMatcher(None, lines, rewritten.splitlines(), autojunk=False)
        found.extend(
            f"{path.relative_to(ROOT)}:{number + 1}: {lines[number].strip()}"
            for kind, first, last, _, _ in changes.get_opcodes()
            if kind in {"replace", "delete"}
            for number in range(first, last)
        )
    return found


def move_files() -> None:
    """Run `git mv` for every listed move that has not happened yet."""
    for entry in _listed():
        old, new = _path_of(entry.old), _path_of(entry.new)
        if not entry.is_folder:
            old, new = old.with_suffix(".py"), new.with_suffix(".py")
        if not _still_there(entry):
            continue
        # `git mv` into a folder that exists puts the folder *inside* it. A
        # left over `__pycache__` is enough to make one.
        if new.exists():
            sys.exit(f"{new.relative_to(ROOT)} is in the way, remove it first.")
        if not (new.parent / "__init__.py").is_file():
            sys.exit(f"{new.parent.relative_to(ROOT)} has no __init__.py yet.")
        subprocess.run(["git", "mv", str(old), str(new)], cwd=ROOT, check=True)  # noqa: S603, S607


def main() -> None:
    """Run the command asked for."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("command", choices=("mv", "rewrite", "check"))
    command = parser.parse_args().command

    if command == "mv":
        move_files()
        return

    if command == "rewrite":
        changed, problems = rewrite()
        for path in changed:
            print(path.relative_to(ROOT))  # noqa: T201
        if problems:
            print("\nNeeds a hand:\n" + "\n".join(problems))  # noqa: T201
            sys.exit(1)
        return

    if found := check():
        print("\n".join(found))  # noqa: T201
        sys.exit(1)


if __name__ == "__main__":
    main()
