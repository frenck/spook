"""Spook - Your homie. X-ray's real links: who talks to whom, how well, since when.

X-ray's model knows what a device connects through by Home Assistant's
registry: a Zigbee sensor hangs on the coordinator. Over the air it talks to
a router plug two rooms away. This reads that: the links the networks
themselves know of, how strong each is, and how old that knowledge is.

Read from what each integration already knows, never by asking the network.
Nothing here starts a scan, wakes a sleeping device or sends a frame. What
is old is said to be old. What is not known is absent, never "fine".

One exception, and only when a person says so: X-ray can ask Zigbee2MQTT
for its network map, on a press in the panel. Never by itself, on a timer
or on a start. See `zigbee2mqtt_routes.py`.

## Writing a reader for another network

One module per network in this package, with one class, based on
`link.LinkReader`:

    class ZwaveJsLinks(LinkReader):
        domain = "zwave_js"
        protocol = PROTOCOL_ZWAVE

        @override
        async def async_read(self) -> Found:
            ...

and the class added to `READERS` below. One reader is made per loaded
config entry of `domain`, and stopped when that entry unloads.

- `async_read` answers what the integration knows right now, as `Link`s and
  `Signal`s. Read from memory. Raise `CouldNotReadError` with a `PROBLEM_`
  code when there is nothing to read for a reason a person can act on. A
  new code goes in `PROBLEMS`, with its sentence in `translations/en.json`.
  Raise `NothingHereError` when the entry holds no such network at all,
  like a broker without Zigbee2MQTT: it is then left out, said nowhere.
  Set `title` when the entry's title is not what a person calls the
  network, like Zigbee2MQTT on the MQTT entry. Answer `has_network` when
  an entry may hold no such network, by what stays while it is not
  loaded: one without is left out, instead of said not loaded.
  Any other exception is caught, logged once at debug, and said as
  `could_not_read`: a reader never takes X-ray down.
- `async_start` and `async_stop` are for following, without asking the
  network anything: like listening for the scans the integration runs by
  itself, to know when a link was measured. Call `self.changed()` when what
  `async_read` answers may have changed. Both optional, and guarded too: a
  reader that could not start following still reads.
- Give every link its age in `measured`. Exact when known, "at least this
  old" when only that is known, `UNKNOWN` when nothing is.
- A node Home Assistant has no device for keeps its address in `from_node`
  or `to_node`, with the device None. Map nodes to devices the way the
  integration registered them, by its own identifiers or connections, never
  by name.
- Strength in words comes from one `Strengths` table per network, in its
  module, with where its numbers come from and why.
- A `Link` is a link between two nodes. `uses` is the route a node takes on
  its way to Home Assistant, and `to_home` marks the last hop. Without
  `uses`, the two hear each other, and that is all. A `Signal` is how well
  a device's last message arrived, with no claim about who it came through.
  Never make up a route from the registry's `via_device_id`: that is
  X-ray's `way_home`, and it is something else.
- A network that routes by source, like Z-Wave, has a route per node, and
  a repeater on it may go home another way itself. Set `route_for` on every
  hop of such a route to the node it is the route of: a route is then
  followed by its own hops only. The same two nodes on the routes of two
  nodes are two links, each with its own number and age.
- A route is `uses` only when a message arrived by it. A link a message
  was tried over and did not arrive by is `tried`, with strength `none`
  where it broke.
- Say how the network knows in `known_from`: from a routing table, from a
  parent that names its child, or worked out from who hears whom. A route
  worked out is the likely one, and the page and tools say so.
- Give every link and signal the `entry_id` it was read from. An address
  is only unique in its own network: two networks of one protocol, like
  ZHA next to Zigbee2MQTT, may share one. A route never leaves its network.
- Whatever the integration keeps inside, read it with care: a
  `defaultdict` grows a key on every lookup.
- A reader whose links or signals can be of another network than its
  `protocol` names them all in `gives`, so a question about one network
  reads only the readers that can answer it.
- A node Home Assistant has no device for may have a name on its network,
  like a Thread border router's host name. Give it in `from_name` or
  `to_name`. Never next to a device: the registry names those.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntryChange,
    ConfigEntryState,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import (
    async_dispatcher_connect,
    async_dispatcher_send,
)
from homeassistant.util.hass_dict import HassKey

from ...const import LOGGER
from .bluetooth import BluetoothLinks
from .fritz import FritzLinks
from .hue import HueLinks
from .link import (
    PROBLEM_COULD_NOT_READ,
    PROBLEM_NOT_LOADED,
    CouldNotReadError,
    Found,
    Link,
    LinkReader,
    Links,
    NothingHereError,
    Signal,
    Source,
    Unnamed,
)
from .matter import MatterLinks
from .mikrotik import MikrotikLinks
from .omada import OmadaLinks
from .overkiz import OverkizLinks
from .unifi import UnifiLinks
from .zha import ZhaLinks
from .zigbee2mqtt import Zigbee2MqttLinks
from .zigbee2mqtt_routes import async_setup_zigbee2mqtt_routes
from .zwave_js import ZwaveJsLinks

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import CALLBACK_TYPE

DATA_XRAY_LINKS: HassKey[XrayLinks] = HassKey("spook_xray_links")

# Sent with the devices whose route, or its strength in words, changed. X-ray
# ticks about it for whoever follows the home.
SIGNAL_XRAY_LINKS_CHANGED: Final = "spook_xray_links_changed"

#: Every network X-ray reads links of, by the integration it reads them from.
READERS: Final[dict[str, type[LinkReader]]] = {
    reader.domain: reader
    for reader in (
        ZhaLinks,
        Zigbee2MqttLinks,
        MatterLinks,
        ZwaveJsLinks,
        BluetoothLinks,
        HueLinks,
        OverkizLinks,
        UnifiLinks,
        OmadaLinks,
        MikrotikLinks,
        FritzLinks,
    )
}

# The key of how a read went, next to the links and signals it found: no
# problem, its problem, or absent, a network the entry holds no more.
_OUTCOME: Final = ("outcome",)
_ABSENT: Final = "absent"

# How long a change waits for more. A Zigbee scan goes router by router,
# a second or two each: one scan is one change.
_CHANGED_COOLDOWN: Final = 30.0

# What an answer says of a link or a signal, in words, by what it is
# about, with the devices it is about. A link is about whose route it is
# on and its two nodes: the same two nodes on the routes of two nodes are
# two links.
type _Judged = dict[
    tuple[str | None, ...],
    tuple[tuple[str | bool | None, ...], tuple[str | None, ...]],
]


def _judged(found: Found) -> _Judged:
    """Return what a reader found, the way a change is judged.

    Every word an answer carries: of every link, those only heard too,
    its network, whether it is a route, how it is known, which end
    measured it, how strong it is, whether `from` sleeps, the names of its
    ends and the port of a cable; of every signal, how strong, its status and whether it
    is known when; how many clients without a device an access point or
    switch has; and every device that only listens. The numbers of a
    strength are left out on purpose: a
    signal that wobbles is no change. Its word changing is, and so is a word
    that is no longer of now.
    """
    # A hop of a node's own route is about that node's device too: its way
    # home changed. Its first hop says which device that is.
    owners = {
        link.route_for: link.from_device
        for link in found.links
        if link.route_for is not None and link.from_node == link.route_for
    }
    judged: _Judged = {
        ("link", link.route_for, link.from_node, link.to_node): (
            (
                link.protocol,
                link.uses,
                link.known_from,
                link.heard_by,
                link.strength,
                link.sleeps,
                link.from_name,
                link.to_name,
                link.port,
            ),
            (link.from_device, link.to_device, owners.get(link.route_for)),
        )
        for link in found.links
    }
    judged.update(
        (
            ("signal", signal.node),
            (
                (signal.strength, signal.status, signal.measured.at is None),
                (signal.device,),
            ),
        )
        for signal in found.signals
    )
    judged.update(
        (
            ("unnamed", each.protocol, each.node),
            ((each.count,), (each.device,)),
        )
        for each in found.unnamed
    )
    judged.update(
        (("listen_only", device), ((True,), (device,))) for device in found.listen_only
    )
    return judged


class XrayLinks:  # pylint: disable=too-many-instance-attributes
    """Every reader of every loaded network, and a tick when links change.

    Started with Spook, so a reader hears the scans its network runs from
    the start: a link measured while nobody looked still has its age.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        """Get ready, without reading anything yet."""
        self.hass = hass
        self._readers: dict[str, LinkReader] = {}
        self._failed: set[tuple[str, str]] = set()
        self._stop_following: CALLBACK_TYPE | None = None
        # The links of each entry when last compared.
        self._known: dict[str, _Judged] = {}
        self._dirty: set[str] = set()
        # The entries that loaded or went since the last comparison: a page
        # may have read them in between, whatever their links are now.
        self._loaded_or_went: set[str] = set()
        self._changed = Debouncer(
            hass,
            LOGGER,
            cooldown=_CHANGED_COOLDOWN,
            immediate=False,
            function=self._async_check,
        )

    @callback
    def async_start(self) -> None:
        """Start a reader for every loaded network, and for every one to come."""
        self._stop_following = async_dispatcher_connect(
            self.hass, SIGNAL_CONFIG_ENTRY_CHANGED, self._async_entry_changed
        )
        for domain in READERS:
            for entry in self.hass.config_entries.async_loaded_entries(domain):
                self._async_start_reader(entry)

    @callback
    def async_stop(self) -> None:
        """Stop every reader, and tick no more."""
        if self._stop_following is not None:
            self._stop_following()
            self._stop_following = None
        self._changed.async_shutdown()
        for entry_id in list(self._readers):
            self._async_stop_reader(entry_id)

    @callback
    def _async_entry_changed(
        self, change: ConfigEntryChange, entry: ConfigEntry
    ) -> None:
        """Start or stop the reader of an entry that loaded or went."""
        if entry.domain not in READERS:
            return

        loaded = (
            change is not ConfigEntryChange.REMOVED
            and entry.state is ConfigEntryState.LOADED
        )
        if loaded and entry.entry_id not in self._readers:
            # Loaded while X-ray follows: from nothing, as a page may have
            # drawn it not loaded. Only what is loaded at the start is no
            # change.
            self._known.setdefault(entry.entry_id, {})
            self._loaded_or_went.add(entry.entry_id)
            self._async_start_reader(entry)
        elif not loaded and entry.entry_id in self._readers:
            self._async_stop_reader(entry.entry_id)
            self._loaded_or_went.add(entry.entry_id)
            self._async_note(entry.entry_id)
        elif change is ConfigEntryChange.REMOVED:
            # Gone for good while not loaded: no longer "not loaded" either.
            self._loaded_or_went.add(entry.entry_id)
            self._async_note(entry.entry_id)

    @callback
    def _async_start_reader(self, entry: ConfigEntry) -> None:
        """Start following one entry's network. One that fails reads anyway."""
        entry_id = entry.entry_id
        reader = READERS[entry.domain](
            self.hass, entry, lambda: self._async_note(entry_id)
        )
        self._readers[entry_id] = reader
        try:
            reader.async_start()
        except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            self._async_log_once(reader, "follow")

        # What it knows now, to compare the next change with.
        self._async_note(entry_id)

    @callback
    def _async_stop_reader(self, entry_id: str) -> None:
        """Stop following one entry's network."""
        reader = self._readers.pop(entry_id)
        try:
            reader.async_stop()
        except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            self._async_log_once(reader, "stop following")

    @callback
    def _async_log_once(self, reader: LinkReader, what: str) -> None:
        """Log a reader that failed, once per entry and what it failed at.

        At debug: a network Spook cannot read is no error of the home.
        """
        key = (reader.entry.entry_id, what)
        if key in self._failed:
            return

        self._failed.add(key)
        LOGGER.debug(
            "X-ray could not %s the %s links of %s",
            what,
            reader.protocol,
            reader.entry.title,
            exc_info=True,
        )

    @callback
    def _async_has_network(
        self, reader_class: type[LinkReader], entry: ConfigEntry
    ) -> bool:
        """Return whether an entry not loaded holds a network to say so of.

        One that cannot tell has one: better a network said not loaded than
        one left out.
        """
        try:
            return reader_class.has_network(self.hass, entry)
        except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            LOGGER.debug(
                "X-ray could not tell if %s holds %s links",
                entry.title,
                reader_class.protocol,
                exc_info=True,
            )
            return True

    async def _async_read_one(self, reader: LinkReader) -> Found | str | None:
        """Return what one reader knows, or the problem that it could not say.

        None when its entry holds no network to read at all.
        """
        try:
            return await reader.async_read()
        except NothingHereError:
            return None
        except CouldNotReadError as err:
            return err.problem
        except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            self._async_log_once(reader, "read")
            return PROBLEM_COULD_NOT_READ

    async def async_read(  # pylint: disable=too-many-locals
        self, protocol: str | None = None
    ) -> Links:
        """Return every link known now, of one network or of all.

        A network set up but not loaded right now says so. One without an
        entry is not there at all: there is nothing to say. A link or signal
        is of the network it says, not of its reader's: Matter reads Thread
        links and Wi-Fi signals. The devices that only listen are of their
        reader's own network, so only asked for all, or for that one: an
        RTS blind of a TaHoma is no Zigbee device.
        """
        links: list[Link] = []
        signals: list[Signal] = []
        sources: list[Source] = []
        unnamed: list[Unnamed] = []

        def wanted(found: Link | Signal | Unnamed) -> bool:
            return protocol is None or found.protocol == protocol

        for domain, reader_class in READERS.items():
            if protocol is not None and protocol not in (
                reader_class.gives or (reader_class.protocol,)
            ):
                continue

            for entry in self.hass.config_entries.async_entries(
                domain, include_ignore=False, include_disabled=False
            ):
                problem: str | None = None
                gave = False
                listen_only: tuple[str, ...] = ()
                if (reader := self._readers.get(entry.entry_id)) is None:
                    if not self._async_has_network(reader_class, entry):
                        continue
                    problem = PROBLEM_NOT_LOADED
                elif (found := await self._async_read_one(reader)) is None:
                    continue
                elif isinstance(found, str):
                    problem = found
                else:
                    wanted_links = [link for link in found.links if wanted(link)]
                    wanted_signals = [
                        signal for signal in found.signals if wanted(signal)
                    ]
                    wanted_unnamed = [each for each in found.unnamed if wanted(each)]
                    links.extend(wanted_links)
                    signals.extend(wanted_signals)
                    unnamed.extend(wanted_unnamed)
                    # A count of clients is something it said of that network.
                    gave = bool(wanted_links or wanted_signals or wanted_unnamed)
                    listen_only = (
                        found.listen_only
                        if protocol in (None, reader_class.protocol)
                        else ()
                    )

                # A reader of another network only counts with some of this
                # one, or with a problem: then it could not tell.
                if (
                    protocol not in (None, reader_class.protocol)
                    and not gave
                    and problem is None
                ):
                    continue

                sources.append(
                    Source(
                        protocol=reader_class.protocol,
                        integration=domain,
                        entry_id=entry.entry_id,
                        title=reader_class.title or entry.title,
                        problem=problem,
                        listen_only=listen_only,
                    )
                )

        # The routes first, then by network and node: the same every time.
        links.sort(
            key=lambda link: (
                not link.uses,
                link.protocol,
                link.entry_id,
                link.from_node,
                link.to_node,
            )
        )
        signals.sort(key=lambda signal: (signal.protocol, signal.entry_id, signal.node))
        unnamed.sort(key=lambda each: (each.protocol, each.entry_id, each.node))
        return Links(tuple(links), tuple(signals), tuple(sources), tuple(unnamed))

    @callback
    def _async_note(self, entry_id: str) -> None:
        """Compare an entry's links in a moment, for a tick if they changed."""
        self._dirty.add(entry_id)
        self._changed.async_schedule_call()

    async def async_note_start(self) -> None:
        """Note what every loaded network knows right now: no change.

        Right away, not a while later: it is what a page reads right after
        the start, so a change right after it is a change too.
        """
        self._changed.async_cancel()
        # Under the debouncer's lock, so a comparison it starts meanwhile
        # waits for this one instead of running next to it.
        async with self._changed.async_lock():
            await self._async_check()

    async def _async_check(self) -> None:
        """Compare what changed, and ask again for what changed meanwhile.

        A read may wait. The debouncer drops a call that comes due while
        one runs, so a change heard in the meantime asks for one more.
        """
        await self._async_compare()
        if self._dirty:
            self._changed.async_schedule_call()

    async def _async_judge(self, entry_id: str) -> _Judged:
        """Return what an entry's reader found, and how the read went.

        How the read went is a change too, with no devices: a problem that
        came or went, or a network that is there now.
        """
        now: _Judged = {}
        outcome: str | None = PROBLEM_NOT_LOADED
        if (reader := self._readers.get(entry_id)) is not None:
            found = await self._async_read_one(reader)
            if isinstance(found, Found):
                now, outcome = _judged(found), None
            else:
                outcome = _ABSENT if found is None else found
        now[_OUTCOME] = ((outcome,), ())
        return now

    async def _async_compare(self) -> None:
        """Tick for the devices whose links, or their strength in words, changed.

        And for how a read went: a problem that came or went, or a network
        that came, ticks with no devices.

        The first comparison of an entry loaded when X-ray started only
        notes what it knows: no page drew anything yet. One that loads or
        goes while X-ray follows ticks, with all it had and has, even when
        that is the same or nothing: a page may have read it not loaded in
        between. One that is removed is forgotten.
        """
        dirty, self._dirty = self._dirty, set()
        loaded_or_went, self._loaded_or_went = self._loaded_or_went, set()
        devices: set[str] = set()
        changed = False
        for entry_id in dirty:
            first = entry_id not in self._known and entry_id not in loaded_or_went
            before = self._known.pop(entry_id, {})
            now = await self._async_judge(entry_id)
            if self.hass.config_entries.async_get_entry(entry_id) is not None:
                self._known[entry_id] = now
            if first:
                continue

            # Loaded or went: everything it had or has, even when the same.
            changed_anyway = entry_id in loaded_or_went
            for key in before.keys() | now.keys():
                if before.get(key) == now.get(key) and not changed_anyway:
                    continue
                changed = True
                for judged in (before.get(key), now.get(key)):
                    if judged is not None:
                        devices.update(end for end in judged[1] if end is not None)

        # Ticks for any change, also one between nodes without a device, and
        # for a network that loaded or went, links or not: a page says so.
        if changed or loaded_or_went:
            async_dispatcher_send(self.hass, SIGNAL_XRAY_LINKS_CHANGED, devices)


