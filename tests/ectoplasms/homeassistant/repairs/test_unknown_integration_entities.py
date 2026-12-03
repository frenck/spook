"""Tests for the repair on entities of an integration Home Assistant cannot find.

The integrations here are real folders, found or not found by Home
Assistant's own loader. That the loader finds nothing is the whole of the
evidence, so the tests pin what the loader says too, not only what Spook
makes of it.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import json
from pathlib import Path
import sys
from typing import TYPE_CHECKING
from unittest.mock import patch

import custom_components
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import loader

from custom_components.spook.const import DOMAIN
from custom_components.spook.ectoplasms.homeassistant.repairs.unknown_integration_entities import (
    SpookRepair,
)
from custom_components.spook.repairs import LookOutcome
from tests.repair_helpers import async_issue_about

import pytest

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import entity_registry as er, issue_registry as ir

_REPAIR = "unknown_integration_entities"

type Install = Callable[..., Path]


def _issue_id(domain: str) -> str:
    """Return the start of the ID of the issue about an integration."""
    return f"{_REPAIR}_{domain}"


@pytest.fixture(name="install")
def install_fixture(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Install]:
    """Return how to put a folder in `custom_components`, for the loader to read.

    The manifest is written as given, a string as it is: a broken one is
    the point of some tests. What was imported goes again after the test.
    """
    folder = tmp_path / "custom_components"
    folder.mkdir()
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )
    installed: list[str] = []

    def install_integration(
        domain: str,
        *,
        manifest: str | None = None,
        init: str = '"""A custom integration."""\n',
    ) -> Path:
        integration = folder / domain
        integration.mkdir()
        (integration / "manifest.json").write_text(
            manifest
            if manifest is not None
            else json.dumps(
                {"domain": domain, "name": domain.title(), "version": "1.0.0"}
            )
        )
        (integration / "__init__.py").write_text(init)

        installed.append(domain)
        loader.async_clear_custom_components_cache(hass)
        return integration

    yield install_integration

    for name in list(sys.modules):
        if name.split(".")[:2] in (
            ["custom_components", domain] for domain in installed
        ):
            del sys.modules[name]


def _left_behind(
    entity_registry: er.EntityRegistry, platform: str, object_id: str
) -> str:
    """Register a sensor of a platform without a config entry, like YAML does."""
    return entity_registry.async_get_or_create(
        "sensor", platform, object_id, suggested_object_id=object_id
    ).entity_id


async def _async_look(hass: HomeAssistant) -> SpookRepair:
    """Take one look, and clean up what an earlier one filed."""
    repair = SpookRepair(hass)
    # pylint: disable-next=protected-access
    await repair._async_inspect_with_cleanup()  # noqa: SLF001
    return repair


async def _async_not_found(hass: HomeAssistant, domain: str) -> bool:
    """Return whether the loader raises that it cannot find an integration."""
    try:
        await loader.async_get_integration(hass, domain)
    except loader.IntegrationNotFound:
        return True
    return False


async def test_entities_of_an_integration_that_is_gone_are_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the entities of an integration the loader cannot find are reported."""
    second = _left_behind(entity_registry, "wraith", "upstairs")
    first = _left_behind(entity_registry, "wraith", "downstairs")
    assert await _async_not_found(hass, "wraith"), "the premise"

    await _async_look(hass)

    issue = async_issue_about(issue_registry, _issue_id("wraith"))
    assert issue is not None
    assert issue.domain == DOMAIN
    assert issue.issue_domain == "homeassistant"
    assert issue.translation_key == _REPAIR
    assert not issue.is_fixable
    assert issue.translation_placeholders == {
        "domain": "wraith",
        "entities": f"- `{first}`\n- `{second}`",
    }


async def test_one_issue_per_integration(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test every integration that is gone has an issue of its own."""
    _left_behind(entity_registry, "wraith", "hall")
    _left_behind(entity_registry, "banshee", "attic")

    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id("wraith")) is not None
    assert async_issue_about(issue_registry, _issue_id("banshee")) is not None


async def test_an_entity_of_a_config_entry_is_left_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an entity of a config entry is not reported, gone integration or not.

    Home Assistant says what became of the integration of a config entry
    itself.
    """
    entry = MockConfigEntry(domain="wraith")
    entry.add_to_hass(hass)
    entity_registry.async_get_or_create("sensor", "wraith", "hall", config_entry=entry)
    assert await _async_not_found(hass, "wraith"), "the premise"

    repair = await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id("wraith")) is None
    assert repair.last_look is not None
    assert repair.last_look.outcome is LookOutcome.NOTHING_TO_LOOK_AT


