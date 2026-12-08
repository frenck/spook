"""Tests for reading dashboards, and reading one again once it changed."""

# pylint: disable=protected-access
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from weakref import WeakKeyDictionary

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.setup import async_setup_component

from custom_components import spook
from custom_components.spook.base import configuration_cache
from custom_components.spook.const import DOMAIN
from custom_components.spook.usage.finding import async_find_usages
from custom_components.spook.ectoplasms.lovelace import dashboards as dashboards_module
from custom_components.spook.ectoplasms.lovelace.dashboards import (
    async_dashboard_configs,
    async_setup_forgetting_changed_dashboards,
)
from custom_components.spook.ectoplasms.lovelace.repairs.unknown_area_references import (
    SpookRepair,
)
from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import area_registry as ar, issue_registry as ir

_ISSUE = "lovelace_unknown_area_references_dash-one"


@pytest.fixture(name="owned", autouse=True)
def owned_fixture(monkeypatch: pytest.MonkeyPatch) -> WeakKeyDictionary[Any, Any]:
    """Return what is kept with dashboards, without what other tests left."""
    owned: WeakKeyDictionary[Any, Any] = WeakKeyDictionary()
    monkeypatch.setattr(configuration_cache, "_READINGS", owned)
    return owned


def _view(*areas: str) -> dict[str, Any]:
    """Return a dashboard with a card for each of these areas."""
    return {
        "views": [
            {"path": "home", "cards": [{"type": "area", "area": a} for a in areas]}
        ]
    }


def _stored_dashboard(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    name: str,
    config: dict[str, Any],
) -> LovelaceStorage:
    """Return a dashboard Home Assistant stores, holding this config."""
    hass_storage[f"lovelace.{name}"] = {
        "version": 1,
        "key": f"lovelace.{name}",
        "data": {"config": config},
    }
    return LovelaceStorage(
        hass, {"id": name, "url_path": f"dash-{name}", "mode": "storage"}
    )


def _readings(owned: WeakKeyDictionary[Any, Any], dashboard: Any) -> list[Any]:
    """Return everything read from a dashboard, as it is kept."""
    return [
        reading
        for readings in owned.get(dashboard, {}).values()
        for reading in readings.values()
    ]


@pytest.fixture(name="house")
async def house_fixture(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    area_registry: ar.AreaRegistry,
) -> tuple[LovelaceStorage, LovelaceStorage]:
    """Return two dashboards Home Assistant stores, naming the areas it has."""
    kitchen = area_registry.async_create("Kitchen")
    garden = area_registry.async_create("Garden")

    one = _stored_dashboard(hass, hass_storage, "one", _view(kitchen.id))
    two = _stored_dashboard(hass, hass_storage, "two", _view(garden.id))
    hass.data["lovelace"] = SimpleNamespace(
        dashboards={"dash-one": one, "dash-two": two}
    )
    return one, two


async def test_a_saved_dashboard_is_read_again_and_no_other(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    owned: WeakKeyDictionary[Any, Any],
    house: tuple[LovelaceStorage, LovelaceStorage],
) -> None:
    """Test saving one dashboard has what Spook read from it read again.

    And only that one. Every repair about dashboards forgot everything read
    from all of them, so one save had all of them read again.
    """
    one, two = house
    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()

    read_from_two = _readings(owned, two)
    assert read_from_two
    assert async_issue_about(issue_registry, _ISSUE) is None

    # What the frontend does when a dashboard is saved.
    await one.async_save(_view("attic"))

    assert not _readings(owned, one)

    await repair.async_inspect()

    assert async_issue_about(issue_registry, _ISSUE)
    assert all(
        kept is again
        for kept, again in zip(read_from_two, _readings(owned, two), strict=True)
    )

    await repair.async_deactivate()


async def test_a_dashboard_changed_in_place_is_read_again(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    owned: WeakKeyDictionary[Any, Any],
    house: tuple[LovelaceStorage, LovelaceStorage],
) -> None:
    """Test a dashboard changed under the very same object is read again."""
    one, two = house
    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    read_from_two = _readings(owned, two)

    config = await one.async_load(force=False)
    config["views"][0]["cards"].append({"type": "area", "area": "attic"})
    hass.bus.async_fire(EVENT_LOVELACE_UPDATED, {"url_path": "dash-one"})
    await repair.async_inspect()

    assert await one.async_load(force=False) is config
    assert async_issue_about(issue_registry, _ISSUE)
    assert all(
        kept is again
        for kept, again in zip(read_from_two, _readings(owned, two), strict=True)
    )

    await repair.async_deactivate()


async def _async_say_nothing(hass: HomeAssistant, _one: LovelaceStorage) -> None:
    """Say a dashboard changed, not which one."""
    hass.bus.async_fire(EVENT_LOVELACE_UPDATED, {})


async def _async_name_another(hass: HomeAssistant, _one: LovelaceStorage) -> None:
    """Say a dashboard changed that is not there."""
    hass.bus.async_fire(EVENT_LOVELACE_UPDATED, {"url_path": "dash-gone"})


