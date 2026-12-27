"""Spook - Your homie. Zigbee, Z-Wave and Matter devices their own network gave up on.

Neither ZHA nor Z-Wave JS nor Matter hands this out other than through its own
internals, so each is read the way its own interface reads them. Should one change
under Spook, the check could not look: it never passes or fails on a guess.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.util import dt as dt_util

from ...base.settings import async_get_settings
from ...const import LOGGER
from ...issues.exclusions import async_get_exclusions
from ..readings import (
    CheckState,
    Found,
    FoundKind,
    Reading,
    found_reading,
)

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from ..lasts import Lasts

MESH_DEVICES_OFFLINE: Final = "mesh_devices_offline"

# ZHA already waits 2 hours for a device on mains and 6 for one on a battery
# before it calls it unavailable (`zha` 2.4.3, `application/const.py:78-79`).
# A Z-Wave node can be dead for an evening and come back by itself. The day
# on top is Spook's, and yours to change on the Settings page.

ZHA: Final = "zha"
ZWAVE_JS: Final = "zwave_js"
MATTER: Final = "matter"

# Z-Wave JS's node status for a node that stopped answering
# (`zwave_js_server` 0.74.0, `const/__init__.py:204-212`). An IntEnum, so the
# number is the status; asleep is not dead.
_NODE_STATUS_DEAD: Final = 3


class _CouldNotReadError(Exception):
    """The network is loaded, but what it knows is not where Spook reads it."""


def _async_read_zha(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, bool]:
    """Return whether each Zigbee device is offline, by its device ID.

    The same as ZHA's own `zha/devices` websocket command hands the frontend
    (`components/zha/websocket_api.py:224-232`): `available` and
    `active_coordinator` of every device proxy (`components/zha/helpers.py:518`,
    `:528`). ZHA keeps the gateway proxy in `hass.data["zha"]` while its entry
    is loaded (`components/zha/__init__.py:250`, `:311`, `const.py:61`), and
    gives each device proxy its device registry ID (`helpers.py:1116`).
    """
    gateway_proxy = hass.data[ZHA].gateway_proxy
    if gateway_proxy is None or gateway_proxy.config_entry.entry_id != entry.entry_id:
        msg = "ZHA is loaded, but has no gateway for this entry"
        raise _CouldNotReadError(msg)

    # The coordinator is Home Assistant's own end of the network, and ZHA
    # always calls the active one available (`zha` 2.4.3,
    # `zigbee/device.py:629-631`). It is not a device that went offline.
    return {
        proxy.device_id: not proxy.device.available
        for proxy in gateway_proxy.device_proxies.values()
        if not proxy.device.is_active_coordinator
    }


def _async_read_zwave_js(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, bool]:
    """Return whether each Z-Wave node is dead, by its device ID.

    The client lives in the entry's runtime data (`components/zwave_js/
    models.py:31-34`, `__init__.py:282-287`), and only has a driver while it
    is connected (`zwave_js_server` 0.74.0, `client.py:74`). A node's device
    is found by the identifier Z-Wave JS gives it
    (`components/zwave_js/helpers.py:243-245`).
    """
    driver = entry.runtime_data.client.driver
    if driver is None:
        msg = "Z-Wave JS is loaded, but its client has no driver"
        raise _CouldNotReadError(msg)

    controller = driver.controller
    device_registry = dr.async_get(hass)
    found: dict[str, bool] = {}
    for node in controller.nodes.values():
        # The controller is the stick in Home Assistant's own machine.
        if node.is_controller_node:
            continue

        device = device_registry.async_get_device_by_identifier(
            (ZWAVE_JS, f"{controller.home_id}-{node.node_id}"), entry.entry_id
        )
        # A node Home Assistant has no device for has nothing to judge.
        if device is None:
            continue

        found[device.id] = node.status == _NODE_STATUS_DEAD

    return found


def _async_read_matter(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, bool]:
    """Return whether each Matter device is offline, by its device ID.

    A node the Matter server calls unavailable takes all its devices with it.
    A bridged device is also offline when its bridge says it is not reachable.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.matter.const import (  # noqa: PLC0415
        ID_TYPE_DEVICE_ID,
    )

    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.matter.helpers import (  # noqa: PLC0415
        get_device_id,
        get_matter,
    )

    client = get_matter(hass).matter_client
    # Disconnected, the client keeps its server info and nodes as they last were.
    if not client.connection.connected or client.server_info is None:
        msg = "Matter is loaded, but its client is not connected"
        raise _CouldNotReadError(msg)

    device_registry = dr.async_get(hass)
    found: dict[str, bool] = {}
    for node in client.get_nodes():
        for endpoint in node.endpoints.values():
            identifier = get_device_id(client.server_info, endpoint)
            device = device_registry.async_get_device_by_identifier(
                (MATTER, f"{ID_TYPE_DEVICE_ID}_{identifier}"), entry.entry_id
            )
            if device is None:
                continue

            # A bridge may say nothing about a device behind it: then there is no
            # device info. Home Assistant takes that one as reachable, too.
            offline = not node.available or (
                endpoint.is_bridged_device
                and endpoint.device_info is not None
                and endpoint.device_info.reachable is False
            )
            # Several endpoints can make up one device.
            found[device.id] = found.get(device.id, False) or offline

    return found


_READERS: Final[dict[str, Callable[[HomeAssistant, ConfigEntry], dict[str, bool]]]] = {
    ZHA: _async_read_zha,
    ZWAVE_JS: _async_read_zwave_js,
    MATTER: _async_read_matter,
}


@callback
def _async_read_networks(
    hass: HomeAssistant,
) -> tuple[dict[str, bool], set[str]] | None:
    """Return the devices judged now, and the devices whose timer stays.

    Only a loaded entry is judged. One that is not loaded right now, like
    one reloading or retrying, keeps the timers of its devices: its network
    is not saying anything, either way. None when a loaded network could
    not be read: a share over half the home is not the home.

    What Spook's skip list or label keeps out is not judged: the device, the
    device it is part of, its area or its floor. The same as for Spook's
    repairs, and for the batteries.
    """
    device_registry = dr.async_get(hass)
    exclusions = async_get_exclusions(hass)
    judged: dict[str, bool] = {}
    kept: set[str] = set()

    for domain, read in _READERS.items():
        for entry in hass.config_entries.async_entries(
            domain, include_ignore=False, include_disabled=False
        ):
            if entry.state is not ConfigEntryState.LOADED:
                kept.update(
                    device.id
                    for device in dr.async_entries_for_config_entry(
                        device_registry, entry.entry_id
                    )
                )
                continue

            try:
                found = read(hass, entry)
            except (
                _CouldNotReadError,
                AttributeError,
                ImportError,
                KeyError,
                TypeError,
                ValueError,
            ):
                LOGGER.debug(
                    "Spook could not read which %s devices are offline",
                    domain,
                    exc_info=True,
                )
                return None

            for device_id, offline in found.items():
                device = device_registry.async_get(device_id)
                if device is None or device.disabled:
                    continue

                if exclusions.is_excluded("device", device_id):
                    continue

                judged[device_id] = offline

    return judged, kept


@callback
def async_read_mesh_devices(hass: HomeAssistant, lasts: Lasts) -> dict[str, Reading]:
    """Return the share of Zigbee, Z-Wave and Matter devices that are not offline.

    A device counts once it has been offline for a day, or the hours set.
    The device registry ID is the finding: it is the same kind of ID for every
    network, is kept over a restart, and is what tells whether the device
    is disabled.
    """
    # A skipped device's timer goes, like that of a disabled one, whatever its
    # network says or does not say right now. Somebody who skips a device
    # said they know: taken off the list again, it gets a day of its own.
    exclusions = async_get_exclusions(hass)
    for device_id in lasts.async_findings(MESH_DEVICES_OFFLINE):
        if exclusions.is_excluded("device", device_id):
            lasts.async_forget(MESH_DEVICES_OFFLINE, device_id)

    if (networks := _async_read_networks(hass)) is None:
        # Every other timer stays: nothing was learned about any device.
        return {MESH_DEVICES_OFFLINE: Reading(CheckState.COULD_NOT_LOOK)}

    judged, kept = networks
    counts_after = async_get_settings(hass).happiness_counts_after
    lasts.async_forget_all_but(MESH_DEVICES_OFFLINE, judged.keys() | kept)

    found = []
    for device_id, offline in judged.items():
        if not offline:
            lasts.async_forget(MESH_DEVICES_OFFLINE, device_id)
            continue

        # Asking whether it lasted also notes the first sighting, so that comes
        # before asking when it was.
        found.append(
            Found(
                FoundKind.DEVICE,
                device_id,
                counts=lasts.async_has_lasted(
                    MESH_DEVICES_OFFLINE, device_id, counts_after
                ),
                first_seen=lasts.async_first_seen(MESH_DEVICES_OFFLINE, device_id),
            )
        )

    return {
        MESH_DEVICES_OFFLINE: found_reading(
            len(judged), found, counts_after, dt_util.utcnow()
        )
    }
