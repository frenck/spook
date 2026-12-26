"""Spook - Your homie. Every check Spook's happiness is made of."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from types import MappingProxyType
from typing import Final

# Anything that can move the number in a home where nothing changed bumps
# this: a check added, removed or moved, a weight, a cap, the arithmetic.
# A rule getting better at finding things does not, and neither do the moods.
MODEL_VERSION: Final = 1


class Lens(StrEnum):
    """One way of looking at the home, with a score of its own."""

    CONFIGURATION = "configuration"
    RELIABLE = "reliable"
    UP_TO_DATE = "up_to_date"
    RECOVERABLE = "recoverable"
    SECURE = "secure"
    SYSTEM = "system"


class Part(StrEnum):
    """A part of the configuration lens, averaged like the lenses are."""

    AUTOMATIONS = "automations"
    DASHBOARDS = "dashboards"
    HELPERS = "helpers"


# What a weight means, so nobody has to defend a 4 against a 3.
WEIGHT_NOTICED: Final = 0
WEIGHT_AMISS: Final = 1
WEIGHT_BROKEN: Final = 3
WEIGHT_LOSS: Final = 5

# The one cap below "okay" a single named finding gets: the findings Home
# Assistant itself marks critical or as an error.
CAP_NOT_OKAY: Final = 74

HOME_ASSISTANT_AGE: Final = "home_assistant_age"

# Home Assistant's age is the only check with a ladder of caps, because it is
# the only one Home Assistant gives several lines for. Months behind, from the
# most behind down, and the cap from that many months on.
HOME_ASSISTANT_AGE_CAPS: Final = (
    # The Supervisor calls a Core this far behind unsupported.
    (25, 59),
    # The documentation says to update within 6 months at a minimum.
    (7, CAP_NOT_OKAY),
    # Closing in on that minimum.
    (5, 84),
    # Four in five measured installs are within 3 months.
    (4, 94),
)


@dataclass(frozen=True, slots=True)
class Check:
    """One question the model asks about the home."""

    key: str
    lens: Lens
    weight: int
    part: Part | None = None
    cap: int | None = None
    spook_rule: bool = False

    #: Whether somebody can leave the check out of the happiness. For a check
    #: that asks for one way of doing things and has no issue to ignore, like
    #: a backup made by the machine under Home Assistant. Spook's own rules
    #: have a switch of their own, which stops the rule itself.
    can_switch_off: bool = False

    @property
    def noticed(self) -> bool:
        """Return if the check is only listed, never counted in a sum."""
        return self.weight == WEIGHT_NOTICED


# Spook's own rules, by the key of the repair. The weight follows the rule of
# the model, not how bad a rule feels: a reference checked against a registry
# is broken, one read from history or only cosmetic is off, and something
# unused or left over is noticed. Noticed rules sit in a part only so the
# screen can group them.
_SPOOK_RULES: Final = {
    Part.AUTOMATIONS: {
        "alert_unknown_entity_references": WEIGHT_BROKEN,
        "alert_unknown_notifiers": WEIGHT_BROKEN,
        "automation_limited_template_functions": WEIGHT_BROKEN,
        "automation_never_true_templates": WEIGHT_BROKEN,
        "automation_parts_that_cannot_work": WEIGHT_BROKEN,
        "automation_settings_that_do_nothing": WEIGHT_NOTICED,
        "automation_split_device_event_triggers": WEIGHT_BROKEN,
        "automation_split_device_references": WEIGHT_AMISS,
        "automation_state_compared_with_number": WEIGHT_BROKEN,
        "automation_state_used_as_number": WEIGHT_BROKEN,
        "automation_unknown_area_references": WEIGHT_BROKEN,
        "automation_unknown_attribute_references": WEIGHT_AMISS,
        "automation_unknown_condition_references": WEIGHT_BROKEN,
        "automation_unknown_config_entry_references": WEIGHT_BROKEN,
        "automation_unknown_device_references": WEIGHT_BROKEN,
        "automation_unknown_entity_references": WEIGHT_BROKEN,
        "automation_unknown_floor_references": WEIGHT_BROKEN,
        "automation_unknown_icons": WEIGHT_AMISS,
        "automation_unknown_label_references": WEIGHT_BROKEN,
        "automation_unknown_service_references": WEIGHT_BROKEN,
        "automation_unknown_state_references": WEIGHT_AMISS,
        "automation_unknown_template_functions": WEIGHT_BROKEN,
        "automation_unknown_template_variables": WEIGHT_BROKEN,
        "automation_unknown_trigger_id_references": WEIGHT_BROKEN,
        "automation_unknown_trigger_references": WEIGHT_BROKEN,
        "automation_unknown_user_references": WEIGHT_BROKEN,
        "automation_wrong_domain_targets": WEIGHT_BROKEN,
        "scene_parts_that_cannot_work": WEIGHT_BROKEN,
        "scene_unknown_entity_references": WEIGHT_BROKEN,
        "script_limited_template_functions": WEIGHT_BROKEN,
        "script_never_true_templates": WEIGHT_BROKEN,
        "script_parts_that_cannot_work": WEIGHT_BROKEN,
        "script_settings_that_do_nothing": WEIGHT_NOTICED,
        "script_split_device_references": WEIGHT_AMISS,
        "script_state_compared_with_number": WEIGHT_BROKEN,
        "script_state_used_as_number": WEIGHT_BROKEN,
        "script_unknown_area_references": WEIGHT_BROKEN,
        "script_unknown_attribute_references": WEIGHT_AMISS,
        "script_unknown_condition_references": WEIGHT_BROKEN,
        "script_unknown_config_entry_references": WEIGHT_BROKEN,
        "script_unknown_device_references": WEIGHT_BROKEN,
        "script_unknown_entity_references": WEIGHT_BROKEN,
        "script_unknown_floor_references": WEIGHT_BROKEN,
        "script_unknown_icons": WEIGHT_AMISS,
        "script_unknown_label_references": WEIGHT_BROKEN,
        "script_unknown_service_references": WEIGHT_BROKEN,
        "script_unknown_state_references": WEIGHT_AMISS,
        "script_unknown_template_functions": WEIGHT_BROKEN,
        "script_unknown_trigger_references": WEIGHT_BROKEN,
        "script_unknown_user_references": WEIGHT_BROKEN,
        "script_wrong_domain_targets": WEIGHT_BROKEN,
        "unused_blueprints": WEIGHT_NOTICED,
    },
    Part.DASHBOARDS: {
        "energy_unknown_references": WEIGHT_BROKEN,
        "energy_unknown_solar_forecasts": WEIGHT_BROKEN,
        "lovelace_duplicate_resources": WEIGHT_BROKEN,
        "lovelace_missing_resources": WEIGHT_BROKEN,
        "lovelace_public_www_files": WEIGHT_NOTICED,
        "lovelace_unknown_area_references": WEIGHT_BROKEN,
        "lovelace_unknown_attribute_references": WEIGHT_AMISS,
        "lovelace_unknown_device_references": WEIGHT_BROKEN,
        "lovelace_unknown_entity_references": WEIGHT_BROKEN,
        "lovelace_unknown_floor_references": WEIGHT_BROKEN,
        "lovelace_unknown_label_references": WEIGHT_BROKEN,
        "lovelace_unknown_icons": WEIGHT_AMISS,
        "lovelace_unknown_service_references": WEIGHT_BROKEN,
        "lovelace_unknown_state_references": WEIGHT_AMISS,
        "lovelace_unknown_theme_references": WEIGHT_AMISS,
        "lovelace_unknown_user_references": WEIGHT_BROKEN,
        "lovelace_unknown_view_references": WEIGHT_BROKEN,
        "spook_unusable_icon_files": WEIGHT_AMISS,
    },
    Part.HELPERS: {
        "empty_areas": WEIGHT_NOTICED,
        "empty_floors": WEIGHT_NOTICED,
        "group_unknown_members": WEIGHT_BROKEN,
        "homekit_unknown_entity_references": WEIGHT_BROKEN,
        "min_max_unknown_sources": WEIGHT_BROKEN,
        "notify_unknown_group_members": WEIGHT_BROKEN,
        "orphaned_statistics": WEIGHT_NOTICED,
        "person_unknown_device_trackers": WEIGHT_BROKEN,
        "proximity_unknown_ignored_zones": WEIGHT_BROKEN,
        "proximity_unknown_tracked_entities": WEIGHT_BROKEN,
        "proximity_unknown_zone": WEIGHT_BROKEN,
        "spook_tools_not_selected": WEIGHT_NOTICED,
        "template_never_true_templates": WEIGHT_BROKEN,
        "template_unknown_area_references": WEIGHT_BROKEN,
        "template_unknown_attribute_references": WEIGHT_AMISS,
        "template_unknown_device_references": WEIGHT_BROKEN,
        "template_unknown_entity_references": WEIGHT_BROKEN,
        "template_unknown_floor_references": WEIGHT_BROKEN,
        "template_unknown_label_references": WEIGHT_BROKEN,
        "template_unknown_service_references": WEIGHT_BROKEN,
        "template_unknown_state_references": WEIGHT_AMISS,
        "unknown_area_sensors": WEIGHT_BROKEN,
        "unknown_customized_entities": WEIGHT_NOTICED,
        "unknown_engines": WEIGHT_BROKEN,
        "unknown_helper_source_references": WEIGHT_BROKEN,
        "unknown_icons": WEIGHT_AMISS,
        "unknown_integration_entities": WEIGHT_NOTICED,
        "unknown_integration_option_references": WEIGHT_BROKEN,
        "unknown_yaml_helper_sources": WEIGHT_BROKEN,
        "unused_labels": WEIGHT_NOTICED,
    },
}

_OUTSIDE_AUTOMATIONS: Final = (
    Check(
        "automations_not_loading",
        Lens.CONFIGURATION,
        WEIGHT_BROKEN,
        part=Part.AUTOMATIONS,
    ),
    Check(
        "scripts_not_loading",
        Lens.CONFIGURATION,
        WEIGHT_BROKEN,
        part=Part.AUTOMATIONS,
    ),
)

# The checks Spook reads from what Home Assistant, the Supervisor or an
# integration states, lens by lens. A cap only goes on a finding where being
# wrong is unlikely.
_OUTSIDE: Final = (
    Check(
        "integration_setup_failed", Lens.RELIABLE, WEIGHT_BROKEN, can_switch_off=True
    ),
    Check("integration_needs_reauth", Lens.RELIABLE, WEIGHT_BROKEN),
    Check("integration_missing", Lens.RELIABLE, WEIGHT_BROKEN),
    Check("repairs_from_integrations", Lens.RELIABLE, WEIGHT_BROKEN),
    Check("mesh_devices_offline", Lens.RELIABLE, WEIGHT_BROKEN, can_switch_off=True),
    Check("integration_retrying", Lens.RELIABLE, WEIGHT_AMISS, can_switch_off=True),
    Check(
        "integration_failed_unload", Lens.RELIABLE, WEIGHT_AMISS, can_switch_off=True
    ),
    Check("low_batteries", Lens.RELIABLE, WEIGHT_AMISS, can_switch_off=True),
    Check(HOME_ASSISTANT_AGE, Lens.UP_TO_DATE, WEIGHT_LOSS, can_switch_off=True),
    Check("unsupported_versions", Lens.UP_TO_DATE, WEIGHT_BROKEN),
    Check("firmware_rejected", Lens.UP_TO_DATE, WEIGHT_BROKEN),
    Check("restart_waiting", Lens.UP_TO_DATE, WEIGHT_AMISS),
    Check("reboot_waiting", Lens.UP_TO_DATE, WEIGHT_AMISS),
    Check("automatic_backup_on", Lens.RECOVERABLE, WEIGHT_BROKEN, can_switch_off=True),
    Check(
        "automatic_backup_works",
        Lens.RECOVERABLE,
        WEIGHT_LOSS,
        cap=CAP_NOT_OKAY,
        can_switch_off=True,
    ),
    Check("backup_reached_every_location", Lens.RECOVERABLE, WEIGHT_BROKEN),
    Check("backup_leaves_machine", Lens.RECOVERABLE, WEIGHT_AMISS, can_switch_off=True),
    Check("leaked_password", Lens.SECURE, WEIGHT_LOSS, cap=CAP_NOT_OKAY),
    Check("docker_exposed", Lens.SECURE, WEIGHT_LOSS, cap=CAP_NOT_OKAY),
    Check("apps_unprotected", Lens.SECURE, WEIGHT_BROKEN),
    Check("thread_default_passphrase", Lens.SECURE, WEIGHT_BROKEN),
    Check("outdated_encryption", Lens.SECURE, WEIGHT_AMISS),
    Check("supervisor_unhealthy", Lens.SYSTEM, WEIGHT_LOSS, cap=CAP_NOT_OKAY),
    Check("low_disk_space", Lens.SYSTEM, WEIGHT_LOSS, cap=CAP_NOT_OKAY),
    Check("storage_corruption", Lens.SYSTEM, WEIGHT_LOSS, cap=CAP_NOT_OKAY),
    Check("disk_wearing_out", Lens.SYSTEM, WEIGHT_BROKEN),
    Check("database", Lens.SYSTEM, WEIGHT_BROKEN),
    Check("under_voltage", Lens.SYSTEM, WEIGHT_BROKEN),
    Check("app_failed_to_start", Lens.SYSTEM, WEIGHT_AMISS),
    Check("deprecated_installation", Lens.SYSTEM, WEIGHT_AMISS),
    Check("time_not_synchronised", Lens.SYSTEM, WEIGHT_AMISS),
    # Spook's one rule about the system and not the configuration: code
    # installed on it that nothing uses.
    Check("unused_custom_integrations", Lens.SYSTEM, WEIGHT_NOTICED, spook_rule=True),
)


def _part_checks(part: Part) -> tuple[Check, ...]:
    """Return the checks of one part of the configuration lens."""
    rules = tuple(
        Check(key, Lens.CONFIGURATION, weight, part=part, spook_rule=True)
        for key, weight in _SPOOK_RULES[part].items()
    )
    if part is Part.AUTOMATIONS:
        return rules + _OUTSIDE_AUTOMATIONS

    return rules


# In lens order, and within the configuration lens in part order. When two
# caps are equally low, the one first in here is the one named.
CHECKS: Final = (
    *(check for part in Part for check in _part_checks(part)),
    *_OUTSIDE,
)

CHECKS_BY_KEY: Final = MappingProxyType({check.key: check for check in CHECKS})
