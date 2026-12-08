"""Spook - Your homie. Reading dashboards without one bad one stopping the rest."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.components.lovelace import DOMAIN
from homeassistant.components.lovelace.const import ConfigNotFound
from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.hass_dict import HassKey

from ...base.configuration_cache import forget_dashboard, forget_dashboards
from ...const import LOGGER

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Mapping

    from homeassistant.components.lovelace.dashboard import (
        LovelaceStorage,
        LovelaceYAML,
    )
    from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant

type Dashboard = LovelaceStorage | LovelaceYAML

# The change of a dashboard last forgotten for, so each is forgotten once.
_FORGOTTEN_FOR: HassKey[Event] = HassKey("spook_dashboard_forgotten_for")
# The last change each dashboard was forgotten for, by its URL path (None
# for the default one), and the last one all of them were.
_FORGOTTEN_FOR_EACH: HassKey[dict[str | None, Event]] = HassKey(
    "spook_dashboard_forgotten_for_each"
)
_FORGOTTEN_FOR_ALL: HassKey[Event] = HassKey("spook_dashboard_forgotten_for_all")


async def async_dashboard_configs(
    dashboards: Mapping[str | None, Dashboard],
    *,
    unreadable: set[str] | None = None,
) -> AsyncIterator[tuple[Dashboard, str, dict[str, Any] | None]]:
    """Yield every dashboard, its URL path, and its config where there is one.

    A dashboard that cannot be read comes back with `None` rather than being
    skipped, so the caller still counts it among the things it looked at and
    can clean up issues it raised for it earlier.

    So does one with nothing stored at all, like the Overview Home Assistant
    makes up. Given `unreadable`, the URL path of a dashboard that would not
    load goes in it, to tell the two apart: that one is there, it just could
    not be read, so it is no home with nothing to look at.
    """
    # Taken as a snapshot: loading a dashboard hands the event loop a turn,
    # and a dashboard added or removed during it ends the whole round in a
    # `RuntimeError`. #1558.
    for key, dashboard in list(dashboards.items()):
        # Home Assistant always keeps the old default dashboard under no name,
        # reading `.storage/lovelace`. Since the default became a dashboard
        # entry of its own, called `lovelace`, that old one is only a leftover
        # nobody can open, and its file can outlive the move. Read anyway, it
        # was reported as the Overview, under the same name as the real one,
        # the two of them taking turns with lists nobody could find. #1593.
        if key is None and "lovelace" in dashboards:
            continue

        url_path = dashboard.url_path or "lovelace"

        try:
            config = await dashboard.async_load(force=False)
        except ConfigNotFound:
            LOGGER.debug("Config for dashboard %s not found, skipping", url_path)
            yield dashboard, url_path, None
        except HomeAssistantError:
            # A dashboard that will not load at all: broken YAML, or a secret
            # it cannot resolve. That is a problem of its own and not one
            # Spook reports on, but letting it out would stop every other
            # dashboard from being checked.
            LOGGER.warning(
                "Spook could not read dashboard %s, so it was skipped", url_path
            )
            if unreadable is not None:
                unreadable.add(url_path)
            yield dashboard, url_path, None
        else:
            yield dashboard, url_path, config

        # Reading a dashboard is CPU-bound, and one can be big. Loading one
        # Home Assistant stores hands the event loop no turn at all once it
        # was loaded before, so without this a round held it for all of them.
        await asyncio.sleep(0)


@callback
def async_forget_changed_dashboard(hass: HomeAssistant, event: Event) -> None:
    """Forget what was read from the dashboard Home Assistant says changed.

    Only that one: the others are still what they were. When the change does
    not say which dashboard, or names one that is not there (any more), all
    of them are forgotten, rather than one that changed being read stale.

    Every repair about dashboards hears the same change, and the first one to
    hear it forgets for all of them. Forgetting again for the same change
    could throw away what another repair already read anew since.
    """
    if hass.data.get(_FORGOTTEN_FOR) is event:
        return
    hass.data[_FORGOTTEN_FOR] = event

    if (
        (lovelace := hass.data.get(DOMAIN)) is None
        or "url_path" not in event.data
        or (dashboard := lovelace.dashboards.get(event.data["url_path"])) is None
    ):
        hass.data[_FORGOTTEN_FOR_ALL] = event
        forget_dashboards()
        return

    hass.data.setdefault(_FORGOTTEN_FOR_EACH, {})[event.data["url_path"]] = event
    forget_dashboard(dashboard)


@callback
def async_last_dashboard_change(hass: HomeAssistant) -> Event | None:
    """Return the change of a dashboard last forgotten for, if there was one.

    A dashboard can be changed in place: saved, its configuration is still
    the very same object. Whoever keeps what it read for as long as that
    object is the same, keeps this too, and reads again once it is not.
    """
    return hass.data.get(_FORGOTTEN_FOR)


@callback
def async_last_change_of_dashboard(
    hass: HomeAssistant, url_path: str | None
) -> tuple[Event | None, Event | None]:
    """Return the last change all dashboards were forgotten for, and this one was.

    Like `async_last_dashboard_change`, for one dashboard, by the URL path
    Home Assistant keeps it by: None for the default one. A save of another
    dashboard leaves it the same.
    """
    return (
        hass.data.get(_FORGOTTEN_FOR_ALL),
        hass.data.get(_FORGOTTEN_FOR_EACH, {}).get(url_path),
    )


@callback
def async_setup_forgetting_changed_dashboards(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Forget what was read from a dashboard whenever one changes.

    The repairs about dashboards do so when they hear of a change, but each
    of them can be switched off, and a dashboard is read for more than
    repairs: finding where something is used reads them as well. With nobody
    forgetting, every save left what was read from the dashboard before it,
    kept with that dashboard for as long as it lived.
    """

    @callback
    def _async_dashboard_changed(event: Event) -> None:
        async_forget_changed_dashboard(hass, event)

    return hass.bus.async_listen(EVENT_LOVELACE_UPDATED, _async_dashboard_changed)


def has_views(config: Any) -> bool:
    """Return whether a dashboard config holds views of its own.

    What the dashboard repairs read. The Overview Home Assistant makes up by
    itself has no config at all, and a dashboard run by a strategy, like the
    map that onboarding adds, stores only the strategy. A home with only
    those has nothing for them to look at.
    """
    return (
        isinstance(config, dict)
        and isinstance(views := config.get("views"), list)
        and bool(views)
    )


def has_views_shown(config: Any) -> bool:
    """Return whether a dashboard config holds views that are shown.

    Views left stored next to a strategy are never shown: the strategy makes
    the views when the dashboard opens. For the repairs that skip those.
    """
    return has_views(config) and "strategy" not in config


def has_strategy_options(config: Any) -> bool:
    """Return whether a dashboard run by a strategy is given anything to go on.

    Some repairs read the options of the strategy too, like the areas it
    shows. A strategy with nothing but its type, like the map onboarding
    adds, names nothing.
    """
    return (
        isinstance(config, dict)
        and isinstance(strategy := config.get("strategy"), dict)
        and any(key != "type" for key in strategy)
    )
