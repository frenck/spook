"""Tests for the unused custom integrations repair.

The integrations here are real ones, written to disk and found by Home
Assistant's own loader, and set up the way Home Assistant sets them up. What
counts as used rests on how Home Assistant behaves, so the tests pin that
too, not only what Spook makes of it.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from datetime import timedelta
import json
import os
from pathlib import Path
import sys
import time
from textwrap import dedent
from unittest.mock import patch
from typing import TYPE_CHECKING, Any

import custom_components
from pytest_homeassistant.common import MockConfigEntry, MockUser

from homeassistant import config as conf_util, loader
from homeassistant.components.marketplace.base import MarketplaceManager
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.components.marketplace.repositories import REPOSITORY_CLASSES
from homeassistant.components.repairs import repairs_flow_manager
from homeassistant.const import EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.config_entries import (
    SOURCE_IGNORE,
    ConfigEntryDisabler,
    ConfigEntryState,
)
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.llm import LLMContext, ToolInput
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

from custom_components.spook.llm_tools import base as llm_tools
from custom_components.spook import repairs as spook_repairs
from custom_components.spook.const import DOMAIN
from custom_components.spook.references.custom_integration_usage import (
    SPOOK_FOLDER,
    FolderRemoval,
    remove_custom_integration_folder,
)
from custom_components.spook.ectoplasms.homeassistant.repairs import (
    unused_custom_integrations,
)
from custom_components.spook.happiness.lasts import (
    DATA_HAPPINESS_LASTS,
    STORAGE_KEY as LASTS_STORAGE_KEY,
    async_load_lasts,
)
from custom_components.spook.repairs import CouldNotLook
from custom_components.spook.base.settings import (
    UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS,
    async_get_settings,
)
from tests.repair_helpers import (
    async_reload_slower_than_the_repair_waits,
    async_wait_out_the_repair,
)
from tests.tool_helpers import SPOOK_CREDIT

import pytest

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.components.repairs import RepairsFlowResult
    from homeassistant.core import HomeAssistant

SpookRepair = unused_custom_integrations.SpookRepair

_REPAIR = "unused_custom_integrations"

_PAST_THE_GRACE = timedelta(days=8)

_SET_UP = '''\
"""A custom integration that sets up."""


async def async_setup(hass, config):
    """Set up."""
    return True
'''

_SENSOR_PLATFORM = '''\
"""A sensor platform that adds nothing."""


async def async_setup_platform(hass, config, async_add_entities, discovery_info=None):
    """Set up the platform."""
'''

_TRIGGER_PLATFORM = '''\
"""A trigger that never fires."""

from homeassistant.helpers import config_validation as cv

TRIGGER_SCHEMA = cv.TRIGGER_BASE_SCHEMA


async def async_attach_trigger(hass, config, action, trigger_info):
    """Attach the trigger."""
    return lambda: None
'''

type Install = Callable[..., Path]


def _issue_id(domain: str) -> str:
    """Return the ID of the issue about an integration."""
    return f"{_REPAIR}_{domain}"


@pytest.fixture(name="configuration")
def configuration_fixture(hass: HomeAssistant, tmp_path: Path) -> Callable[[str], None]:
    """Give Home Assistant a configuration directory with a YAML file.

    Returns how to write that file. It starts out without anything custom.
    """
    hass.config.config_dir = str(tmp_path)

    def write(yaml: str) -> None:
        (tmp_path / "configuration.yaml").write_text(dedent(yaml))

    write("homeassistant:\n")
    return write


@pytest.fixture(name="install")
def install_fixture(
    hass: HomeAssistant,
    configuration: Callable[[str], None],  # noqa: ARG001  # pylint: disable=unused-argument
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[Install]:
    """Return how to install a custom integration, the way a person would.

    A folder in `custom_components` of the configuration directory, found by
    Home Assistant's own loader. What was imported goes again after the test,
    or the next test would find it loaded.
    """
    folder = Path(hass.config.config_dir) / "custom_components"
    folder.mkdir()
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )
    installed: list[str] = []

    def install_integration(
        domain: str,
        *,
        init: str = '"""A custom integration."""\n',
        files: dict[str, str] | None = None,
        **manifest: Any,
    ) -> Path:
        integration = folder / domain
        integration.mkdir()
        (integration / "manifest.json").write_text(
            json.dumps(
                {"domain": domain, "name": domain.title(), "version": "1.0.0"}
                | manifest
            )
        )
        (integration / "__init__.py").write_text(init)
        for name, content in (files or {}).items():
            (integration / name).write_text(content)

        installed.append(domain)
        loader.async_clear_custom_components_cache(hass)
        return integration

    yield install_integration

    for name in list(sys.modules):
        if name.split(".")[:2] in (
            ["custom_components", domain] for domain in installed
        ):
            del sys.modules[name]


async def _look(hass: HomeAssistant) -> None:
    """Have the repair look once."""
    await SpookRepair(hass).async_inspect()


async def _look_past_the_grace(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Look once to be seen, then once more after the grace period is over."""
    await _look(hass)
    freezer.tick(_PAST_THE_GRACE)
    await _look(hass)