async def _async_remove(hass: HomeAssistant, one: LovelaceStorage) -> None:
    """Remove a dashboard, the way Home Assistant does: gone, then deleted."""
    hass.data["lovelace"].dashboards.pop("dash-one")
    await one.async_delete()


@pytest.mark.parametrize(
    "change",
    [_async_say_nothing, _async_name_another, _async_remove],
    ids=["no dashboard named", "unknown dashboard named", "dashboard removed"],
)
async def test_a_change_of_an_unknown_dashboard_forgets_all_of_them(
    hass: HomeAssistant,
    owned: WeakKeyDictionary[Any, Any],
    house: tuple[LovelaceStorage, LovelaceStorage],
    change: Callable[[HomeAssistant, LovelaceStorage], Awaitable[None]],
) -> None:
    """Test a change that does not say which dashboard has all read again.

    Whatever changed cannot be told apart from the others, and reading one
    that changed stale is the one thing that may not happen.
    """
    one, two = house
    repair = SpookRepair(hass)
    await repair.async_activate()
    await repair.async_inspect()
    assert _readings(owned, one)
    assert _readings(owned, two)

    await change(hass, one)

    assert not _readings(owned, one)
    assert not _readings(owned, two)

    await repair.async_deactivate()


async def test_the_event_loop_gets_a_turn_between_dashboards(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
) -> None:
    """Test reading dashboards hands the event loop a turn after each one.

    Loading one Home Assistant stores hands it none once it was loaded
    before, so a round held the event loop for every dashboard there is.
    """
    dashboards = {
        f"dash-{name}": _stored_dashboard(hass, hass_storage, name, _view())
        for name in ("one", "two")
    }
    for dashboard in dashboards.values():
        await dashboard.async_load(force=False)

    happened: list[str] = []
    async for _dashboard, url_path, _config in async_dashboard_configs(dashboards):
        happened.append(url_path)
        hass.loop.call_soon(happened.append, "a turn")

    assert happened == ["dash-one", "a turn", "dash-two", "a turn"]


class _NoServices:
    """Service manager setting up no actions."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def async_setup(self) -> None:
        """Set up no services."""

    def async_on_unload(self) -> None:
        """Unload no services."""


async def _async_forward_no_platforms(
    _hass: HomeAssistant, _entry: ConfigEntry
) -> None:
    """Forward no ectoplasm setup."""


@pytest.mark.usefixtures("skip_dependency_setup")
async def test_one_change_is_forgotten_once(
    hass: HomeAssistant,
    monkeypatch: pytest.MonkeyPatch,
    house: tuple[LovelaceStorage, LovelaceStorage],
) -> None:
    """Test one dashboard saved is forgotten once, however many repairs hear it.

    Every repair about dashboards forgot for itself, and with a second one
    to forget it could throw away what the first already read again.
    """
    monkeypatch.setattr(spook, "PLATFORMS", [])
    monkeypatch.setattr(spook, "link_sub_integrations", lambda _hass: set())
    monkeypatch.setattr(spook, "async_forward_setup_entry", _async_forward_no_platforms)
    monkeypatch.setattr(spook, "SpookServiceManager", _NoServices)
    assert await async_setup_component(hass, "lovelace", {})
    hass.data["lovelace"].dashboards.update(
        {"dash-one": house[0], "dash-two": house[1]}
    )

    forgotten: list[Any] = []
    for name in ("forget_dashboard", "forget_dashboards"):
        monkeypatch.setattr(
            dashboards_module,
            name,
            lambda *dashboard, name=name: forgotten.append((name, *dashboard)),
        )

    entry = MockConfigEntry(domain=DOMAIN, title="Your homie", data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)

    # The premise: plenty of repairs hear a dashboard being saved.
    assert hass.bus.async_listeners()[EVENT_LOVELACE_UPDATED] > 1

    await house[0].async_save(_view("attic"))

    assert forgotten == [("forget_dashboard", house[0])]

    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_a_saved_dashboard_is_forgotten_without_a_repair_to_hear_it(
    hass: HomeAssistant,
    owned: WeakKeyDictionary[Any, Any],
    house: tuple[LovelaceStorage, LovelaceStorage],
) -> None:
    """Test a save is forgotten for with every repair about dashboards off.

    Finding where something is used reads the dashboards as well. With only
    the repairs forgetting, and each of them switched off, every save left
    what was read from the dashboard before it.
    """
    one, _two = house
    stop = async_setup_forgetting_changed_dashboards(hass)

    # The premise: nobody else hears a dashboard being saved.
    assert hass.bus.async_listeners()[EVENT_LOVELACE_UPDATED] == 1

    await async_find_usages(hass, "kitchen", ("area",))
    kept_after_one_find = len(_readings(owned, one))
    assert kept_after_one_find

    for attic in range(3):
        await one.async_save(_view(f"attic_{attic}"))

        assert not _readings(owned, one)

        await async_find_usages(hass, "kitchen", ("area",))

    assert len(_readings(owned, one)) == kept_after_one_find

    stop()
    assert EVENT_LOVELACE_UPDATED not in hass.bus.async_listeners()