@callback
def async_get_links(hass: HomeAssistant) -> XrayLinks | None:
    """Return the readers of every network, None while Spook is not loaded."""
    return hass.data.get(DATA_XRAY_LINKS)


async def async_read_links(
    hass: HomeAssistant, protocol: str | None = None
) -> Links | None:
    """Return every link known now, None while Spook is not loaded.

    Also None when Spook went while reading: a read can wait on a network,
    like Matter's on its server. Whatever asks the model of the home after
    it would start a new one then, following the registries with nobody
    left to stop it. This holds only while the caller asks for the model
    right after, with no await in between.
    """
    if (readers := async_get_links(hass)) is None:
        return None

    found = await readers.async_read(protocol)
    if async_get_links(hass) is not readers:
        return None

    return found


async def async_setup_xray_links(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Start following every network's links, and return how to stop.

    The routes a person asked Zigbee2MQTT for are loaded first: they are
    links of its network from the start.
    """
    stop_routes = await async_setup_zigbee2mqtt_routes(hass)
    links = hass.data[DATA_XRAY_LINKS] = XrayLinks(hass)
    links.async_start()
    await links.async_note_start()

    @callback
    def _async_stop() -> None:
        """Stop, and take it along: a stopped one answers nobody."""
        links.async_stop()
        if hass.data.get(DATA_XRAY_LINKS) is links:
            del hass.data[DATA_XRAY_LINKS]
        stop_routes()

    return _async_stop
