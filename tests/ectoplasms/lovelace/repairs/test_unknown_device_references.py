# pylint: disable=duplicate-code  # Mirrors test_unknown_area_references by design.
"""Tests for the Lovelace unknown device references repair."""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from custom_components.spook.dashboards.extraction import (
    extract_devices_from_dashboard_node,
)
from custom_components.spook.writing.draft_checking import async_check_draft
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_device_references import (
    SpookRepair,
)
from homeassistant.helpers import area_registry as ar
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import MockConfigEntry
import pytest
from tests.device_registry_helpers import simulate_composite_split
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import device_registry as dr, issue_registry as ir

# Shaped like the IDs the device registry hands out, which is all a dashboard
# repair reports: anything else under `device_id` is somebody else's.
_GHOST = "0a1b2c3d4e5f60718293a4b5c6d7e8f9"
_OTHER_GHOST = "1b2c3d4e5f60718293a4b5c6d7e8f90a"
_PRE_SPLIT = "2c3d4e5f60718293a4b5c6d7e8f90a1b"


async def test_an_unknown_device_in_a_target_reaches_nothing(
    hass: HomeAssistant,
) -> None:
    """Test the premise: a target with a device nobody knows reaches no entity.

    Home Assistant resolves a target to entities before performing the action
    on them. A device ID it does not know resolves to none, so the action runs
    on nothing, and nobody is told. What the same call does with an entity
    shows the call itself works.
    """
    assert await async_setup_component(
        hass, "input_boolean", {"input_boolean": {"hallway": {"initial": False}}}
    )

    await hass.services.async_call(
        "input_boolean",
        "turn_on",
        target={"device_id": _GHOST},
        blocking=True,
    )
    assert hass.states.get("input_boolean.hallway").state == "off"

    await hass.services.async_call(
        "input_boolean",
        "turn_on",
        target={"entity_id": "input_boolean.hallway"},
        blocking=True,
    )
    assert hass.states.get("input_boolean.hallway").state == "on"


def _perform(target: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """Return a button that performs an action on this target."""
    return {
        "type": "button",
        "tap_action": {
            "action": "perform-action",
            "perform_action": "light.turn_on",
            "target": target,
            **extra,
        },
    }


@pytest.mark.parametrize("value", [_GHOST, [_GHOST]], ids=["string", "list"])
@pytest.mark.parametrize(
    "node",
    [
        pytest.param(lambda value: _perform({"device_id": value}), id="perform-action"),
        pytest.param(
            lambda value: {
                "type": "button",
                "hold_action": {
                    "action": "call-service",
                    "service": "light.turn_on",
                    "target": {"device_id": value},
                },
            },
            id="call-service under another key",
        ),
        pytest.param(
            lambda value: {
                "type": "custom:some-card",
                "double_click": {
                    "action": "perform-action",
                    "perform_action": "light.turn_on",
                    "target": {"device_id": value},
                },
            },
            id="custom name for the action",
        ),
        pytest.param(
            lambda value: {
                "type": "picture-elements",
                "elements": [
                    {
                        "type": "service-button",
                        "service": "light.turn_on",
                        "target": {"device_id": value},
                    },
                ],
            },
            id="service-button element",
        ),
        pytest.param(
            lambda value: {
                "type": "action-button",
                "action": "light.turn_on",
                "target": {"device_id": value},
            },
            id="action-button element",
        ),
        pytest.param(
            lambda value: {"type": "logbook", "target": {"device_id": value}},
            id="logbook card",
        ),
        pytest.param(
            lambda value: _perform(
                {"label_id": "lights", "exclude": {"device_id": value}}
            ),
            id="perform-action exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "service-button",
                "service": "light.turn_on",
                "target": {"area_id": "hallway", "exclude": {"device_id": value}},
            },
            id="service-button element exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "logbook",
                "target": {
                    "entity_id": "light.kitchen",
                    "exclude": {"device_id": value},
                },
            },
            id="logbook card exclude",
        ),
        pytest.param(
            lambda value: {
                "sections": [
                    {"strategy": {"type": "entities", "target": {"device_id": value}}}
                ],
            },
            id="entities section strategy",
        ),
        pytest.param(
            lambda value: {
                "sections": [
                    {
                        "strategy": {
                            "type": "entities",
                            "target": {
                                "area_id": "kitchen",
                                "exclude": {"device_id": value},
                            },
                        },
                    },
                ],
            },
            id="entities section strategy exclude",
        ),
        pytest.param(
            lambda value: {
                "type": "tile",
                "entity": "light.kitchen",
                "visibility": [
                    {"condition": "location", "target": {"device_id": value}}
                ],
            },
            id="location condition",
        ),
        pytest.param(
            lambda value: {
                "type": "conditional",
                "conditions": [
                    {
                        "condition": "not",
                        "conditions": [
                            {
                                "condition": "location",
                                "target": {
                                    "area_id": "home",
                                    "exclude": {"device_id": value},
                                },
                            },
                        ],
                    },
                ],
                "card": {"type": "markdown", "content": "Away"},
            },
            id="location condition exclude, nested",
        ),
    ],
)
def test_every_target_the_frontend_reads_is_read(node: Any, value: Any) -> None:
    """Test a device is found in every target the frontend reads one from."""
    assert extract_devices_from_dashboard_node(node(value)) == {_GHOST}


