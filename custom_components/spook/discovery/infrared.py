"""Spook - Your homie. What discovery knows of infrared.

A remote control does not announce a device the way a network does. A
receiver hears its button presses, and the code it sends can say who made
the device it is for. Home Assistant hears those through its infrared
receivers, and has integrations for some of the makers, but nothing puts
the two together. These are the pieces discovery needs for that: what it
tells a flow about what was heard, and the decoders and code tables of the
library Home Assistant ships.

That library comes along with Home Assistant's infrared integration. On some
installations it is only there once that integration is set up, so a rule
is read into decoders when it is about to be heard, not when the catalog is.
"""

from __future__ import annotations

from dataclasses import dataclass
from importlib import import_module
from typing import TYPE_CHECKING, Any

from ..const import LOGGER
from .schema import INFRARED_ADDRESS_DECODERS, INFRARED_FRAME_DECODERS, KIND_FRAME

if TYPE_CHECKING:
    from .entries import InfraredRule

# Where the decoders and code tables live, in the library Home Assistant's
# infrared integration requires.
_COMMANDS_PACKAGE = "infrared_protocols.commands"
_CODES_PACKAGE = "infrared_protocols.codes"


@dataclass(frozen=True, slots=True)
class InfraredServiceInfo:
    """What a receiver heard, as discovery passes it on.

    No timings and no commands: only that a receiver heard a remote control
    of a kind somebody has an integration for. What a household watches, or
    when, is nobody's business, and Spook keeps none of it.
    """

    #: The receiver that heard it, its entity ID.
    receiver: str

    #: What the rule that heard it found, when it says more than the entry:
    #: one integration can be for an air conditioner and a TV of one maker.
    device: str | None = None

    #: Whether the integration needs an infrared emitter to set it up.
    emitter: bool = True


def decoder(name: str) -> Any | None:
    """Return a decoder of the library, by its name in the catalog.

    None when the running Home Assistant does not ship it: the library is
    missing, or a version without that decoder. A rule that needs it stays
    off, without a word: nothing is wrong.
    """
    module = INFRARED_FRAME_DECODERS.get(name) or INFRARED_ADDRESS_DECODERS.get(name)
    if module is None:
        return None

    try:
        found = getattr(import_module(f"{_COMMANDS_PACKAGE}.{module}"), name, None)
    except ImportError:
        return None

    if not callable(getattr(found, "from_raw_timings", None)):
        return None

    return found


def code_table(name: str) -> Any | None:
    """Return a code table of the library, by its name in the catalog.

    None when the running Home Assistant does not ship it, like `decoder`.
    """
    module, _, class_name = name.rpartition(".")
    try:
        return getattr(import_module(f"{_CODES_PACKAGE}.{module}"), class_name, None)
    except ImportError:
        return None


@dataclass(frozen=True, slots=True)
class ReadRule:
    """A rule, read into the decoders and commands of the library."""

    rule: InfraredRule
    decoders: tuple[Any, ...]

    #: The commands of its code tables on its address, by number. Empty for
    #: a frame rule: one frame its decoders take is enough.
    commands: frozenset[int] = frozenset()

    #: Of those, the commands only this maker sends.
    exclusive: frozenset[int] = frozenset()


def read_rule(rule: InfraredRule) -> ReadRule | None:
    """Return a rule read into what the library has, None when it cannot hear.

    Quietly None when the running Home Assistant ships a library without a
    decoder or code table the rule names: an older one is nothing wrong. A
    word in the debug log when the library has them all but they do not fit
    together: a code table without a command for the rule's decoder and
    address, or an exclusive command the tables do not have. That rule
    would never match anything, and staying silent about it hides a mistake.
    """
    decoders = tuple(decoder(name) for name in rule.decoders)
    tables = tuple(code_table(name) for name in rule.codes)
    if any(found is None for found in (*decoders, *tables)):
        return None

    if rule.kind == KIND_FRAME:
        return ReadRule(rule=rule, decoders=decoders)

    # The commands the way the integration sends them: each code built into
    # a command, kept when it is the rule's decoder and address.
    commands: set[int] = set()
    exclusive: set[int] = set()
    names: set[str] = set()
    for table in tables:
        for code in table:
            built = code.to_command()
            if not isinstance(built, decoders[0]) or built.address != rule.address:
                continue
            commands.add(built.command)
            names.add(code.name)
            if code.name in rule.exclusive:
                exclusive.add(built.command)

    if not commands or not set(rule.exclusive) <= names:
        LOGGER.debug(
            "Discovery leaves an infrared rule out: its code tables %s have no "
            "%s on address %s, or not all of %s",
            ", ".join(rule.codes),
            rule.decoders[0],
            hex(rule.address or 0),
            ", ".join(rule.exclusive) or "its commands",
        )
        return None

    return ReadRule(
        rule=rule,
        decoders=decoders,
        commands=frozenset(commands),
        exclusive=frozenset(exclusive),
    )
