"""One ignore for Spook's panel and the editor."""

# A look of a repair is a private method, and it is what files the issues.
# ruff: noqa: SLF001
# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.config import async_hass_config_yaml
from homeassistant.helpers import (
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components import spook
from custom_components.spook.base.settings import async_get_settings
from custom_components.spook.const import DOMAIN, SPOOK_ROOT
from custom_components.spook.ectoplasms.automation.repairs import (
    unknown_device_references,
    unknown_entity_references,
)
from custom_components.spook.ectoplasms.lovelace.repairs import (
    unknown_entity_references as unknown_dashboard_entity_references,
)
from custom_components.spook.ectoplasms.script.repairs import (
    unknown_service_references,
)
from custom_components.spook.ectoplasms.spook.editor.ignored import _RULES
from custom_components.spook.issues.ignoring import async_get_repair_snoozes
from custom_components.spook.repairs import RepairSetupState
from tests.bare_spook_helpers import bare_spook
from tests.ectoplasms.spook.websocket.editor.requests import (
    CHANGE_IGNORED,
    CHECK,
    IGNORED,
    ask,
)
from tests.issues.exclusion_helpers import chosen_repair_manager

if TYPE_CHECKING:
    from pathlib import Path

    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.typing import MockHAClientWebSocket, WebSocketGenerator

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from custom_components.spook.repairs import AbstractSpookRepair

ENTITIES = "automation_unknown_entity_references"
HALL = {"kind": "automation", "key": "hall"}

AUTOMATIONS = """
- id: hall
  alias: Hallway
  triggers: []
  actions:
    - action: light.turn_on
      target:
        entity_id: [{entities}]
        device_id: 0123456789abcdef0123456789abcdef
"""


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Provide an automation with two entities and a device that are gone."""
    (tmp_path / "configuration.yaml").write_text(
        "automation: !include automations.yaml\nscript: !include scripts.yaml\n"
    )
    (tmp_path / "automations.yaml").write_text(
        AUTOMATIONS.format(entities="light.old_lamp, light.garage")
    )
    (tmp_path / "scripts.yaml").write_text(
        "hall:\n  sequence:\n    - action: notify.gone\n"
    )
    return str(tmp_path)


@pytest.fixture(name="editor_home")
async def fixture_editor_home(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, skip_dependency_setup: None
) -> ConfigEntry:
    """Load Spook, with a few of its rules."""
    _ = skip_dependency_setup
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation", "script"):
        assert await async_setup_component(hass, domain, config)
    set_up = bare_spook(hass, monkeypatch)
    rules = [
        unknown_entity_references,
        unknown_device_references,
        unknown_service_references,
    ]
    monkeypatch.setattr(
        spook, "SpookRepairManager", chosen_repair_manager(lambda: rules)
    )
    return await set_up()


@pytest.fixture(name="client")
async def fixture_client(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, editor_home: ConfigEntry
) -> MockHAClientWebSocket:
    """Connect a compatible editor."""
    _ = editor_home
    client = await hass_ws_client(hass)
    await ask(client, CHECK)
    return client


@pytest.fixture(name="look")
def fixture_look(editor_home: ConfigEntry) -> AbstractSpookRepair:
    """Return the rule about entities that are gone."""
    return next(
        repair
        for repair in editor_home.runtime_data.repairs
        if repair.repair == ENTITIES
    )


async def _finding(client: MockHAClientWebSocket) -> dict[str, Any] | None:
    """Return what the editor is told about the entities of the automation."""
    result = await ask(client, IGNORED)
    assert result["success"], result
    [item] = result["result"]["items"]
    assert (item["kind"], item["key"]) == ("automation", "hall")
    findings = [row for row in item["findings"] if row["finds"] == "entity"]
    return findings[0] if findings else None


async def _change(
    client: MockHAClientWebSocket, finding: dict[str, Any], *, ignored: bool = True
) -> dict[str, Any]:
    """Ignore what the editor showed, or stop that."""
    return await ask(
        client,
        {
            **CHANGE_IGNORED,
            "issue_id": finding["issue_id"],
            "findings": finding["ids"],
            "ignored": ignored,
        },
    )


async def _write(hass: HomeAssistant, tmp_path: Path, entities: str) -> None:
    """Save the automation with these entities, and load it."""
    (tmp_path / "automations.yaml").write_text(AUTOMATIONS.format(entities=entities))
    await hass.services.async_call("automation", "reload", blocking=True)


async def test_ignoring_here_is_ignoring_in_the_panel(
    hass: HomeAssistant, client: MockHAClientWebSocket, look: AbstractSpookRepair
) -> None:
    """Both change the same mark, on the same issue."""
    await look._async_inspect_with_cleanup()
    finding = await _finding(client)
    assert finding is not None
    assert finding["ids"] == ["light.garage", "light.old_lamp"]
    assert finding["ignored"] is False
    assert finding["until"] is None

    assert (await _change(client, finding))["result"] == {"ignored": True}

    issue = ir.async_get(hass).async_get_issue(DOMAIN, finding["issue_id"])
    assert issue is not None
    assert issue.dismissed_version is not None
    assert (await _finding(client)) == {**finding, "ignored": True}

    # And the other way around: what the panel sends.
    ir.async_ignore_issue(hass, DOMAIN, finding["issue_id"], ignore=False)
    assert (await _finding(client)) == finding
    ir.async_ignore_issue(hass, DOMAIN, finding["issue_id"], ignore=True)
    assert (await _change(client, finding, ignored=False))["success"]
    assert (await _finding(client)) == finding


async def test_everybody_hears_of_an_ignore(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    client: MockHAClientWebSocket,
    look: AbstractSpookRepair,
) -> None:
    """The panel and other editors follow Home Assistant's own event."""
    await look._async_inspect_with_cleanup()
    finding = await _finding(client)
    assert finding is not None

    panel = await hass_ws_client(hass)
    follow = {
        "type": "subscribe_events",
        "event_type": "repairs_issue_registry_updated",
    }
    assert (await ask(panel, follow))["success"]
    await _change(client, finding)

    event = await panel.receive_json()
    assert event["event"]["data"] == {
        "action": "update",
        "domain": DOMAIN,
        "issue_id": finding["issue_id"],
    }


async def test_something_new_is_not_ignored(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    look: AbstractSpookRepair,
    tmp_path: Path,
) -> None:
    """A finding with something new in it is news, and one with less is not."""
    await look._async_inspect_with_cleanup()
    first = await _finding(client)
    assert first is not None
    await _change(client, first)

    await _write(hass, tmp_path, "light.old_lamp")
    await look._async_inspect_with_cleanup()
    less = await _finding(client)
    assert less is not None
    assert (less["ids"], less["ignored"]) == (["light.old_lamp"], True)

    await _write(hass, tmp_path, "light.old_lamp, light.new_ghost")
    await look._async_inspect_with_cleanup()
    more = await _finding(client)
    assert more is not None
    assert more["ids"] == ["light.new_ghost", "light.old_lamp"]
    assert more["ignored"] is False

    # Gone, and back: still ignored.
    await _write(hass, tmp_path, "all")
    await look._async_inspect_with_cleanup()
    assert await _finding(client) is None
    await _write(hass, tmp_path, "light.old_lamp")
    await look._async_inspect_with_cleanup()
    back = await _finding(client)
    assert back is not None
    assert back["ignored"] is True


async def test_nothing_goes_quiet_that_was_not_shown(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    look: AbstractSpookRepair,
    tmp_path: Path,
) -> None:
    """A finding that changed between the question and the answer is no longer it."""
    await look._async_inspect_with_cleanup()
    asked = await _finding(client)
    assert asked is not None

    less = {**asked, "ids": ["light.old_lamp"]}
    assert (await _change(client, less))["error"]["code"] == "conflict"

    await _write(hass, tmp_path, "light.old_lamp, light.garage, light.new_ghost")
    await look._async_inspect_with_cleanup()
    assert (await _change(client, asked))["error"]["code"] == "conflict"

    now = await _finding(client)
    assert now is not None
    assert now["ignored"] is False


async def test_only_what_the_editor_warns_about(
    hass: HomeAssistant, client: MockHAClientWebSocket
) -> None:
    """Another issue of Spook, or of another integration, is not for the editor."""
    for domain, issue_id in (
        (DOMAIN, "automation_unknown_icons_automation.hallway_00000000"),
        ("hue", "bridge_outdated"),
    ):
        ir.async_create_issue(
            hass,
            domain,
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="mock",
        )
        change = {**CHANGE_IGNORED, "issue_id": issue_id}
        assert (await ask(client, change))["error"]["code"] == "conflict"
        issue = ir.async_get(hass).async_get_issue(domain, issue_id)
        assert issue is not None
        assert issue.dismissed_version is None


async def test_a_snooze_ends(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    look: AbstractSpookRepair,
    freezer: FrozenDateTimeFactory,
    tmp_path: Path,
) -> None:
    """Ignored until a time is ignored now, and says until when."""
    await look._async_inspect_with_cleanup()
    finding = await _finding(client)
    assert finding is not None
    until = dt_util.utcnow() + timedelta(days=3)
    snoozes = async_get_repair_snoozes(hass)
    assert snoozes is not None
    snoozes.async_snooze(DOMAIN, finding["issue_id"], until)
    snoozed = {**finding, "ignored": True, "until": until.isoformat()}
    assert await _finding(client) == snoozed

    # Ignoring what is ignored for a while does not make it for good.
    assert (await _change(client, finding))["success"]
    assert await _finding(client) == snoozed

    # One finding fewer is another issue, under the same snooze.
    await _write(hass, tmp_path, "light.old_lamp")
    await look._async_inspect_with_cleanup()
    less = await _finding(client)
    assert less is not None
    assert (less["ignored"], less["until"]) == (True, until.isoformat())

    freezer.tick(timedelta(days=3, minutes=1))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert await _finding(client) == {**less, "ignored": False, "until": None}


async def test_stop_ignoring_ends_the_snooze(
    hass: HomeAssistant, client: MockHAClientWebSocket, look: AbstractSpookRepair
) -> None:
    """Taken back is taken back, and no snooze lingers."""
    await look._async_inspect_with_cleanup()
    finding = await _finding(client)
    assert finding is not None
    snoozes = async_get_repair_snoozes(hass)
    assert snoozes is not None
    snoozes.async_snooze(
        DOMAIN, finding["issue_id"], dt_util.utcnow() + timedelta(days=3)
    )

    assert (await _change(client, finding, ignored=False))["success"]

    assert await _finding(client) == finding
    assert snoozes.async_until(DOMAIN, finding["issue_id"]) is None


async def test_renamed_after_ignoring(
    hass: HomeAssistant, client: MockHAClientWebSocket, look: AbstractSpookRepair
) -> None:
    """The editor knows it by its key, and the ignore moves along."""
    await look._async_inspect_with_cleanup()
    finding = await _finding(client)
    assert finding is not None
    await _change(client, finding)

    er.async_get(hass).async_update_entity(
        "automation.hallway", new_entity_id="automation.hall_lights"
    )
    await hass.async_block_till_done()
    await look._async_inspect_with_cleanup()

    renamed = await _finding(client)
    assert renamed is not None
    assert renamed["ids"] == finding["ids"]
    assert renamed["ignored"] is True


async def test_kept_out(
    hass: HomeAssistant, client: MockHAClientWebSocket, look: AbstractSpookRepair
) -> None:
    """A rule that is off and an item left out are said, as no issue is there."""
    settings = async_get_settings(hass)
    result = (await ask(client, IGNORED))["result"]
    assert result["switched_off"] == []
    assert result["items"][0]["excluded"] is False

    # A rule Spook does not have is not off.
    settings.async_set_rules_enabled(
        {ENTITIES: False, "lovelace_unknown_trigger_id_references": False}
    )
    result = (await ask(client, IGNORED))["result"]
    assert result["switched_off"] == [
        {"kind": "automation", "finds": "entity", "rule_id": ENTITIES}
    ]
    settings.async_set_rules_enabled({ENTITIES: True})

    settings.async_add_exclusion("entity", "automation.hallway")
    await look._async_inspect_with_cleanup()
    result = (await ask(client, IGNORED))["result"]
    assert result["items"] == [{**HALL, "excluded": True, "findings": []}]


async def test_every_kind_of_item(
    hass: HomeAssistant, client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """Answer about several items at once, each with only its own findings."""
    for rule in editor_home.runtime_data.repairs:
        await rule._async_inspect_with_cleanup()
    dashboards = unknown_dashboard_entity_references.SpookRepair(hass)
    dashboards.async_create_issue(issue_id="lovelace", references=["light.gone"])

    result = await ask(
        client,
        {
            **IGNORED,
            "items": [
                HALL,
                {"kind": "script", "key": "hall"},
                {"kind": "dashboard", "key": "lovelace"},
                {"kind": "automation", "key": "not_there"},
            ],
        },
    )

    assert [
        (item["kind"], {row["finds"]: row["ids"] for row in item["findings"]})
        for item in result["result"]["items"]
    ] == [
        (
            "automation",
            {
                "entity": ["light.garage", "light.old_lamp"],
                "device": ["0123456789abcdef0123456789abcdef"],
            },
        ),
        ("script", {"action": ["notify.gone"]}),
        ("dashboard", {"entity": ["light.gone"]}),
    ]


async def test_before_the_rules_are_there(
    client: MockHAClientWebSocket, editor_home: ConfigEntry
) -> None:
    """The rules set up last, and until then nobody knows what is ignored."""
    editor_home.runtime_data.setup_state = RepairSetupState.SETTING_UP

    assert (await ask(client, IGNORED))["error"]["code"] == "not_set_up"


def test_the_rules_the_editor_names_exist() -> None:
    """A rule that got another name would quietly stop being the same one."""
    missing = {
        rule_id
        for rule_id in _RULES
        if not (
            SPOOK_ROOT
            / "ectoplasms"
            / (folder := rule_id.partition("_")[0])
            / "repairs"
            / f"{rule_id.removeprefix(folder + '_')}.py"
        ).exists()
    }
    # Only an automation has triggers with an ID.
    assert missing == {
        "script_unknown_trigger_id_references",
        "lovelace_unknown_trigger_id_references",
    }