def test_the_device_section_strategy_names_its_device() -> None:
    """Test the device section strategy's own `device_id` is read.

    The frontend looks it up as is, so only a single string is a device.
    """
    view = {
        "sections": [
            {"strategy": {"type": "device", "device_id": _GHOST}},
            {"strategy": {"type": "device", "device_id": [_OTHER_GHOST]}},
        ],
    }

    assert extract_devices_from_dashboard_node(view) == {_GHOST}


def test_only_the_targets_the_frontend_reads_are_read() -> None:
    """Test a `device_id` anywhere the frontend does not read a target is left alone.

    The data of an action goes to it as is, and some integrations take a
    `device_id` there meaning their own hardware. The call-service row passes
    its data only, so a `target` on one goes nowhere. The entities card says
    `type: entities` like the strategy, and takes no target. A button element
    without a target takes only the IDs at the top of its data, never an
    `exclude` in there. Nor does a `device` strategy take its ID in a target.
    """
    view = {
        "cards": [
            _perform({"entity_id": "light.kitchen"}, data={"device_id": _GHOST}),
            {
                "type": "button",
                "tap_action": {
                    "action": "perform-action",
                    "perform_action": "light.turn_on",
                    "service_data": {"device_id": _GHOST},
                },
            },
            {
                "type": "entities",
                "entities": [
                    {
                        "type": "call-service",
                        "name": "Hallway",
                        "action": "light.turn_on",
                        "target": {"device_id": _GHOST},
                    },
                ],
                "target": {"device_id": _GHOST},
            },
            {
                "type": "service-button",
                "service": "light.turn_on",
                "data": {
                    "entity_id": "light.kitchen",
                    "exclude": {"device_id": _GHOST},
                },
            },
            {"type": "custom:some-card", "device_id": _GHOST},
            {"type": "custom:some-card", "target": {"device_id": _GHOST}},
            {"type": "markdown", "content": "Hi", "device_id": _GHOST},
        ],
        "sections": [
            {"strategy": {"type": "device", "target": {"device_id": _GHOST}}},
            {"type": "grid", "device_id": _GHOST},
        ],
    }

    assert extract_devices_from_dashboard_node(view) == set()


def test_a_button_element_without_a_target_targets_its_data() -> None:
    """Test a button element without a target uses the IDs in its data.

    The frontend builds the target out of `service_data`, or failing that
    `data`, when there is no `target`. With one, the data is only data.
    """
    element = {"type": "service-button", "service": "light.turn_on"}

    assert extract_devices_from_dashboard_node(
        {**element, "service_data": {"device_id": _GHOST}}
    ) == {_GHOST}
    assert extract_devices_from_dashboard_node(
        {**element, "data": {"device_id": _GHOST}}
    ) == {_GHOST}
    assert extract_devices_from_dashboard_node(
        {
            **element,
            "service_data": {"device_id": _GHOST},
            "data": {"device_id": _OTHER_GHOST},
        }
    ) == {_GHOST}
    assert (
        extract_devices_from_dashboard_node(
            {
                **element,
                "target": {"entity_id": "light.kitchen"},
                "data": {"device_id": _GHOST},
            }
        )
        == set()
    )