async def test_an_entity_of_an_integration_that_is_there_is_left_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test entities of a built-in and of a custom integration are not reported."""
    install("haunted")
    _left_behind(entity_registry, "haunted", "hall")
    _left_behind(entity_registry, "template", "hall")
    assert not await _async_not_found(hass, "haunted"), "the premise"
    assert not await _async_not_found(hass, "template"), "the premise"

    await _async_look(hass)

    assert not issue_registry.issues


async def test_an_integration_that_fails_to_import_is_left_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration that is there, but cannot be imported, is found.

    Its code breaking is something else than its code being gone. The loader
    reads only the manifest, so it finds it all the same.
    """
    install("broken_code", init="import a_module_that_does_not_exist\n")
    _left_behind(entity_registry, "broken_code", "hall")
    assert not await _async_not_found(hass, "broken_code"), "the premise"

    await _async_look(hass)

    assert not issue_registry.issues


async def test_any_other_answer_of_the_loader_is_left_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test only not found is evidence, not any other problem of the loader."""
    _left_behind(entity_registry, "wraith", "hall")

    with patch.object(
        loader,
        "async_get_integrations",
        return_value={"wraith": loader.LoaderError("something else")},
    ):
        await _async_look(hass)

    assert not issue_registry.issues


async def test_a_platform_that_is_no_integration_name_is_left_alone(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a platform with a dot in it is not reported.

    The entity registry takes any platform it is handed. The loader does
    not look for a name like that at all, so it is no evidence of anything.
    """
    _left_behind(entity_registry, "not.a_domain", "hall")
    with pytest.raises(ValueError, match="Invalid domain"):
        await loader.async_get_integration(hass, "not.a_domain")

    await _async_look(hass)

    assert not issue_registry.issues


async def test_an_unreadable_manifest_is_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a custom integration whose manifest cannot be read is reported.

    On purpose. Its folder is there, but the loader finds nothing, logs an
    error at every start, and its entities are just as orphaned.
    """
    install("unreadable", manifest="{not json")
    _left_behind(entity_registry, "unreadable", "hall")
    assert await _async_not_found(hass, "unreadable"), "the premise"

    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id("unreadable")) is not None


async def test_a_blocked_version_is_reported(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a custom integration whose version Home Assistant blocks is reported."""
    blocked = next(
        domain
        for domain, details in loader.BLOCKED_CUSTOM_INTEGRATIONS.items()
        if details.lowest_good_version is not None and details.replaced_by is None
    )
    install(
        blocked,
        manifest=json.dumps({"domain": blocked, "name": "Blocked", "version": "0.0.1"}),
    )
    _left_behind(entity_registry, blocked, "hall")
    assert await _async_not_found(hass, blocked), "the premise"

    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id(blocked)) is not None


async def test_a_new_entity_makes_a_new_issue(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test ignoring means these entities: another one comes up as news."""
    _left_behind(entity_registry, "wraith", "hall")
    await _async_look(hass)
    before = async_issue_about(issue_registry, _issue_id("wraith"))
    assert before is not None

    _left_behind(entity_registry, "wraith", "attic")
    await _async_look(hass)

    after = async_issue_about(issue_registry, _issue_id("wraith"))
    assert after is not None
    assert after.issue_id != before.issue_id


async def test_the_issue_clears_when_the_entities_are_removed(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test removing the entities takes the issue down."""
    entity_id = _left_behind(entity_registry, "wraith", "hall")
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id("wraith")) is not None

    entity_registry.async_remove(entity_id)
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id("wraith")) is None


async def test_the_issue_clears_when_the_integration_comes_back(
    hass: HomeAssistant,
    entity_registry: er.EntityRegistry,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the integration being found again takes the issue down."""
    _left_behind(entity_registry, "wraith", "hall")
    await _async_look(hass)
    assert async_issue_about(issue_registry, _issue_id("wraith")) is not None

    install("wraith")
    await _async_look(hass)

    assert async_issue_about(issue_registry, _issue_id("wraith")) is None
