"""Spook - Your homie. Discovery's ears for Bluetooth.

Home Assistant's Bluetooth only looks for the devices of integrations it
has. This listener asks it for the devices of the catalog as well: one
callback per rule, with the rule as Home Assistant's own matcher, so its
Bluetooth does the matching, the same way it does for a manifest. The
rule's checks, if it has any, come after, here.

Passive only. Spook never asks a scanner to scan actively for a suggestion:
it hears what Home Assistant hears anyway, and nothing more.
"""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING

from homeassistant.components import bluetooth
from homeassistant.core import callback

from ...const import LOGGER
from ..matching import bluetooth_checks_pass, bluetooth_entry_matches

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

    from ..entries import BluetoothRule, CatalogEntry


class BluetoothListener:
    """Ask Home Assistant's Bluetooth for the devices of the catalog."""

    def __init__(
        self,
        hass: HomeAssistant,
        catalog: Iterable[CatalogEntry],
        found: Callable[[CatalogEntry, bluetooth.BluetoothServiceInfoBleak], None],
        gone: Callable[[str], None],
        again: Callable[[CatalogEntry, bluetooth.BluetoothServiceInfoBleak], None],
    ) -> None:
        """Set up the listener, without listening yet.

        `found` hears of the first advertisement of a device that matches an
        entry, with the entry. `again` hears the ones after it, so the latest
        is at hand when the device is handed over. `gone` hears the address
        of a device Home Assistant no longer hears.
        """
        self._hass = hass
        self._catalog = tuple(entry for entry in catalog if entry.bluetooth)
        self._found = found
        self._gone = gone
        self._again = again
        self._unsubscribe: list[CALLBACK_TYPE] = []

        # The devices handled already, by integration and address, with what
        # stops following whether they are still there. A device advertises
        # many times a second, and Home Assistant's Bluetooth calls back for
        # each change. One card per device is plenty.
        self._heard: dict[tuple[str, str], CALLBACK_TYPE] = {}

    async def async_start(self) -> None:
        """Start listening.

        Each callback first hears what Home Assistant's Bluetooth heard
        already, then what comes in. Without an adapter there is nothing to
        hear, and nothing to say about it either.
        """
        for entry in self._catalog:
            for rule in entry.bluetooth:
                self._unsubscribe.append(
                    bluetooth.async_register_callback(
                        self._hass,
                        partial(self._async_rule_advertisement, entry, rule),
                        rule.matcher,
                        bluetooth.BluetoothScanningMode.PASSIVE,
                    )
                )

        if self._unsubscribe:
            LOGGER.debug(
                "Discovery listens to Bluetooth for: %s",
                ", ".join(entry.domain for entry in self._catalog),
            )

    async def async_stop(self) -> None:
        """Stop listening, and stop following the devices heard."""
        for unsubscribe in self._unsubscribe:
            unsubscribe()
        self._unsubscribe.clear()

        for stop_tracking in self._heard.values():
            stop_tracking()
        self._heard.clear()

    @callback
    def async_look_again(self, address: str) -> None:
        """Look at a device once more, like when it was heard just now.

        What follows it going away stays: if the advertisement no longer
        matches, the device still loses its card once it goes quiet.
        """
        # The connectable advertisement first, like Home Assistant's own
        # rediscovery: a rule that asks for a connectable device never
        # matches the other kind.
        info = bluetooth.async_last_service_info(
            self._hass, address, connectable=True
        ) or bluetooth.async_last_service_info(self._hass, address, connectable=False)
        if info is None:
            return

        for entry in self._catalog:
            if not bluetooth_entry_matches(entry, info):
                continue

            if (entry.domain, address) in self._heard:
                self._found(entry, info)
            else:
                self._async_advertisement(
                    entry, info, bluetooth.BluetoothChange.ADVERTISEMENT
                )

    @property
    def heard(self) -> set[str]:
        """Return the addresses of the devices reported, until they go away."""
        return {address for _domain, address in self._heard}

    @callback
    def _async_rule_advertisement(
        self,
        entry: CatalogEntry,
        rule: BluetoothRule,
        info: bluetooth.BluetoothServiceInfoBleak,
        change: bluetooth.BluetoothChange,
    ) -> None:
        """Pass on an advertisement Home Assistant matched, if it passes the checks.

        One that does not is not reported, not even again: a device that
        stops passing them keeps its card until it goes quiet, the same as
        one that stops matching.
        """
        if not bluetooth_checks_pass(rule, info):
            return

        self._async_advertisement(entry, info, change)

    @callback
    def _async_advertisement(
        self,
        entry: CatalogEntry,
        info: bluetooth.BluetoothServiceInfoBleak,
        _change: bluetooth.BluetoothChange,
    ) -> None:
        """Report a device to discovery, once, until it goes away."""
        key = (entry.domain, info.address)
        if key in self._heard:
            self._again(entry, info)
            return

        # A device with a random address shows up under a new one now and
        # then. The old one stops being heard, and goes away with its card.
        #
        # Followed the way the entry matches, not the way this advertisement
        # was heard. An entry that takes advertisements of any kind keeps
        # its card while any adapter hears the device, a passive proxy too.
        # One that asks for a connection loses it once no adapter that can
        # connect hears it, as the integration could not reach it anymore.
        self._heard[key] = bluetooth.async_track_unavailable(
            self._hass,
            partial(self._async_unavailable, key),
            info.address,
            connectable=not _takes_any_advertisement(entry),
        )
        self._found(entry, info)

    @callback
    def _async_unavailable(
        self, key: tuple[str, str], _info: bluetooth.BluetoothServiceInfoBleak
    ) -> None:
        """Forget a device Home Assistant no longer hears, and report it gone."""
        if (stop_tracking := self._heard.pop(key, None)) is None:
            return

        stop_tracking()
        if not any(other[1] == key[1] for other in self._heard):
            self._gone(key[1])


def _takes_any_advertisement(entry: CatalogEntry) -> bool:
    """Return whether an entry takes advertisements of devices that cannot connect.

    Home Assistant's matcher asks for a connectable device unless the rule
    says `connectable: false`.
    """
    return any(not rule.matcher.get("connectable", True) for rule in entry.bluetooth)