def test_a_logbook_card_with_entities_ignores_its_target() -> None:
    """Test the target of a logbook card that lists `entities` is not read.

    The frontend shows the older `entities` and never looks at the target,
    and an empty list makes it an error card.
    """
    target = {"device_id": _GHOST}

    assert (
        extract_devices_from_dashboard_node(
            {"type": "logbook", "entities": ["light.kitchen"], "target": target}
        )
        == set()
    )
    assert (
        extract_devices_from_dashboard_node(
            {"type": "logbook", "entities": [], "target": target}
        )
        == set()
    )


def test_templates_and_placeholders_are_no_devices() -> None:
    """Test what is filled in later, or is a pattern, is not looked up."""
    placeholders = ["[[device]]", "[[[ return 'x' ]]]", "${device}", "{{ device }}"]

    assert (
        extract_devices_from_dashboard_node(
            {
                "cards": [
                    _perform({"device_id": placeholders}),
                    *(
                        {"type": "logbook", "target": {"device_id": placeholder}}
                        for placeholder in placeholders
                    ),
                ],
            }
        )
        == set()
    )


def test_a_matcher_is_not_read_as_a_target() -> None:
    """Test what is under a `filter` picks entities, and names no target."""
    card = {
        "type": "custom:auto-entities",
        "filter": {"include": [{"device": "Kitchen", "target": {"device_id": _GHOST}}]},
        "card": {"type": "entities"},
    }

    assert extract_devices_from_dashboard_node(card) == set()


def _dashboard(url_path: str, config: dict[str, Any]) -> SimpleNamespace:
    """Return a stored dashboard with this config."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the dashboard config."""
        del force
        return config

    return SimpleNamespace(
        url_path=url_path, config={"title": url_path}, async_load=async_load
    )


def _known_device(
    hass: HomeAssistant, device_registry: dr.DeviceRegistry, name: str
) -> dr.DeviceEntry:
    """Return a device Home Assistant knows."""
    entry = MockConfigEntry(domain="test", title=name)
    entry.add_to_hass(hass)
    return device_registry.async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("test", name)}
    )


async def test_unknown_device_creates_issue(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a dashboard targeting a device nobody knows is reported, and where."""
    known = _known_device(hass, device_registry, "hallway")

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {"path": "home", "cards": [_perform({"device_id": known.id})]},
                    {
                        "path": "kitchen",
                        "cards": [
                            _perform({"device_id": [known.id, _GHOST]}),
                            {"type": "logbook", "target": {"device_id": _OTHER_GHOST}},
                        ],
                    },
                ],
            },
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )
    assert issue
    assert issue.translation_placeholders == {
        "devices": f"- `{_GHOST}`\n- `{_OTHER_GHOST}`",
        "dashboard": "lovelace",
        "edit": "/lovelace/kitchen?edit=1",
    }


async def test_issue_goes_once_the_device_is_back(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the issue is cleaned up when the device it names is known again.

    A device removed and added again by the same integration gets its old ID
    back from the registry.
    """
    device = _known_device(hass, device_registry, "hallway")
    device_registry.async_remove_device(device.id)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace", {"views": [{"cards": [_perform({"device_id": device.id})]}]}
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )

    restored = device_registry.async_get_or_create(
        config_entry_id=device.config_entry_id,
        identifiers={("test", "hallway")},
    )
    assert restored.id == device.id

    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    assert (
        async_issue_about(issue_registry, "lovelace_unknown_device_references_lovelace")
        is None
    )


