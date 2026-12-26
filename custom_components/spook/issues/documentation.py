"""Spook - Your homie. Where the documentation explains each repair."""

from __future__ import annotations

from typing import Final
from urllib.parse import parse_qsl, urlsplit

DOCUMENTATION_URL: Final = "https://spook.boo"
REFERRAL_QUERY: Final = (
    "utm_source=spook&utm_medium=referral&utm_campaign=spook_integration"
)

# Each repair, and the page and heading in the documentation that explain it.
# Pages use the file name with hyphens, headings the way the documentation
# turns them into anchors. A test holds every repair to having one here, and
# every anchor to a heading that exists.
REPAIR_DOCUMENTATION: Final = {
    "alert_unknown_entity_references": "alert#unknown-watched-entity",
    "alert_unknown_notifiers": "alert#unknown-notifiers",
    "automation_limited_template_functions": (
        "automation#functions-limited-templates-cannot-use"
    ),
    "automation_never_true_templates": "automation#templates-that-can-never-pass",
    "automation_parts_that_cannot_work": "automation#parts-that-can-never-work",
    "automation_settings_that_do_nothing": "automation#settings-that-do-nothing",
    "automation_split_device_event_triggers": (
        "automation#event-triggers-on-split-devices"
    ),
    "automation_split_device_references": "automation#split-devices",
    "automation_state_compared_with_number": (
        "automation#states-compared-with-numbers"
    ),
    "automation_state_used_as_number": "automation#states-used-as-numbers",
    "automation_unknown_area_references": "automation#unknown-referenced-areas",
    "automation_unknown_attribute_references": (
        "automation#unknown-referenced-attributes"
    ),
    "automation_unknown_condition_references": (
        "automation#unknown-referenced-conditions"
    ),
    "automation_unknown_config_entry_references": (
        "automation#unknown-referenced-integration-entries"
    ),
    "automation_unknown_device_references": "automation#unknown-referenced-devices",
    "automation_unknown_entity_references": "automation#unknown-referenced-entities",
    "automation_unknown_floor_references": "automation#unknown-referenced-floors",
    "automation_unknown_icons": "automation#unknown-icons",
    "automation_unknown_label_references": "automation#unknown-referenced-labels",
    "automation_unknown_service_references": "automation#unknown-referenced-actions",
    "automation_unknown_state_references": "automation#unknown-referenced-states",
    "automation_unknown_template_functions": ("automation#unknown-template-functions"),
    "automation_unknown_template_variables": ("automation#unknown-template-variables"),
    "automation_unknown_trigger_id_references": (
        "automation#unknown-referenced-trigger-ids"
    ),
    "automation_unknown_trigger_references": "automation#unknown-referenced-triggers",
    "automation_unknown_user_references": "automation#removed-users",
    "automation_wrong_domain_targets": "automation#wrong-kind-of-entity",
    "empty_areas": "homeassistant#empty-areas",
    "empty_floors": "homeassistant#empty-floors",
    "energy_unknown_references": "energy#unknown-referenced-entities",
    "energy_unknown_solar_forecasts": "energy#unknown-solar-forecasts",
    "group_unknown_members": "group#unknown-source-entity",
    "homekit_unknown_entity_references": "homekit#unknown-entities",
    "lovelace_duplicate_resources": "lovelace#duplicate-dashboard-resources",
    "lovelace_missing_resources": "lovelace#missing-dashboard-resources",
    "lovelace_public_www_files": "lovelace#public-files-in-the-www-folder",
    "lovelace_unknown_area_references": "lovelace#unknown-referenced-areas",
    "lovelace_unknown_attribute_references": "lovelace#unknown-referenced-attributes",
    "lovelace_unknown_device_references": "lovelace#unknown-referenced-devices",
    "lovelace_unknown_entity_references": "lovelace#unknown-referenced-entities",
    "lovelace_unknown_floor_references": "lovelace#unknown-referenced-floors",
    "lovelace_unknown_icons": "lovelace#unknown-icons",
    "lovelace_unknown_label_references": "lovelace#unknown-referenced-labels",
    "lovelace_unknown_service_references": "lovelace#unknown-actions",
    "lovelace_unknown_theme_references": "lovelace#unknown-themes",
    "lovelace_unknown_user_references": "lovelace#removed-users",
    "lovelace_unknown_view_references": "lovelace#unknown-views",
    "lovelace_unknown_state_references": "lovelace#unknown-referenced-states",
    "min_max_unknown_sources": "homeassistant#unknown-min-max-helper-members",
    "notify_unknown_group_members": "notify#unknown-group-members",
    "orphaned_statistics": "recorder#orphaned-long-term-statistics",
    "person_unknown_device_trackers": "person#unknown-device-trackers",
    "proximity_unknown_ignored_zones": "proximity#unknown-ignored-zones",
    "proximity_unknown_tracked_entities": (
        "proximity#unknown-tracked-devices-or-persons"
    ),
    "proximity_unknown_zone": "proximity#unknown-zone",
    "scene_parts_that_cannot_work": "scene#lights-a-scene-cannot-set",
    "scene_unknown_entity_references": "scene#unknown-referenced-entities",
    "script_limited_template_functions": (
        "script#functions-limited-templates-cannot-use"
    ),
    "script_never_true_templates": "script#templates-that-can-never-pass",
    "script_parts_that_cannot_work": "script#parts-that-can-never-work",
    "script_settings_that_do_nothing": "script#settings-that-do-nothing",
    "script_split_device_references": "script#split-devices",
    "script_state_compared_with_number": "script#states-compared-with-numbers",
    "script_state_used_as_number": "script#states-used-as-numbers",
    "script_unknown_area_references": "script#unknown-referenced-areas",
    "script_unknown_attribute_references": "script#unknown-referenced-attributes",
    "script_unknown_condition_references": "script#unknown-referenced-conditions",
    "script_unknown_config_entry_references": (
        "script#unknown-referenced-integration-entries"
    ),
    "script_unknown_device_references": "script#unknown-referenced-devices",
    "script_unknown_entity_references": "script#unknown-referenced-entities",
    "script_unknown_floor_references": "script#unknown-referenced-floors",
    "script_unknown_icons": "script#unknown-icons",
    "script_unknown_label_references": "script#unknown-referenced-labels",
    "script_unknown_service_references": "script#unknown-referenced-actions",
    "script_unknown_state_references": "script#unknown-referenced-states",
    "script_unknown_template_functions": "script#unknown-template-functions",
    "script_unknown_trigger_references": "script#unknown-referenced-triggers",
    "script_unknown_user_references": "script#removed-users",
    "script_wrong_domain_targets": "script#wrong-kind-of-entity",
    "spook_tools_not_selected": "ai-agents#spooks-tools-not-selected",
    "spook_unusable_icon_files": "icons#icon-files-spook-cannot-use",
    "template_never_true_templates": "template#templates-that-can-never-pass",
    "template_unknown_area_references": "template#unknown-referenced-areas",
    "template_unknown_attribute_references": "template#unknown-referenced-attributes",
    "template_unknown_device_references": "template#unknown-referenced-devices",
    "template_unknown_entity_references": "template#unknown-referenced-entities",
    "template_unknown_floor_references": "template#unknown-referenced-floors",
    "template_unknown_label_references": "template#unknown-referenced-labels",
    "template_unknown_service_references": "template#unknown-referenced-actions",
    "template_unknown_state_references": "template#unknown-referenced-states",
    "unknown_area_sensors": "homeassistant#unknown-area-sensors",
    "unknown_customized_entities": "homeassistant#unknown-customized-entities",
    "unknown_engines": "assist-pipeline#unknown-engines",
    "unknown_helper_source_references": "homeassistant#unknown-helper-sources",
    "unknown_icons": "homeassistant#unknown-icons",
    "unknown_integration_entities": (
        "homeassistant#entities-of-an-unknown-integration"
    ),
    "unknown_integration_option_references": (
        "homeassistant#unknown-entities-in-integration-options"
    ),
    "unknown_yaml_helper_sources": "homeassistant#unknown-yaml-helper-sources",
    "unused_blueprints": "homeassistant#unused-blueprints",
    "unused_custom_integrations": "homeassistant#unused-custom-integrations",
    "unused_labels": "homeassistant#unused-labels",
}


def help_link(url: str) -> str:
    """Tag a public help link chosen by Spook, preserving its query and anchor."""
    parts = urlsplit(url)
    if any(
        key.lower().startswith("utm_")
        for key, _ in parse_qsl(parts.query, keep_blank_values=True)
    ):
        return url
    query = f"{parts.query}&{REFERRAL_QUERY}" if parts.query else REFERRAL_QUERY
    return parts._replace(query=query).geturl()


def repair_documentation_url(repair: str) -> str | None:
    """Return the documentation that explains a repair, if it has any."""
    if (page := REPAIR_DOCUMENTATION.get(repair)) is None:
        return None

    return help_link(f"{DOCUMENTATION_URL}/{page}")