def _reported(issue_registry: ir.IssueRegistry, domain: str) -> bool:
    """Return whether the repair reported this integration."""
    return issue_registry.async_get_issue(DOMAIN, _issue_id(domain)) is not None


async def test_unused_integration_is_reported_after_the_grace(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration nothing uses is reported, after a week."""
    install("ghost")
    installed_on = dt_util.as_local(dt_util.utcnow()).date().isoformat()

    await _look(hass)
    assert not _reported(issue_registry, "ghost")

    freezer.tick(timedelta(days=6))
    await _look(hass)
    assert not _reported(issue_registry, "ghost")

    freezer.tick(timedelta(days=2))
    await _look(hass)
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.is_fixable
    assert issue.issue_domain == "homeassistant"
    assert issue.translation_key == f"{_REPAIR}_by_hand"
    assert issue.translation_placeholders == {
        "integration": "Ghost",
        "domain": "ghost",
        "since": installed_on,
        "folder": "custom_components/ghost",
    }
    assert issue.data == {
        "unused_custom_integration_domain": "ghost",
        **issue.translation_placeholders,
    }


async def test_one_issue_per_integration(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test every unused integration has an issue of its own, to ignore alone."""
    install("ghost")
    install("phantom")

    await _look_past_the_grace(hass, freezer)

    assert _reported(issue_registry, "ghost")
    assert _reported(issue_registry, "phantom")


async def _marketplace(hass: HomeAssistant) -> MarketplaceManager:
    """Return Home Assistant's own Marketplace, loaded, with nothing in it."""
    assert await async_setup_component(hass, "lovelace", {})
    entry = MockConfigEntry(domain="marketplace", state=ConfigEntryState.LOADED)
    entry.add_to_hass(hass)
    entry.runtime_data = MarketplaceManager(hass, entry)
    return entry.runtime_data


def _installed_from(
    marketplace: MarketplaceManager,
    repository_id: str,
    category: RepositoryCategory,
    domain: str,
) -> None:
    """Have the Marketplace hold a repository it installed.

    Each with an ID of its own: the Marketplace takes a second one under the
    same ID for the first one, renamed.
    """
    repository = REPOSITORY_CLASSES[category](marketplace, f"frenck/{domain}")
    repository.data.update_data(
        {
            "id": repository_id,
            "domain": domain,
            "installed": True,
            "default_branch": "main",
        }
    )
    marketplace.repositories.register(repository, default=True)


async def test_installed_from_the_marketplace_links_there(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an install of the Marketplace links to its page there.

    Told apart the way Home Assistant's frontend does: an installed
    repository of the integration category, with the same domain.
    """
    install("ghost")
    install("phantom")
    install("spectre")
    marketplace = await _marketplace(hass)
    _installed_from(marketplace, "1234", RepositoryCategory.INTEGRATION, "ghost")
    # A theme that happens to share the name is not the integration.
    _installed_from(marketplace, "5678", RepositoryCategory.THEME, "phantom")
    assert {
        (repository.data.category, repository.data.domain)
        for repository in marketplace.repositories.list_installed
    } == {
        (RepositoryCategory.INTEGRATION, "ghost"),
        (RepositoryCategory.THEME, "phantom"),
    }

    await _look_past_the_grace(hass, freezer)

    ghost = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert ghost
    assert ghost.translation_key == _REPAIR
    assert ghost.translation_placeholders
    assert ghost.translation_placeholders["repository_id"] == "1234"
    assert "folder" not in ghost.translation_placeholders

    phantom = issue_registry.async_get_issue(DOMAIN, _issue_id("phantom"))
    assert phantom
    assert phantom.translation_key == f"{_REPAIR}_by_hand"

    spectre = issue_registry.async_get_issue(DOMAIN, _issue_id("spectre"))
    assert spectre
    assert spectre.translation_key == f"{_REPAIR}_by_hand"


async def test_a_marketplace_spook_cannot_read_names_the_folder(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a Marketplace that changed shape leaves the folder, still true."""
    install("ghost")
    marketplace = MockConfigEntry(domain="marketplace", state=ConfigEntryState.LOADED)
    marketplace.add_to_hass(hass)
    marketplace.runtime_data = object()

    await _look_past_the_grace(hass, freezer)

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.translation_key == f"{_REPAIR}_by_hand"


async def test_a_config_entry_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration added on the Integrations page is used.

    Also when its entry is disabled, or has not set up: it is there.
    """
    install("ghost")
    install("phantom")
    MockConfigEntry(domain="ghost").add_to_hass(hass)
    MockConfigEntry(domain="phantom", disabled_by=ConfigEntryDisabler.USER).add_to_hass(
        hass
    )

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")
    assert not _reported(issue_registry, "phantom")


async def test_an_ignored_entry_is_no_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a discovery that was ignored does not make an integration used."""
    install("ghost")
    MockConfigEntry(domain="ghost", source=SOURCE_IGNORE).add_to_hass(hass)

    await _look_past_the_grace(hass, freezer)

    assert _reported(issue_registry, "ghost")


async def test_a_yaml_platform_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration set up only as a platform under another is used.

    Home Assistant does not count it as set up itself: without a setup of
    its own, only `ghost.sensor` is in its components, never `ghost`.
    """
    install("ghost", files={"sensor.py": _SENSOR_PLATFORM})
    configuration(
        """\
        sensor:
          - platform: ghost
        """
    )
    assert await async_setup_component(
        hass, "sensor", {"sensor": [{"platform": "ghost"}]}
    )
    await hass.async_block_till_done()

    assert "ghost" not in hass.config.components
    assert "ghost.sensor" in hass.config.components

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")


async def test_a_yaml_platform_that_failed_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration set up in YAML whose setup failed is used.

    It leaves nothing behind in Home Assistant, not even its code: the YAML
    is what says it is wanted. It is broken, not unused.
    """
    install("ghost")
    configuration(
        """\
        sensor:
          - platform: ghost
        """
    )

    await _look_past_the_grace(hass, freezer)

    assert "custom_components.ghost" not in sys.modules
    assert not _reported(issue_registry, "ghost")
    assert not _reported(issue_registry, "phantom")


async def test_a_yaml_domain_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration with a YAML section of its own is used.

    Under a name with more after it too, the way packages and `sensor 2:`
    are written. One that is not installed at all, or no name at all, is no
    reason to stop.
    """
    install("ghost")
    install("phantom")
    configuration(
        """\
        ghost:
        phantom extra:
          haunted: true
        not_installed_anywhere:
        "trailing ":
        """
    )

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")
    assert not _reported(issue_registry, "phantom")


async def test_a_broken_integration_in_a_package_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration set up in a package is used, also when it breaks.

    Home Assistant leaves an integration it cannot load out of the merged
    configuration, so only the package itself still says it is wanted.
    An empty package, or a key that is no name, has Home Assistant drop
    every package or that one, and leaves Spook reading them as written.
    """
    install("ghost", init='raise ImportError("Spooked")\n')
    install("phantom")
    configuration(
        """\
        homeassistant:
          packages:
            empty:
            haunted:
              ghost:
            odd:
              phantom:
              42: answer
        """
    )

    config = await conf_util.async_hass_config_yaml(hass)
    assert "ghost" not in config

    await _look_past_the_grace(hass, freezer)

    assert "custom_components.ghost" not in sys.modules
    assert not _reported(issue_registry, "ghost")


async def test_a_trigger_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration only used for a trigger in an automation is used.

    Home Assistant imports its trigger and never sets the integration up.
    """
    install("ghost", files={"trigger.py": _TRIGGER_PLATFORM})
    assert await async_setup_component(
        hass,
        "automation",
        {"automation": {"triggers": {"trigger": "ghost"}, "actions": []}},
    )
    await hass.async_block_till_done()

    assert "ghost" not in hass.config.all_components

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")


def _automation_on(trigger: str) -> dict[str, Any]:
    """Return a configuration holding one automation on this trigger."""
    return {
        "automation": [
            {
                "id": "haunt",
                "triggers": [{"trigger": trigger, "event_type": "spook"}],
                "actions": [],
            }
        ]
    }


def _script_waiting_for(trigger: str) -> dict[str, Any]:
    """Return a configuration holding one script waiting for this trigger."""
    return {
        "script": {
            "haunt": {
                "sequence": [
                    {"wait_for_trigger": [{"trigger": trigger, "event_type": "spook"}]}
                ]
            }
        }
    }


@pytest.mark.parametrize("configured", [_automation_on, _script_waiting_for])
async def test_a_reload_that_starts_using_a_trigger_takes_the_issue_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
    configured: Callable[[str], dict[str, Any]],
) -> None:
    """Test an automation or script reloaded onto a trigger of it is use at once.

    A reload imports the trigger and sets nothing up, so no integration
    loading says so. Without a look of its own, the issue stayed up until
    the daily look.
    """
    install("ghost", files={"trigger.py": _TRIGGER_PLATFORM})
    long_ago = (dt_util.utcnow() - _PAST_THE_GRACE).timestamp()
    (domain,) = configured("event")
    assert await async_setup_component(hass, domain, configured("event"))
    await hass.async_block_till_done()

    with patch.object(
        unused_custom_integrations, "_change_time", return_value=long_ago
    ):
        repair = SpookRepair(hass)
        await repair.async_activate()
        await async_wait_out_the_repair(hass, freezer)
        assert _reported(issue_registry, "ghost")

        await async_reload_slower_than_the_repair_waits(
            hass, freezer, configured("ghost")
        )
        await repair.async_deactivate()

    assert not _reported(issue_registry, "ghost")


async def test_the_grace_is_the_number_of_days_set(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test the grace is the days set on the Settings page, not the week."""
    async_get_settings(hass).async_set_numbers(
        {UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: 30}
    )
    install("ghost")

    await _look_past_the_grace(hass, freezer)
    assert not _reported(issue_registry, "ghost")

    freezer.tick(timedelta(days=30) - _PAST_THE_GRACE)
    await _look(hass)
    assert _reported(issue_registry, "ghost")


async def test_no_grace_reports_at_the_first_look(
    hass: HomeAssistant, install: Install, issue_registry: ir.IssueRegistry
) -> None:
    """Test at 0 days the look that first sees an unused install reports it."""
    async_get_settings(hass).async_set_numbers(
        {UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: 0}
    )
    install("ghost")

    with patch.object(unused_custom_integrations, "_change_time", return_value=None):
        await _look(hass)

    assert _reported(issue_registry, "ghost")


async def test_another_grace_looks_again(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a new number of days has the repair look again, at once.

    Not a day later on its clock: whoever set it wants to see what it does.
    """
    settings = async_get_settings(hass)
    settings.async_set_numbers({UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: 30})
    install("ghost")
    long_ago = (dt_util.utcnow() - _PAST_THE_GRACE).timestamp()

    with patch.object(
        unused_custom_integrations, "_change_time", return_value=long_ago
    ):
        repair = SpookRepair(hass)
        await repair.async_activate()
        await async_wait_out_the_repair(hass, freezer)
        assert not _reported(issue_registry, "ghost")

        settings.async_set_numbers({UNUSED_CUSTOM_INTEGRATIONS_GRACE_DAYS: 3})
        # The repair hears it in a task of its own: let that ask for the look
        # before the wait runs out.
        await hass.async_block_till_done()
        await async_wait_out_the_repair(hass, freezer)
        assert _reported(issue_registry, "ghost")

        await repair.async_deactivate()


async def test_a_dependency_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration another one that is loaded depends on is used."""
    install("ghost", init=_SET_UP)
    install("haunt", init=_SET_UP, dependencies=["ghost"])
    assert await async_setup_component(hass, "haunt", {})
    await hass.async_block_till_done()

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")


async def test_an_after_dependency_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an integration another one that is loaded sets up after is used.

    Home Assistant does not set it up for that, nor load its code.
    """
    install("ghost", init=_SET_UP)
    install("haunt", init=_SET_UP, after_dependencies=["ghost"])
    assert await async_setup_component(hass, "haunt", {})
    await hass.async_block_till_done()

    assert "ghost" not in hass.config.components
    assert "custom_components.ghost" not in sys.modules

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")


async def test_a_dependency_of_a_failed_yaml_setup_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test what an integration in YAML needs is used, even when nothing loaded.

    And what that needs in turn.
    """
    install("wraith")
    install("ghost", after_dependencies=["wraith"])
    install("haunt", dependencies=["ghost"])
    configuration("haunt:\n")

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "ghost")
    assert not _reported(issue_registry, "wraith")


async def test_an_override_named_by_a_loaded_built_in_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a built-in that is loaded can need a custom override.

    Alert sets up after `notify`, and here that is a custom one. Alert is
    loaded without YAML or an entry, and leaves `notify` alone. Spook names
    neither, so Spook being loaded is no help here.
    """
    install("notify")
    assert await async_setup_component(
        hass,
        "alert",
        {
            "alert": {
                "door": {
                    "name": "Door",
                    "entity_id": "binary_sensor.door",
                    "state": "on",
                    "repeat": 30,
                }
            }
        },
    )
    await hass.async_block_till_done()

    assert "notify" not in hass.config.components
    assert "custom_components.notify" not in sys.modules

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "notify")


async def test_an_override_named_by_a_built_in_with_an_entry_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a built-in with a config entry can need a custom override.

    KNX sets up after `panel_custom`. Its entry has not set up.
    """
    install("panel_custom")
    MockConfigEntry(domain="knx").add_to_hass(hass)

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "panel_custom")


async def test_an_override_named_by_a_built_in_in_yaml_is_use(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a built-in in YAML can need a custom override.

    Switch sets up after `switch_as_x`. It is in YAML only, nothing set it
    up.
    """
    install("switch_as_x")
    configuration("switch:\n")

    await _look_past_the_grace(hass, freezer)

    assert not _reported(issue_registry, "switch_as_x")


async def test_an_override_of_a_built_in_is_judged_by_its_domain(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a custom integration in place of a built-in one is judged like any.

    Home Assistant loads the custom one under the built-in's domain.
    """
    install("met")
    install("sun")
    MockConfigEntry(domain="sun").add_to_hass(hass)

    met = await loader.async_get_integration(hass, "met")
    assert met.overwrites_built_in

    await _look_past_the_grace(hass, freezer)

    assert _reported(issue_registry, "met")
    assert not _reported(issue_registry, "sun")


async def test_spook_and_its_parts_are_left_out(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test Spook's sub integrations, linked in whether used or not, are left out."""
    install("ghost")
    spooks_own = (
        Path(unused_custom_integrations.__file__).parents[3]
        / "integrations"
        / "spook_inverse"
    )
    link = Path(hass.config.config_dir) / "custom_components" / "spook_inverse"
    link.symlink_to(spooks_own, target_is_directory=True)
    loader.async_clear_custom_components_cache(hass)

    assert "spook_inverse" in await loader.async_get_custom_components(hass)

    await _look_past_the_grace(hass, freezer)

    assert _reported(issue_registry, "ghost")
    assert not _reported(issue_registry, "spook_inverse")
    assert not _reported(issue_registry, DOMAIN)


async def test_files_older_than_the_grace_are_reported_at_first_sight(
    hass: HomeAssistant,
    install: Install,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test files that landed on disk long ago need no wait for Spook to see them.

    The change time of a file cannot be set back, so a long installed
    integration is reported on Spook's very first look.
    """
    install("ghost")
    landed = dt_util.utcnow() - timedelta(days=100)
    monkeypatch.setattr(
        unused_custom_integrations,
        "_change_time",
        lambda _folder: landed.timestamp(),
    )

    await _look(hass)

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.translation_placeholders
    assert (
        issue.translation_placeholders["since"]
        == dt_util.as_local(landed).date().isoformat()
    )


async def test_an_old_modification_time_is_no_age(
    hass: HomeAssistant,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a copy that kept the times of its archive is a fresh install.

    Unpacking an archive or `cp -a` keeps the modification time of the
    original. The change time is when the files landed here.
    """
    folder = install("ghost")
    long_ago = (dt_util.utcnow() - timedelta(days=365)).timestamp()
    for file in folder.iterdir():
        os.utime(file, (long_ago, long_ago))

    await _look(hass)

    assert not _reported(issue_registry, "ghost")


async def test_new_files_keep_the_first_sighting(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Test an update or a restore that writes new files changes nothing.

    The Marketplace moves the old folder aside and writes a new one, and a
    restore writes every file again. Their change times are new, while
    Spook's sighting from before still says how long it has been here.
    """
    install("ghost")
    first_look = dt_util.utcnow()
    await _look(hass)

    freezer.tick(_PAST_THE_GRACE)
    monkeypatch.setattr(
        unused_custom_integrations,
        "_change_time",
        lambda _folder: dt_util.utcnow().timestamp(),
    )
    await _look(hass)

    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.translation_placeholders
    assert (
        issue.translation_placeholders["since"]
        == dt_util.as_local(first_look).date().isoformat()
    )


async def test_the_sighting_lasts_over_a_restart(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
    hass_storage: dict[str, Any],
) -> None:
    """Test the first sighting is written down, and read back at a start.

    Without a change time of the folder, the sighting is all there is: a
    sighting kept only in memory would start the grace over at every start.
    """
    install("ghost")
    with patch.object(unused_custom_integrations, "_change_time", return_value=None):
        await _look(hass)
        first_look = dt_util.utcnow()
        hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
        await hass.async_block_till_done()

        assert hass_storage[LASTS_STORAGE_KEY]["data"][_REPAIR] == {
            "ghost": first_look.isoformat()
        }

        # A new run: what is in memory is gone.
        lasts = hass.data.pop(DATA_HAPPINESS_LASTS)
        restarted = await async_load_lasts(hass)
        assert restarted is not lasts

        freezer.tick(_PAST_THE_GRACE)
        await _look(hass)

    assert _reported(issue_registry, "ghost")


def test_a_folder_moved_in_counts_from_the_move(tmp_path: Path) -> None:
    """Test a folder moved in from elsewhere on the disk is as old as the move.

    Its files keep the change times they had where they were. The folder
    itself gets a new one, and so does a link made to an older folder.
    """
    elsewhere = tmp_path / "elsewhere" / "ghost"
    elsewhere.mkdir(parents=True)
    file = elsewhere / "manifest.json"
    file.write_text("{}")
    file_changed = file.stat().st_ctime
    older = tmp_path / "older" / "phantom"
    older.mkdir(parents=True)
    (older / "manifest.json").write_text("{}")
    older_changed = older.stat().st_ctime
    time.sleep(0.05)

    custom = tmp_path / "custom_components"
    custom.mkdir()
    moved = custom / "ghost"
    elsewhere.rename(moved)
    linked = custom / "phantom"
    linked.symlink_to(older, target_is_directory=True)

    # What the link leads to did not change: the link itself is what is new.
    assert older.stat().st_ctime == older_changed
    assert (moved / "manifest.json").stat().st_ctime == file_changed
    change_time = unused_custom_integrations._change_time  # noqa: SLF001  # pylint: disable=protected-access
    assert (moved_changed := change_time(moved)) is not None
    assert moved_changed > file_changed
    assert (linked_changed := change_time(linked)) is not None
    assert linked_changed > older_changed


def test_a_folder_that_cannot_be_read_has_no_change_time(tmp_path: Path) -> None:
    """Test a folder Spook cannot read leaves the sighting to decide."""
    change_time = unused_custom_integrations._change_time  # noqa: SLF001  # pylint: disable=protected-access

    assert change_time(tmp_path / "gone") is None


async def test_an_uninstalled_integration_is_forgotten(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test removing an integration takes its issue and its sighting along.

    Installed again, it gets its grace period again.
    """
    folder = install("ghost")
    await _look_past_the_grace(hass, freezer)
    assert _reported(issue_registry, "ghost")

    for file in folder.iterdir():
        file.unlink()
    folder.rmdir()
    loader.async_clear_custom_components_cache(hass)
    repair = SpookRepair(hass)
    await repair.async_inspect()

    lasts = await async_load_lasts(hass)
    assert lasts.async_first_seen(_REPAIR, "ghost") is None
    assert "ghost" not in repair.possible_issue_ids


@pytest.mark.usefixtures("install")
async def test_a_folder_removed_before_a_restart_is_gone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test removing the folder by hand takes the repair along at once.

    The loader keeps its list until a restart, so it still names it.
    """
    folder = install("ghost")
    await _look_past_the_grace(hass, freezer)
    assert _reported(issue_registry, "ghost")

    for file in folder.iterdir():
        file.unlink()
    folder.rmdir()

    assert "ghost" in await loader.async_get_custom_components(hass)

    repair = SpookRepair(hass)
    await repair.async_inspect()

    assert "ghost" not in repair.possible_issue_ids


async def test_an_update_keeps_the_repair(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a folder written anew, after a moment without one, keeps its age.

    An update moves the old folder aside before it writes the new one. A
    look in between must not forget the sighting: the new folder is young,
    and the grace would start over while nothing uses it.
    """
    folder = install("ghost")
    installed_on = dt_util.as_local(dt_util.utcnow()).date().isoformat()
    await _look_past_the_grace(hass, freezer)
    assert _reported(issue_registry, "ghost")

    aside = folder.with_name("ghost.aside")
    folder.rename(aside)
    await _look(hass)
    folder.mkdir()
    for file in aside.iterdir():
        (folder / file.name).write_bytes(file.read_bytes())

    # Written just now, as far as the frozen clock of the test goes. The
    # issue from before is still up, so what counts is what this look files.
    repair = SpookRepair(hass)
    with patch.object(
        unused_custom_integrations,
        "_change_time",
        return_value=dt_util.utcnow().timestamp(),
    ):
        await repair.async_inspect()

    assert "ghost" in repair.issue_ids
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.translation_placeholders
    assert issue.translation_placeholders["since"] == installed_on


async def test_nothing_custom_is_nothing_to_look_at(hass: HomeAssistant) -> None:
    """Test a home without custom integrations of its own has nothing to judge.

    Spook itself does not count, nor do its parts.
    """
    repair = SpookRepair(hass)

    await repair.async_inspect()

    assert repair._found_nothing_to_look_at  # noqa: SLF001  # pylint: disable=protected-access


async def test_a_broken_yaml_configuration_is_no_look(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
) -> None:
    """Test Spook says nothing when it cannot read what the YAML sets up."""
    install("ghost")
    await _look(hass)
    freezer.tick(_PAST_THE_GRACE)
    configuration("sensor: [\n")

    with pytest.raises(CouldNotLook):
        await _look(hass)


async def test_a_missing_yaml_configuration_is_no_look(
    hass: HomeAssistant,
    install: Install,
) -> None:
    """Test a configuration file that is gone is no reason to call anything unused."""
    install("ghost")
    (Path(hass.config.config_dir) / "configuration.yaml").unlink()

    with pytest.raises(CouldNotLook):
        await _look(hass)


# The fix: remove it. Through Home Assistant's own repairs flow manager, the
# way the dialog runs it, so what the button does is pinned, not a method.


@pytest.fixture(name="repairs")
async def repairs_fixture(hass: HomeAssistant) -> None:
    """Set up Home Assistant's repairs, with Spook's fix flows in reach."""
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "repairs", {})
    hass.config.components.add(DOMAIN)


async def _press_remove(hass: HomeAssistant, domain: str) -> RepairsFlowResult:
    """Open the repair of an integration, and select its remove option."""
    manager = repairs_flow_manager(hass)
    assert manager is not None
    issue_id = _issue_id(domain)
    started = await manager.async_init(
        DOMAIN, context={"issue_id": issue_id}, data={"issue_id": issue_id}
    )
    assert started["type"] is FlowResultType.MENU
    assert list(started["menu_options"]) == ["remove", "manage", "ignore"]

    return await manager.async_configure(started["flow_id"], {"next_step_id": "remove"})


def _remove_folder(folder: Path) -> None:
    """Remove a folder of an integration by hand."""
    for file in folder.iterdir():
        file.unlink()
    folder.rmdir()


@pytest.mark.usefixtures("repairs")
async def test_remove_deletes_the_folder_of_an_install_by_hand(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test removing takes the folder away, and says a restart finishes it."""
    folder = install("ghost")
    install("phantom")
    await _look_past_the_grace(hass, freezer)

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["description"] == "removed"
    assert result["description_placeholders"]
    assert result["description_placeholders"]["folder"] == "custom_components/ghost"
    assert result["description_placeholders"]["integration"] == "Ghost"
    assert not folder.exists()
    assert not _reported(issue_registry, "ghost")
    # Only the one it was about.
    assert (folder.parent / "phantom").is_dir()


@pytest.mark.usefixtures("repairs")
async def test_remove_leaves_an_integration_used_since_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test Spook looks again at the press of the button, not at the issue.

    Added on the Integrations page after the issue was raised: the issue
    still says unused, the integration is not.
    """
    folder = install("ghost")
    await _look_past_the_grace(hass, freezer)
    assert _reported(issue_registry, "ghost")
    MockConfigEntry(domain="ghost").add_to_hass(hass)

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_leaves_alone_when_the_yaml_cannot_be_read(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    configuration: Callable[[str], None],
    install: Install,
) -> None:
    """Test a YAML configuration Spook cannot read is no reason to remove."""
    folder = install("ghost")
    await _look_past_the_grace(hass, freezer)
    configuration("sensor: [\n")

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_of_a_folder_that_is_gone_says_so(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
) -> None:
    """Test a folder removed by hand since leaves nothing to remove.

    The loader still lists it until a restart. Installed from the
    Marketplace too: the Marketplace is not asked to uninstall it.
    """
    ghost = install("ghost")
    phantom = install("phantom")
    marketplace = await _marketplace(hass)
    repository = _from_the_marketplace(marketplace, "1234", "phantom")
    await _look_past_the_grace(hass, freezer)
    _remove_folder(ghost)
    _remove_folder(phantom)
    assert {"ghost", "phantom"} <= set(await loader.async_get_custom_components(hass))

    with patch.object(repository, "uninstall") as uninstall:
        for domain in ("ghost", "phantom"):
            result = await _press_remove(hass, domain)

            assert result["type"] is FlowResultType.ABORT
            assert result["reason"] == "gone"

    uninstall.assert_not_called()


@pytest.mark.usefixtures("repairs")
async def test_remove_takes_only_the_link_away(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    tmp_path: Path,
) -> None:
    """Test a link in `custom_components` is removed, never what it points at."""
    folder = install("ghost")
    elsewhere = tmp_path / "elsewhere" / "ghost"
    elsewhere.parent.mkdir()
    folder.rename(elsewhere)
    folder.symlink_to(elsewhere, target_is_directory=True)
    loader.async_clear_custom_components_cache(hass)
    await _look_past_the_grace(hass, freezer)

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert not folder.exists(follow_symlinks=False)
    assert (elsewhere / "manifest.json").is_file()
    assert (elsewhere / "__init__.py").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_never_touches_spooks_own_folder(
    hass: HomeAssistant,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test a link into Spook is never removed, whatever an issue says.

    The repair never reports one, so this is an issue it did not file, the
    way a stale or edited one would look.
    """
    install("ghost")
    spooks_own = SPOOK_FOLDER / "integrations" / "spook_inverse"
    link = Path(hass.config.config_dir) / "custom_components" / "spook_inverse"
    link.symlink_to(spooks_own, target_is_directory=True)
    loader.async_clear_custom_components_cache(hass)
    ir.async_create_issue(
        hass,
        DOMAIN,
        _issue_id("spook_inverse"),
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key=f"{_REPAIR}_by_hand",
        data={"unused_custom_integration_domain": "spook_inverse"},
    )
    assert issue_registry.async_get_issue(DOMAIN, _issue_id("spook_inverse"))

    result = await _press_remove(hass, "spook_inverse")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "not_removable"
    assert link.is_symlink()
    assert (spooks_own / "manifest.json").is_file()


def test_only_a_folder_right_in_custom_components_is_removed(tmp_path: Path) -> None:
    """Test what Spook refuses to remove, whatever it is asked.

    Spook itself, a link into it, and anything that is not right in
    `custom_components` of the configuration.
    """
    custom = tmp_path / "custom_components"
    custom.mkdir()
    nested = custom / "ghost" / "nested"
    nested.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    (custom / "spook").symlink_to(SPOOK_FOLDER, target_is_directory=True)
    (custom / "inverse").symlink_to(
        SPOOK_FOLDER / "integrations" / "spook_inverse", target_is_directory=True
    )
    (custom / "file.py").write_text("")

    for folder in (
        custom / "spook",
        custom / "inverse",
        nested,
        outside,
        custom / "file.py",
    ):
        assert remove_custom_integration_folder(str(tmp_path), folder) == (
            FolderRemoval.REFUSED
        ), folder

    assert SPOOK_FOLDER.is_dir()
    assert nested.is_dir()
    assert outside.is_dir()
    assert remove_custom_integration_folder(str(tmp_path), custom / "nope") == (
        FolderRemoval.GONE
    )
    assert remove_custom_integration_folder(str(tmp_path), custom / "ghost") == (
        FolderRemoval.REMOVED
    )
    assert not (custom / "ghost").exists()


def _from_the_marketplace(
    marketplace: MarketplaceManager, repository_id: str, domain: str
) -> Any:
    """Have the Marketplace hold an integration it installed, where it put it."""
    # What setting the Marketplace up does, it tells the category of a change.
    marketplace.enable_category(RepositoryCategory.INTEGRATION)
    _installed_from(marketplace, repository_id, RepositoryCategory.INTEGRATION, domain)
    repository = marketplace.repositories.get_by_id(repository_id)
    assert repository
    # Where it reads it from, when it reads what it installed.
    repository.content.path.local = repository.localpath
    return repository


@pytest.mark.usefixtures("repairs")
async def test_remove_uninstalls_through_the_marketplace(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    issue_registry: ir.IssueRegistry,
) -> None:
    """Test an install of the Marketplace is uninstalled by the Marketplace.

    Its own uninstall, the one its uninstall button runs, so it knows the
    integration is gone. Spook removes nothing itself.
    """
    folder = install("ghost")
    marketplace = await _marketplace(hass)
    repository = _from_the_marketplace(marketplace, "1234", "ghost")
    await _look_past_the_grace(hass, freezer)
    issue = issue_registry.async_get_issue(DOMAIN, _issue_id("ghost"))
    assert issue
    assert issue.translation_key == _REPAIR

    with (
        patch.object(repository, "uninstall", wraps=repository.uninstall) as uninstall,
        patch.object(
            spook_repairs, "remove_custom_integration_folder"
        ) as remove_folder,
    ):
        result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["description"] == "removed"
    uninstall.assert_awaited_once()
    remove_folder.assert_not_called()
    assert not repository.data.installed
    assert not folder.exists()


@pytest.mark.usefixtures("repairs")
async def test_remove_leaves_a_marketplace_spook_cannot_read_alone(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
) -> None:
    """Test a Marketplace that changed shape keeps its folders.

    The issue was raised with the Marketplace readable. A Marketplace Spook
    cannot read may own any folder, also one the issue says was copied in by
    hand, so neither is removed.
    """
    ghost = install("ghost")
    phantom = install("phantom")
    marketplace = await _marketplace(hass)
    _from_the_marketplace(marketplace, "1234", "ghost")
    await _look_past_the_grace(hass, freezer)

    entry = hass.config_entries.async_loaded_entries("marketplace")[0]
    entry.runtime_data = object()

    for domain, folder in (("ghost", ghost), ("phantom", phantom)):
        result = await _press_remove(hass, domain)

        assert result["type"] is FlowResultType.ABORT
        assert result["reason"] == "marketplace"
        assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_leaves_alone_without_the_marketplace(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
) -> None:
    """Test an install of the Marketplace is never removed behind its back.

    Not loaded at the press of the button, so Spook does not remove it.
    """
    folder = install("ghost")
    marketplace = await _marketplace(hass)
    _from_the_marketplace(marketplace, "1234", "ghost")
    await _look_past_the_grace(hass, freezer)

    entry = hass.config_entries.async_entries("marketplace")[0]
    entry.mock_state(hass, ConfigEntryState.NOT_LOADED)

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "marketplace"
    assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_leaves_alone_what_the_marketplace_installed_since(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
) -> None:
    """Test a folder from by hand, now the Marketplace's, is not Spook's to remove."""
    folder = install("ghost")
    marketplace = await _marketplace(hass)
    await _look_past_the_grace(hass, freezer)
    _from_the_marketplace(marketplace, "1234", "ghost")

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "changed"
    assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_remove_through_the_marketplace_minds_an_ignored_entry(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
) -> None:
    """Test the Marketplace's own rule: it keeps an integration with an entry.

    An ignored entry is no use to Spook, the Marketplace still refuses.
    """
    folder = install("ghost")
    marketplace = await _marketplace(hass)
    repository = _from_the_marketplace(marketplace, "1234", "ghost")
    MockConfigEntry(domain="ghost", source=SOURCE_IGNORE).add_to_hass(hass)
    await _look_past_the_grace(hass, freezer)

    result = await _press_remove(hass, "ghost")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "ignored_entry"
    assert repository.data.installed
    assert (folder / "manifest.json").is_file()


@pytest.mark.usefixtures("repairs")
async def test_the_assistant_removes_it_the_same_way(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    install: Install,
    hass_admin_user: MockUser,
) -> None:
    """Test Spook's fix tool for assistants runs this fix like any other."""
    folder = install("ghost")
    await _look_past_the_grace(hass, freezer)
    hass.config.components.add(DOMAIN)
    await llm_tools.async_setup_spook_tools(hass)
    tool = next(
        tool
        for tool in llm_tools.async_get_spook_tools(hass)
        if tool.name == "spook__fix_ghost"
    )
    issue_id = _issue_id("ghost")

    result = await tool.async_call(
        hass,
        ToolInput(
            tool_name=tool.name,
            tool_args={"issue_id": issue_id, "option": "remove"},
        ),
        LLMContext(
            platform="test",
            context=Context(user_id=hass_admin_user.id),
            language="en",
            assistant="conversation",
            device_id=None,
        ),
    )

    assert result.data == {
        "issue_id": issue_id,
        "outcome": "fixed",
        "credit": SPOOK_CREDIT,
    }
    assert not folder.exists()