async def test_a_split_device_old_id_is_not_reported(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the ID a device had before Home Assistant split it still counts.

    Home Assistant still resolves it to the devices it was split into, so the
    target keeps working.
    """
    split = _known_device(hass, device_registry, "split")
    simulate_composite_split(device_registry, split, _PRE_SPLIT)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace", {"views": [{"cards": [_perform({"device_id": _PRE_SPLIT})]}]}
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    assert (
        async_issue_about(issue_registry, "lovelace_unknown_device_references_lovelace")
        is None
    )


@pytest.mark.parametrize(
    ("card", "reported"),
    [
        pytest.param(
            {"type": "logbook", "target": {"device_id": _PRE_SPLIT}},
            False,
            id="logbook card maps it",
        ),
        pytest.param(
            {
                "type": "logbook",
                "target": {
                    "entity_id": "light.kitchen",
                    "exclude": {"device_id": _PRE_SPLIT},
                },
            },
            True,
            id="logbook card exclude, which it does not map",
        ),
        pytest.param(
            {
                "type": "tile",
                "entity": "light.kitchen",
                "visibility": [
                    {
                        "condition": "location",
                        "entity": "person.frenck",
                        "target": {"device_id": _PRE_SPLIT},
                    },
                ],
            },
            True,
            id="location condition",
        ),
    ],
)
async def test_a_split_device_old_id_where_the_browser_looks(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
    card: dict[str, Any],
    *,
    reported: bool,
) -> None:
    """Test an old split ID is reported only where the browser looks it up.

    The logbook card maps it to the devices it was split into. The location
    condition, like the section strategies, looks it up in the devices the
    registry lists, and finds nothing.
    """
    split = _known_device(hass, device_registry, "split")
    simulate_composite_split(device_registry, split, _PRE_SPLIT)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard("lovelace", {"views": [{"cards": [card]}]}),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )
    assert (issue is not None) is reported


async def test_a_split_device_old_id_in_a_section_strategy_is_reported(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an old split ID in a section strategy is reported.

    The device strategy looks its device up as is, and the entities strategy
    resolves its target against the devices the registry lists. Neither knows
    the ID a device had before the split.
    """
    split = _known_device(hass, device_registry, "split")
    simulate_composite_split(device_registry, split, _PRE_SPLIT)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {
                        "type": "sections",
                        "sections": [
                            {"strategy": {"type": "device", "device_id": _PRE_SPLIT}},
                        ],
                    },
                ],
            },
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )
    assert issue is not None
    assert _PRE_SPLIT in issue.translation_placeholders["devices"]


async def test_a_split_device_old_id_opens_the_view_where_it_fails(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the edit link opens the view where the old split ID fails.

    On the first view it is in an action, which still works. The second
    view's location condition is where it finds nothing.
    """
    split = _known_device(hass, device_registry, "split")
    simulate_composite_split(device_registry, split, _PRE_SPLIT)

    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "lovelace": _dashboard(
            "lovelace",
            {
                "views": [
                    {"path": "home", "cards": [_perform({"device_id": _PRE_SPLIT})]},
                    {
                        "path": "away",
                        "cards": [
                            {
                                "type": "tile",
                                "entity": "light.kitchen",
                                "visibility": [
                                    {
                                        "condition": "location",
                                        "entity": "person.frenck",
                                        "target": {"device_id": _PRE_SPLIT},
                                    },
                                ],
                            },
                        ],
                    },
                ],
            },
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )
    assert issue is not None
    assert issue.translation_placeholders["edit"] == "/lovelace/away?edit=1"


async def test_a_strategy_dashboard_opens_its_first_view(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a device in the options of a dashboard strategy points at view 0.

    A dashboard run by a strategy stores no views to point at; the views it
    makes open from the first one.
    """
    repair = SpookRepair(hass)
    repair._dashboards = {  # noqa: SLF001
        "custom": _dashboard(
            "custom",
            {
                "strategy": {
                    "type": "custom:my-strategy",
                    "sections": [{"strategy": {"type": "device", "device_id": _GHOST}}],
                },
            },
        ),
    }

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_custom"
    )
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["devices"] == f"- `{_GHOST}`"
    assert issue.translation_placeholders["edit"] == "/custom/0?edit=1"


@pytest.mark.parametrize(
    ("event_data", "worth_a_look"),
    [
        ({"action": "create", "device_id": _GHOST}, True),
        ({"action": "remove", "device_id": _GHOST, "device": {}}, True),
        (
            {"action": "update", "device_id": _GHOST, "changes": {"name": "Old"}},
            False,
        ),
        (
            {
                "action": "update",
                "device_id": _GHOST,
                "changes": {"composite_device_id": None},
            },
            True,
        ),
    ],
    ids=["created", "removed", "renamed", "split"],
)
def test_only_a_device_coming_or_going_is_worth_a_look(
    hass: HomeAssistant, event_data: Any, *, worth_a_look: bool
) -> None:
    """Test a device registry event is only worth a look when it can change what is known."""
    repair = SpookRepair(hass)

    assert (
        repair._device_registry_event_worth_a_look(event_data)  # noqa: SLF001
        is worth_a_look
    )


