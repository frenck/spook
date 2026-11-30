"""The other repairs read their templates with the template reader too.

Attributes, states, devices, areas, floors and labels, trigger IDs, users,
and what is no entity ID: each through an entry point of
`template_reading` for a whole configuration, sharing the walk and the
readings of `async_entity_ids_in_configuration`. First what those entry
points do around the reading, then each repair in a real Home Assistant,
with a template the old reader got wrong and the new one gets right.
"""

# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from homeassistant.components.light import LightEntity

from custom_components.spook import configuration_cache, template_reading
from custom_components.spook.action_extraction import (
    extract_not_entity_ids_from_config,
)
from custom_components.spook.configuration_cache import reading_for
from custom_components.spook.ectoplasms.automation.repairs.unknown_attribute_references import (
    SpookRepair as AttributeRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_device_references import (
    SpookRepair as DeviceRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_entity_references import (
    SpookRepair as EntityRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_label_references import (
    SpookRepair as LabelRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_state_references import (
    SpookRepair as StateRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_trigger_id_references import (
    SpookRepair as TriggerIdRepair,
)
from custom_components.spook.ectoplasms.automation.repairs.unknown_user_references import (
    SpookRepair as UserRepair,
)
from custom_components.spook.reference_extraction import (
    extract_attribute_references_from_config,
    extract_state_references_from_config,
)
from custom_components.spook.template_extraction import (
    extract_attribute_pairs_from_template,
    extract_device_ids_from_config,
    extract_registry_lookups_from_config,
    extract_state_pairs_from_template,
    extract_trigger_ids_from_template,
    extract_user_ids_from_template,
)
from custom_components.spook.template_reading import (
    attribute_pairs_in_configuration,
    device_ids_in_configuration,
    not_entity_ids_in_configuration,
    registry_lookups_in_configuration,
    state_pairs_in_configuration,
    trigger_ids_in_configuration,
    user_ids_in_configuration,
)
from custom_components.spook.trigger_ids import checked_trigger_ids
from custom_components.spook.user_references import extract_user_ids_from_config
from tests.entity_objects import give_entity_objects
from tests.repair_helpers import (
    async_issue_about,
    async_removed_user_id,
    async_setup_haunted_automation,
)

if TYPE_CHECKING:
    import pytest

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from custom_components.spook.repairs import AbstractSpookRepair

BOO = {"trigger": "event", "event_type": "boo"}

# Shaped like a device ID, and in no registry.
_GHOST_DEVICE = "0123456789abcdef0123456789abcdef"


def _when(template: str) -> dict[str, Any]:
    """Return a template condition."""
    return {"condition": "template", "value_template": template}


async def test_every_view_reads_a_configuration() -> None:
    """Each entry point reads every template, with what the configuration gives."""
    config = {
        "variables": {
            "lamp": "light.kitchen",
            "device": _GHOST_DEVICE,
            "room": "Attic",
            "wanted": "motion",
            "user": "abc123",
        },
        "conditions": [
            _when("{{ state_attr(lamp, 'brightness') }}"),
            _when("{{ is_state(lamp, 'on') }}"),
            _when("{{ device_attr(device, 'name') }}"),
            _when("{{ area_entities(room) }}"),
            _when("{{ trigger.id == wanted }}"),
            _when("{{ context.user_id == user }}"),
            _when("{{ states('cover.blind.position') }}"),
        ],
    }

    assert attribute_pairs_in_configuration(config) == {("light.kitchen", "brightness")}
    assert state_pairs_in_configuration(config) == {("light.kitchen", "on")}
    assert device_ids_in_configuration(config) == {_GHOST_DEVICE}
    assert registry_lookups_in_configuration(config, "areas") == {"Attic"}
    assert trigger_ids_in_configuration(config) == {"motion"}
    assert user_ids_in_configuration(config) == {"abc123"}
    assert not_entity_ids_in_configuration(config) == {"cover.blind.position"}


def test_the_names_handed_in_hide_the_lookup() -> None:
    """A name the whole configuration gives is not Home Assistant's lookup."""
    template = "{{ device_attr('" + _GHOST_DEVICE + "', 'name') }}"

    assert device_ids_in_configuration(template) == {_GHOST_DEVICE}
    assert not device_ids_in_configuration(template, frozenset({"device_attr"}))


def test_nothing_in_nothing() -> None:
    """An empty configuration, or none, names nothing."""
    for config in ({}, None, ""):
        assert attribute_pairs_in_configuration(config) == set()
        assert not_entity_ids_in_configuration(config) == set()


def test_every_view_shares_one_reading(monkeypatch: pytest.MonkeyPatch) -> None:
    """A configuration read for several views reads each template once."""
    read: list[str] = []
    original = template_reading.read_template
    remembered: dict[tuple[str, frozenset[str]], Any] = {}

    def _counting(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        if (template, shadowed) not in remembered:
            read.append(template)
            remembered[template, shadowed] = original(template, shadowed)
        return remembered[template, shadowed]

    monkeypatch.setattr(template_reading, "_remembered_reading", _counting)
    template = "{{ is_state('light.kitchen', 'on') }}"
    config = {"conditions": [_when(template), _when(template)]}

    attribute_pairs_in_configuration(config)
    state_pairs_in_configuration(config)
    device_ids_in_configuration(config)
    registry_lookups_in_configuration(config, "labels")
    trigger_ids_in_configuration(config)
    user_ids_in_configuration(config)
    not_entity_ids_in_configuration(config)

    assert read == [template]


def test_one_template_cannot_take_the_rest_down(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Should the reader raise all the same, the other templates are still read."""
    original = template_reading.read_template

    def _breaking(template: str, shadowed: frozenset[str] = frozenset()) -> Any:
        if "broken" in template:
            msg = "spooked"
            raise RuntimeError(msg)
        return original(template, shadowed)

    monkeypatch.setattr(template_reading, "_remembered_reading", _breaking)
    config = {
        "first": "{{ is_state('sensor.broken', 'on') }}",
        "second": "{{ is_state('sensor.fine', 'on') }}",
    }

    with caplog.at_level(logging.DEBUG, logger="custom_components.spook"):
        assert state_pairs_in_configuration(config) == {("sensor.fine", "on")}

    assert "Failed to read the template" in caplog.text
    assert all(record.levelno == logging.DEBUG for record in caplog.records)


async def test_nothing_read_for_one_round_is_kept_with_the_automation(
    hass: HomeAssistant,
) -> None:
    """What a round puts together to read is not remembered with its owner.

    The automation's own configuration, and the copies made of it once, are
    kept with it. A copy made anew every round, like the part after the
    triggers `checked_trigger_ids` reads, or each template the walk for what
    is no entity ID hands over on its own, would pile up for as long as the
    automation lives.
    """

    class _Owner:  # pylint: disable=too-few-public-methods
        """Something to keep readings with, like an automation."""

    def _a_round(config: dict[str, Any]) -> None:
        extract_attribute_references_from_config(config)
        extract_state_references_from_config(config)
        extract_user_ids_from_config(config)
        extract_not_entity_ids_from_config(hass, config)
        # Its answer is remembered, so a round reads it only once. Asked
        # past that, it makes the copy it reads every time.
        checked_trigger_ids.__wrapped__(config)  # type: ignore[attr-defined]

    owner = _Owner()
    config = {
        "variables": {"lamp": "light.kitchen"},
        "triggers": [BOO],
        "conditions": [
            _when("{{ is_state(lamp, 'on') and trigger.id == 'boo' }}"),
            _when("{{ states('cover.blind.position') }}"),
        ],
        "actions": [{"enabled": False, "action": "light.turn_on"}],
    }

    def _kept() -> int:
        readings = configuration_cache._READINGS.get(owner, {})
        return sum(len(kept) for kept in readings.values())

    with reading_for(owner):
        _a_round(config)
        after_one = _kept()
        for _ in range(3):
            _a_round(config)

    assert after_one
    assert _kept() == after_one


async def _inspected(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    repair: type[AbstractSpookRepair],
    issue_id: str,
    placeholder: str,
) -> str | None:
    """Inspect with a repair, and return what its issue lists, if there is one."""
    await repair(hass).async_inspect()

    if (issue := async_issue_about(issue_registry, issue_id)) is None:
        return None
    assert issue.translation_placeholders
    return issue.translation_placeholders[placeholder]


async def test_the_attribute_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A loop over a list of the automation's variables reads each item.

    The old reader missed it: it only reads a literal in the call (corpus
    `namespace-loop-over-variable-list-with-secret`).
    """
    template = "{% for lamp in lamps %}{{ state_attr(lamp, 'Brightness') }}{% endfor %}"
    assert not extract_attribute_pairs_from_template(template)

    hass.states.async_set("light.kitchen", "on", {"brightness": 255})
    await async_setup_haunted_automation(
        hass,
        [BOO],
        conditions=[_when(template)],
        variables={"lamps": ["light.kitchen"]},
    )

    assert await _inspected(
        hass,
        issue_registry,
        AttributeRepair,
        "automation_unknown_attribute_references_automation.haunted",
        "attributes",
    ) == ("- `Brightness` of `light.kitchen` (did you mean `brightness`?)")


async def test_the_state_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A name set to a state, then compared, holds the state to that.

    The old reader missed it: it only reads the lookup and the comparison
    written together (corpus `template-condition-yaml-pasted`).
    """
    template = "{% set lamp = states('light.kitchen') %}{{ lamp == 'On' }}"
    assert not extract_state_pairs_from_template(template)

    give_entity_objects(hass, "light.kitchen", kind=LightEntity)
    hass.states.async_set("light.kitchen", "off")
    await async_setup_haunted_automation(hass, [BOO], conditions=[_when(template)])

    assert await _inspected(
        hass,
        issue_registry,
        StateRepair,
        "automation_unknown_state_references_automation.haunted",
        "states",
    ) == ("- `On` for `light.kitchen` (did you mean `on`?)")


async def test_the_device_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A name the template sets to a device ID is that device ID.

    The old reader missed it (matrix row `device_id_set_and_looked_up`).
    """
    template = (
        f"{{% set lamp = '{_GHOST_DEVICE}' %}}{{{{ device_attr(lamp, 'name') }}}}"
    )
    assert not extract_device_ids_from_config(template)

    await async_setup_haunted_automation(hass, [BOO], conditions=[_when(template)])

    assert await _inspected(
        hass,
        issue_registry,
        DeviceRepair,
        "automation_unknown_device_references_automation.haunted",
        "devices",
    ) == (f"- `{_GHOST_DEVICE}`")


async def test_the_label_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A branch that never runs looks up nothing; a variable's label is looked up.

    The old reader got both wrong: it read the lookup under `if false`
    (matrix row `a_label_lookup_under_if_false`), and missed the label a
    variable gives (matrix row
    `label_entities_of_a_variable_of_the_configuration`).
    """
    template = (
        "{% if false %}{{ label_entities('Dead') }}{% endif %}"
        "{{ label_entities(label) | count }}"
    )
    config = {"variables": {"label": "Phantom"}, "conditions": [_when(template)]}
    assert extract_registry_lookups_from_config(config, "labels") == {"Dead"}

    await async_setup_haunted_automation(hass, [BOO], **config)

    assert await _inspected(
        hass,
        issue_registry,
        LabelRepair,
        "automation_unknown_label_references_automation.haunted",
        "labels",
    ) == ("- `Phantom`")


async def test_the_trigger_id_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A branch that never runs compares nothing; a variable's ID is compared.

    The old reader got both wrong (matrix rows
    `trigger_id_in_a_constant_false_branch` and
    `trigger_id_held_against_a_variable_of_the_automation`).
    """
    template = (
        "{% if false %}{{ trigger.id == 'dead' }}{% endif %}{{ trigger.id == wanted }}"
    )
    assert extract_trigger_ids_from_template(template) == {"dead"}

    await async_setup_haunted_automation(
        hass,
        [{**BOO, "id": "arrived"}],
        conditions=[_when(template)],
        variables={"wanted": "ghost"},
    )

    assert await _inspected(
        hass,
        issue_registry,
        TriggerIdRepair,
        "automation_unknown_trigger_id_references_automation.haunted",
        "trigger_ids",
    ) == ("- `ghost`")


async def test_the_user_repair_reports_what_the_reader_finds(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """A name set to the user of the run, then compared, holds the user to that.

    The old reader missed it (matrix row `the_user_of_the_run_set_to_a_name`).
    """
    removed = await async_removed_user_id(hass)
    template = f"{{% set user = context.user_id %}}{{{{ user == '{removed}' }}}}"
    assert not extract_user_ids_from_template(template)

    await async_setup_haunted_automation(hass, [BOO], conditions=[_when(template)])

    assert await _inspected(
        hass,
        issue_registry,
        UserRepair,
        "automation_unknown_user_references_automation.haunted",
        "users",
    ) == (f"- `{removed}`")


async def test_the_entity_repair_reports_what_is_no_entity_id(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Text `expand` is handed is one entity ID, commas and all.

    The old reader missed it (matrix row
    `expand_of_comma_separated_entity_ids`): `expand` finds nothing for it.
    """
    template = "{{ expand('light.kitchen, light.hallway') | count }}"
    hass.states.async_set("light.kitchen", "on")
    hass.states.async_set("light.hallway", "on")

    await async_setup_haunted_automation(hass, [BOO], conditions=[_when(template)])

    assert await _inspected(
        hass,
        issue_registry,
        EntityRepair,
        "automation_unknown_entity_references_automation.haunted",
        "entities",
    ) == ("- `light.kitchen, light.hallway` (not an entity ID)")
