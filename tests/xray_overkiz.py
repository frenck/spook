"""An Overkiz box for the X-ray tests: plain objects, the shape `pyoverkiz` gives.

Spook does not install `pyoverkiz`, and the reader never imports it: it
reads by attribute name. So the devices here are plain objects with the
attributes Home Assistant's Overkiz integration reads, and the values come
from its own fixtures (`tests/components/overkiz/fixtures/setup/`). The
coordinator is no more than what the reader touches: its devices, the boxes
it cannot reach, and its listeners.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any, Final

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers import device_registry as dr

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

# A TaHoma Switch, and a second box next to it.
TAHOMA: Final = "1234-5678-6508"
SECOND_BOX: Final = "1234-1234-6233"


class _States(dict[str, Any]):
    """A device's states, by name: `get` gives the state, with its `value`."""

    def get(self, name: str, default: Any = None) -> Any:  # type: ignore[override]
        """Return the state of that name, None when the device has none."""
        if name not in self:
            return default
        return SimpleNamespace(name=name, value=self[name])


def device(
    url: str,
    *,
    word: str | None = None,
    number: float | None = None,
    available: bool = True,
    status: str | None = "available",
) -> SimpleNamespace:
    """Return a device of a box, the way `pyoverkiz` gives one.

    `word` and `number` are its `core:DiscreteRSSILevelState` and
    `core:RSSILevelState`, `status` its `core:StatusState`.
    """
    protocol, rest = url.split("://", 1)
    states: dict[str, Any] = {}
    if status is not None:
        states["core:StatusState"] = status
    if word is not None:
        states["core:DiscreteRSSILevelState"] = word
    if number is not None:
        states["core:RSSILevelState"] = number
    return SimpleNamespace(
        device_url=url,
        available=available,
        states=_States(states),
        identifier=SimpleNamespace(
            protocol=protocol,
            gateway_id=rest.split("/", 1)[0],
            base_device_url=url.split("#", 1)[0],
        ),
    )


@dataclass
class Coordinator:
    """What the reader reads of Home Assistant's Overkiz coordinator."""

    data: dict[str, Any]
    unreachable_gateways: set[str] = field(default_factory=set)
    last_update_success: bool = True
    listeners: list[Callable[[], None]] = field(default_factory=list)

    def async_add_listener(self, update: Callable[[], None]) -> Callable[[], None]:
        """Listen for news, and return how to stop."""
        self.listeners.append(update)
        return lambda: self.listeners.remove(update)

    def async_update_listeners(self) -> None:
        """Tell everyone listening there is news."""
        for update in list(self.listeners):
            update()


# A stand-in holds its parts, and does nothing itself.
# pylint: disable-next=too-few-public-methods
class Overkiz:
    """An Overkiz box: its entry, its coordinator, and its devices registered."""

    def __init__(
        self,
        hass: HomeAssistant,
        devices: list[SimpleNamespace],
        *,
        api_type: str = "cloud",
        unreachable: set[str] | None = None,
    ) -> None:
        """Set up the entry, register the boxes and devices, then load."""
        self.hass = hass
        self.entry = MockConfigEntry(
            domain="overkiz",
            title="TaHoma",
            data={"api_type": api_type, "hub": "somfy_europe"},
        )
        self.entry.add_to_hass(hass)
        self.coordinator = Coordinator(
            data={each.device_url: each for each in devices},
            unreachable_gateways=set(unreachable or ()),
        )
        # The one attribute of Home Assistant's `HomeAssistantOverkizData`
        # the reader uses.
        self.entry.runtime_data = SimpleNamespace(coordinator=self.coordinator)

        # The way Home Assistant registers them (`components/overkiz/
        # __init__.py` and `entity.py`): a box by its ID, a device by the URL
        # its parts share.
        registry = dr.async_get(hass)
        self.devices: dict[str, str] = {}
        for each in devices:
            gateway = each.identifier.gateway_id
            if gateway not in self.devices:
                self.devices[gateway] = registry.async_get_or_create(
                    config_entry_id=self.entry.entry_id,
                    identifiers={("overkiz", gateway)},
                    name=gateway,
                ).id
            base_url = each.identifier.base_device_url
            self.devices[base_url] = registry.async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={("overkiz", base_url)},
                name=base_url,
                via_device_id=self.devices[gateway],
            ).id

        self.entry.mock_state(hass, ConfigEntryState.LOADED)