async def _devices_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, views: list[dict[str, Any]]
) -> dict[str, str] | None:
    """Inspect a dashboard with these views, and return the issue's placeholders."""
    repair = SpookRepair(hass)
    repair._dashboards = {"lovelace": _dashboard("lovelace", {"views": views})}  # noqa: SLF001

    await repair._async_inspect_with_cleanup()  # noqa: SLF001

    issue = async_issue_about(
        issue_registry, "lovelace_unknown_device_references_lovelace"
    )
    return issue.translation_placeholders if issue else None


def _markdown(content: str) -> dict[str, Any]:
    """Return a markdown card with this template."""
    return {"type": "markdown", "content": content}


@pytest.mark.parametrize(
    "content",
    [
        f"{{{{ device_attr('{_GHOST}', 'name') }}}}",
        f"{{{{ device_entities('{_GHOST}') | count }}}}",
        f"{{{{ is_device_attr('{_GHOST}', 'model', 'X') }}}}",
        f"{{{{ device_name('{_GHOST}') }}}}",
    ],
    ids=["device-attr", "device-entities", "is-device-attr", "device-name"],
)
async def test_a_missing_device_in_a_markdown_card_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test a device the markdown card's template looks up, gone, is reported.

    On the view that holds the card, nested in a stack.
    """
    placeholders = await _devices_reported(
        hass,
        issue_registry,
        [
            {"path": "home", "cards": []},
            {
                "path": "hall",
                "cards": [{"type": "vertical-stack", "cards": [_markdown(content)]}],
            },
        ],
    )

    assert placeholders
    assert placeholders["devices"] == f"- `{_GHOST}`"
    assert placeholders["edit"] == "/lovelace/hall?edit=1"


@pytest.mark.parametrize(
    "content",
    [
        "{{ device_attr(config.device, 'name') }}",
        f"{{{{ device_attr('{_GHOST[:16]}' ~ '{_GHOST[16:]}', 'name') }}}}",
        "{{ device_attr('[[device]]', 'name') }}",
        "{{ device_name('Hallway sensor') }}",
        f"{{% raw %}}{{{{ device_attr('{_GHOST}', 'name') }}}}{{% endraw %}}",
        f"No template, just {_GHOST}",
    ],
    ids=["config", "worked-out", "placeholder", "name", "raw", "plain"],
)
async def test_what_a_markdown_card_is_not_sure_of_is_left_alone(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry, content: str
) -> None:
    """Test only a device ID typed whole into a lookup is judged.

    `device_name` takes an entity ID too: a value without the shape of a
    device ID is no device ID there.
    """
    assert (
        await _devices_reported(hass, issue_registry, [{"cards": [_markdown(content)]}])
        is None
    )


async def test_a_known_or_split_device_in_a_markdown_card_is_fine(
    hass: HomeAssistant,
    device_registry: dr.DeviceRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a device that is there, or the ID it was split from, is not reported."""
    known = _known_device(hass, device_registry, "hallway")
    split = _known_device(hass, device_registry, "split")
    simulate_composite_split(device_registry, split, _PRE_SPLIT)

    content = (
        f"{{{{ device_attr('{known.id}', 'name') }}}}"
        f"{{{{ device_attr('{_PRE_SPLIT}', 'name') }}}}"
    )

    assert (
        await _devices_reported(hass, issue_registry, [{"cards": [_markdown(content)]}])
        is None
    )


async def test_a_draft_markdown_card_is_checked_for_devices(
    hass: HomeAssistant,
) -> None:
    """Test a draft markdown card gets the same answer as the repair."""
    found = await async_check_draft(
        hass,
        "dashboard",
        _markdown(f"{{{{ device_attr('{_GHOST}', 'name') }}}}"),
    )

    assert found == {"devices": [_GHOST]}


