"""Spook - Your homie. The entries of the discovery catalog, loaded.

Each file in `catalog/` is one integration, with the rules that tell its
devices apart: one from the Marketplace, or one Home Assistant has built in
for devices its own discovery cannot hear. They are read once, checked against the
schema, and turned into frozen dataclasses. A file that fails is logged and
left out. The others keep working: one typo should not take down the rest.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import probatio

import homeassistant.components

from ..const import LOGGER
from .schema import (
    CARD_DEVICE,
    CARD_INTEGRATION,
    CATALOG_ENTRY,
    PROTOCOL_APPS,
    PROTOCOL_BLUETOOTH,
    PROTOCOL_DHCP,
    PROTOCOL_INFRARED,
    PROTOCOL_SSDP,
    PROTOCOL_ZEROCONF,
)

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.components.bluetooth import BluetoothCallbackMatcher

CATALOG_PATH: Final = Path(__file__).parent / "catalog"


@dataclass(frozen=True, slots=True)
# One field per thing a check can say, so one more with some new checks.
# pylint: disable-next=too-many-instance-attributes
class Check:
    """One extra check of a rule, on what the device announces.

    Which fields a check has depends on the check, the schema says which.
    """

    check: str
    key: str | None = None
    value: str | int | None = None
    separator: str | None = None
    index: int | None = None
    shape: str | None = None
    uuid: str | None = None
    values: tuple[int, ...] = ()
    min_length: int | None = None


@dataclass(frozen=True, slots=True)
class ZeroconfRule:
    """A zeroconf matcher, as a manifest has it, plus Spook's own checks."""

    type: str
    name: str | None
    properties: tuple[tuple[str, str], ...]
    require: tuple[Check, ...]


@dataclass(frozen=True, slots=True)
class SsdpRule:
    """An SSDP matcher, as a manifest has it, plus Spook's own checks."""

    match: tuple[tuple[str, str], ...]

    #: What the device is, when it is something else than the entry says.
    device: str | None = None

    require: tuple[Check, ...] = ()


@dataclass(frozen=True, slots=True)
class BluetoothRule:
    """A Bluetooth matcher, as a manifest has it.

    Kept as Home Assistant's own matcher, so its Bluetooth integration does
    the matching, the same way it does for a manifest.
    """

    match: tuple[tuple[str, Any], ...]
    require: tuple[Check, ...] = ()

    @property
    def matcher(self) -> BluetoothCallbackMatcher:
        """Return the matcher, as Home Assistant's Bluetooth takes it."""
        matcher: dict[str, Any] = {
            key: list(value) if isinstance(value, tuple) else value
            for key, value in self.match
        }
        return matcher  # type: ignore[return-value]


@dataclass(frozen=True, slots=True)
class DhcpRule:
    """A DHCP matcher, as a manifest has it, with the MAC address always there."""

    macaddress: str
    hostname: str | None


@dataclass(frozen=True, slots=True)
class AppsRule:
    """A service an app announces with the Supervisor, plus Spook's own checks."""

    service: str
    require: tuple[Check, ...]


@dataclass(frozen=True, slots=True)
# One field per thing a rule can say, like `Check`.
# pylint: disable-next=too-many-instance-attributes
class InfraredRule:
    """What a remote control sends, that tells its maker apart.

    `kind` says how much has to be heard, the schema says what each kind
    has: decoders for a frame, an address and code tables for the others.
    """

    kind: str
    decoders: tuple[str, ...]
    address: int | None = None
    codes: tuple[str, ...] = ()
    commands: int = 1
    exclusive: tuple[str, ...] = ()

    #: What the device is, when it is something else than the entry says.
    device: str | None = None

    #: Whether its integration needs an infrared emitter to set it up.
    emitter: bool = True


@dataclass(frozen=True, slots=True)
# One field of rules per protocol, so one more with every protocol.
# pylint: disable-next=too-many-instance-attributes
class CatalogEntry:
    """An integration, and how to recognise its devices.

    One from the Marketplace has its repository. One Home Assistant has
    built in has none: there is nothing to install.
    """

    domain: str
    repository: str | None
    name: str
    device: str
    zeroconf: tuple[ZeroconfRule, ...] = ()
    ssdp: tuple[SsdpRule, ...] = ()
    bluetooth: tuple[BluetoothRule, ...] = ()
    dhcp: tuple[DhcpRule, ...] = ()
    apps: tuple[AppsRule, ...] = ()
    card_per_integration: bool = False
    infrared: tuple[InfraredRule, ...] = ()

    @property
    def built_in(self) -> bool:
        """Return whether Home Assistant has it built in."""
        return self.repository is None

    @property
    def author(self) -> str:
        """Return who publishes it, the owner of its repository on GitHub."""
        if self.repository is None:
            return "Home Assistant"
        return self.repository.split("/", 1)[0]

    @property
    def repository_url(self) -> str:
        """Return where its code lives, or its documentation when built in."""
        if self.repository is None:
            return f"https://www.home-assistant.io/integrations/{self.domain}"
        return f"https://github.com/{self.repository}"


def load_catalog(path: Path = CATALOG_PATH) -> dict[str, CatalogEntry]:
    """Return the entries of the catalog by domain, the broken ones left out.

    Reads files, so not in the event loop.
    """
    entries: dict[str, CatalogEntry] = {}
    for file in sorted(path.glob("*.json")):
        if (entry := _load_entry(file)) is not None:
            entries[entry.domain] = entry
    return entries


