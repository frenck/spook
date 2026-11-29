"""Shared helpers for the dashboard repair tests."""

# ruff: noqa: SLF001
# pylint: disable=protected-access

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import async_fire_time_changed

from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util import dt as dt_util

from tests.repair_helpers import async_issue_about

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers import issue_registry as ir

    from custom_components.spook.repairs import AbstractSpookRepair, LookOutcome


def dashboard(*cards: Any, **view: Any) -> SimpleNamespace:
    """Return a dashboard with these cards on its second view."""
    config = {
        "views": [
            {"path": "home", "cards": []},
            {"path": "kitchen", "cards": list(cards), **view},
        ]
    }

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the same config every time, like a dashboard nobody saved."""
        del force
        return config

    return SimpleNamespace(
        url_path="lovelace", config={"title": "Overview"}, async_load=async_load
    )


async def async_assert_waits_for_the_recorder(
    hass: HomeAssistant,
    issue_registry: ir.IssueRegistry,
    repair_class: type,
    issue_id: str,
    card: dict[str, Any],
) -> None:
    """Assert a repair looks at nothing until a while after starting.

    A dashboard being saved meanwhile does not hurry it along either.
    """
    hass.data["lovelace"] = SimpleNamespace(dashboards={"lovelace": dashboard(card)})

    repair = repair_class(hass)
    await repair.async_activate()

    hass.bus.async_fire("lovelace_updated", {"url_path": None})
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=9))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, issue_id) is None

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=1))
    await hass.async_block_till_done()
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=10, seconds=5))
    await hass.async_block_till_done()
    assert async_issue_about(issue_registry, issue_id)

    await repair.async_deactivate()


def stored(
    config: dict[str, Any] | None,
    *,
    url_path: str = "lovelace",
    sidebar_icon: str | None = None,
) -> SimpleNamespace:
    """Return a dashboard with this config, or none stored at all.

    None is the Overview Home Assistant makes up by itself, until somebody
    takes control of it.
    """

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Return the config, or say there is none, the way Home Assistant does."""
        del force
        if config is None:
            raise ConfigNotFound
        return config

    settings: dict[str, Any] = {"title": "Overview"}
    if sidebar_icon is not None:
        settings["icon"] = sidebar_icon
    return SimpleNamespace(
        url_path=url_path, config=settings, mode="storage", async_load=async_load
    )


def unreadable(url_path: str = "broken") -> SimpleNamespace:
    """Return a dashboard that will not load, like YAML that does not read."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        """Fail to load, the way Home Assistant does on broken YAML."""
        del force
        msg = "Could not read the dashboard"
        raise HomeAssistantError(msg)

    return SimpleNamespace(
        url_path=url_path,
        config={"title": "Broken"},
        mode="yaml",
        async_load=async_load,
    )


#: A home with the Overview Home Assistant makes up, and one dashboard of its
#: own that does not load. There is something to look at: it just could not
#: be read.
ONLY_UNREADABLE = {None: stored(None), "broken": unreadable()}


#: Homes whose dashboards hold nothing a dashboard repair reads: only the
#: Overview Home Assistant makes up, and the map onboarding adds, which is a
#: strategy and nothing else.
NOTHING_TO_LOOK_AT = {
    "only the made up overview": {None: stored(None)},
    "and the onboarding map": {
        None: stored(None),
        "map": stored({"strategy": {"type": "map"}}, url_path="map"),
    },
}


async def async_last_look_on(
    repair: AbstractSpookRepair, dashboards: dict[str | None, SimpleNamespace]
) -> LookOutcome:
    """Let the repair look at these dashboards, and return how the look went."""
    repair._dashboards = dashboards  # type: ignore[attr-defined]
    await repair._async_inspect_with_cleanup()

    assert repair.last_look
    return repair.last_look.outcome