@pytest.mark.parametrize(
    "root",
    [
        {"views": [{"path": "home", "cards": []}]},
        {"strategy": {"type": "original-states"}},
    ],
    ids=["views", "strategy"],
)
async def test_a_draft_dashboard_reads_only_its_views_for_markdown_devices(
    hass: HomeAssistant, root: dict[str, Any]
) -> None:
    """Test a card kept at the root of a draft dashboard is not judged there.

    Like decluttering-card's `decluttering_templates`: only drawn, and read,
    where a view uses it.
    """
    template = _markdown(f"{{{{ device_attr('{_GHOST}', 'name') }}}}")

    found = await async_check_draft(
        hass,
        "dashboard",
        {"decluttering_templates": {"hall": {"card": template}}, **root},
    )

    assert "devices" not in found


async def test_a_draft_card_with_a_views_option_is_read_whole(
    hass: HomeAssistant,
) -> None:
    """Test a custom card with options named like a dashboard's is still a card."""
    template = _markdown(f"{{{{ device_attr('{_GHOST}', 'name') }}}}")

    found = await async_check_draft(
        hass,
        "dashboard",
        {"type": "custom:mine", "views": [], "cards": [template]},
    )

    assert found == {"devices": [_GHOST]}


# An area made before Home Assistant named areas after themselves: its ID is
# a `uuid4().hex`, the shape of a device ID. #3260.
_OLD_AREA = "eedfe82c786c265b8dcf4e5c9a8bd625"


def _old_area(hass: HomeAssistant) -> None:
    """Make an area with an ID like the ones Home Assistant once handed out."""
    area_registry = ar.async_get(hass)
    with patch.object(area_registry, "_generate_id", return_value=_OLD_AREA):
        area_registry.async_create("Dachboden")


# Written out whole, so the reader differential reads it too.
_OLD_AREA_CARD = {
    "type": "markdown",
    "content": (
        "{{ area_name('eedfe82c786c265b8dcf4e5c9a8bd625') }}"
        " {{ labels('eedfe82c786c265b8dcf4e5c9a8bd625') }}"
    ),
}


async def test_an_old_area_in_a_markdown_card_is_no_device(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an area's ID handed to `area_name` or `labels` is the area."""
    _old_area(hass)

    assert (
        await _devices_reported(hass, issue_registry, [{"cards": [_OLD_AREA_CARD]}])
        is None
    )
    assert "devices" not in await async_check_draft(hass, "dashboard", _OLD_AREA_CARD)


async def test_an_old_area_in_a_markdown_device_lookup_is_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test an area's ID where only a device ID goes is still reported."""
    _old_area(hass)
    content = f"{{{{ area_name('{_OLD_AREA}') }}}}{{{{ device_attr('{_OLD_AREA}', 'name') }}}}"

    placeholders = await _devices_reported(
        hass, issue_registry, [{"cards": [_markdown(content)]}]
    )

    assert placeholders
    assert placeholders["devices"] == f"- `{_OLD_AREA}`"
    assert await async_check_draft(hass, "dashboard", _markdown(content)) == {
        "devices": [_OLD_AREA]
    }


async def test_a_gone_device_handed_to_area_name_is_still_reported(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test a device ID no area and no device has is reported."""
    placeholders = await _devices_reported(
        hass,
        issue_registry,
        [{"cards": [_markdown(f"{{{{ area_name('{_GHOST}') }}}}")]}],
    )

    assert placeholders
    assert placeholders["devices"] == f"- `{_GHOST}`"


async def test_the_view_to_open_is_where_the_old_area_is_no_area(
    hass: HomeAssistant, issue_registry: ir.IssueRegistry
) -> None:
    """Test the edit link skips a view where the area's ID is the area.

    `area_name` on the first view finds the area. `device_attr` on the
    second finds no device: that is the view to open.
    """
    _old_area(hass)

    placeholders = await _devices_reported(
        hass,
        issue_registry,
        [
            {
                "path": "attic",
                "cards": [_markdown(f"{{{{ area_name('{_OLD_AREA}') }}}}")],
            },
            {
                "path": "hall",
                "cards": [_markdown(f"{{{{ device_attr('{_OLD_AREA}', 'name') }}}}")],
            },
        ],
    )

    assert placeholders
    assert placeholders["edit"] == "/lovelace/hall?edit=1"