def _load_entry(file: Path) -> CatalogEntry | None:
    """Return the entry in a file, or None when it cannot be used."""
    try:
        data = CATALOG_ENTRY(json.loads(file.read_text(encoding="utf-8")))
    except (OSError, ValueError, probatio.Invalid) as err:
        LOGGER.error("Discovery catalog entry %s is left out: %s", file.name, err)
        return None

    domain: str = data["domain"]
    if file.stem != domain:
        LOGGER.error(
            "Discovery catalog entry %s is left out: it is for %s",
            file.name,
            domain,
        )
        return None

    # An app names the integration it wants by its domain. A rule for
    # another one would suggest this integration for an app that wants that.
    if services := sorted(
        {
            rule["match"]["service"]
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_APPS
        }
        - {domain}
    ):
        LOGGER.error(
            "Discovery catalog entry %s is left out: an app rule is for %s",
            file.name,
            ", ".join(services),
        )
        return None

    if "repository" not in data:
        return _built_in_entry(file, data)

    # Home Assistant gained an integration of the same name. Its own
    # discovery is the better answer, and the custom one would replace it.
    if _is_built_in(domain):
        LOGGER.debug(
            "Discovery catalog entry %s is left out: Home Assistant has %s built in",
            file.name,
            domain,
        )
        return None

    return CatalogEntry(
        domain=domain,
        repository=data["repository"],
        name=data["name"],
        device=data["device"],
        card_per_integration=data.get("card", CARD_DEVICE) == CARD_INTEGRATION,
        zeroconf=tuple(
            _zeroconf_rule(rule)
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_ZEROCONF
        ),
        ssdp=tuple(
            SsdpRule(
                match=tuple(sorted(rule["match"].items())),
                device=rule.get("device"),
                require=_checks(rule.get("require", ())),
            )
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_SSDP
        ),
        bluetooth=tuple(
            _bluetooth_rule(rule)
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_BLUETOOTH
        ),
        dhcp=tuple(
            DhcpRule(
                macaddress=rule["match"]["macaddress"],
                hostname=rule["match"].get("hostname"),
            )
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_DHCP
        ),
        apps=tuple(
            AppsRule(
                service=rule["match"]["service"],
                require=_checks(rule.get("require", ())),
            )
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_APPS
        ),
    )


def _built_in_entry(file: Path, data: dict[str, Any]) -> CatalogEntry | None:
    """Return an entry for an integration Home Assistant has built in.

    None when the running Home Assistant does not have it yet: quietly, an
    older Home Assistant is nothing wrong. Whether it has the decoders and
    code tables the rules name is asked once its infrared integration is
    set up: the library comes along with that, not before.
    """
    domain: str = data["domain"]
    if not _is_built_in(domain):
        LOGGER.debug(
            "Discovery catalog entry %s is left out: Home Assistant has no %s yet",
            file.name,
            domain,
        )
        return None

    return CatalogEntry(
        domain=domain,
        repository=None,
        name=data["name"],
        device=data["device"],
        # A remote control has no name or address of its own, two receivers
        # that hear it hear the same device, and the integration's own setup
        # asks which one it is. Not one card per decoder either: makers share
        # those, NEC most of all.
        card_per_integration=True,
        infrared=tuple(
            _infrared_rule(rule)
            for rule in data["rules"]
            if rule["protocol"] == PROTOCOL_INFRARED
        ),
    )


def _infrared_rule(rule: dict[str, Any]) -> InfraredRule:
    """Return an infrared rule of an entry the schema passed."""
    match: dict[str, Any] = rule["match"]
    if "decoders" in match:
        return InfraredRule(
            kind=rule["kind"],
            decoders=tuple(match["decoders"]),
            device=rule.get("device"),
            emitter=rule.get("emitter", True),
        )

    return InfraredRule(
        kind=rule["kind"],
        decoders=(match["decoder"],),
        address=int(match["address"], 16),
        codes=tuple(match["codes"]),
        commands=rule["commands"],
        exclusive=tuple(match.get("exclusive", ())),
        device=rule.get("device"),
        emitter=rule.get("emitter", True),
    )


def _is_built_in(domain: str) -> bool:
    """Return whether Home Assistant ships an integration for the domain.

    The same check the loader makes before it loads a custom integration.
    """
    components = Path(homeassistant.components.__file__).parent
    return (components / domain / "manifest.json").is_file()


def _zeroconf_rule(rule: dict[str, Any]) -> ZeroconfRule:
    """Return a zeroconf rule of an entry the schema passed."""
    match: dict[str, Any] = rule["match"]
    return ZeroconfRule(
        type=match["type"],
        name=match.get("name"),
        properties=tuple(sorted(match.get("properties", {}).items())),
        require=_checks(rule.get("require", ())),
    )


def _bluetooth_rule(rule: dict[str, Any]) -> BluetoothRule:
    """Return a Bluetooth rule of an entry the schema passed."""
    return BluetoothRule(
        match=tuple(
            sorted(
                (key, tuple(value) if isinstance(value, list) else value)
                for key, value in rule["match"].items()
            )
        ),
        require=_checks(rule.get("require", ())),
    )


def _checks(checks: Iterable[dict[str, Any]]) -> tuple[Check, ...]:
    """Return the checks of a rule."""
    return tuple(
        Check(
            check=check["check"],
            key=check.get("key"),
            value=check.get("value"),
            separator=check.get("separator"),
            index=check.get("index"),
            shape=check.get("shape"),
            uuid=check.get("uuid"),
            values=tuple(check.get("values", ())),
            min_length=check.get("min_length"),
        )
        for check in checks
    )
