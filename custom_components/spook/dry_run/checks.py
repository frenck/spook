"""Spook - Your homie. What Home Assistant checks of a call, where it is not plain.

Two checks a call meets before it acts, each read as far as Spook can:
whether data not all known holds a key the action does not take, and
whether an entity has the features the action needs. Where that cannot
be read, the walk says so.
"""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.const import ATTR_SUPPORTED_FEATURES

from ..runs.trace_errors import safe_error_message
from .reading import NotKnown
from .walk import StepError

if TYPE_CHECKING:
    from collections.abc import Callable, Collection

    from homeassistant.core import Service, State

# Home Assistant's handlers of an entity action, which hold the features it
# needs. Matched by name: importing them would hand the dry run what acts.
_ENTITY_HANDLERS: Final = frozenset(
    {"batched_entity_service_call", "entity_service_call"}
)
_REQUIRED_FEATURES: Final = "required_features"
_SHAPE_CHANGED: Final = (
    "Home Assistant keeps the features it needs where Spook cannot read them"
)

# What stands in for a value that is not known, while the keys are checked.
PLACEHOLDER: Final = object()


def required_features(action: Service) -> tuple[int, ...] | None:
    """Return the features an entity needs for this action, None for none.

    An entity needs all features of one of them. Home Assistant keeps them
    with the handler of an entity action, as a keyword of the partial it
    registers. That is no promised interface: raises `NotKnown` when a
    handler of Home Assistant's own is not shaped the way Spook reads it.
    """
    handler = getattr(getattr(action, "job", None), "target", None)
    if handler is None:
        raise NotKnown(_SHAPE_CHANGED)
    if not isinstance(handler, partial):
        # Not one of Home Assistant's entity actions, like a notifier.
        return None
    if getattr(handler.func, "__name__", None) not in _ENTITY_HANDLERS:
        return None
    if _REQUIRED_FEATURES not in handler.keywords:
        raise NotKnown(_SHAPE_CHANGED)

    features = handler.keywords[_REQUIRED_FEATURES]
    if features is None:
        return None
    try:
        return tuple(int(feature) for feature in features)
    except TypeError, ValueError:
        raise NotKnown(_SHAPE_CHANGED) from None


def has_features(state: State, required: tuple[int, ...]) -> bool:
    """Return whether this entity has the features of one of these.

    The state holds what the entity supports, and holds nothing when the
    entity supports nothing, which Home Assistant refuses all the same.
    """
    supported = state.attributes.get(ATTR_SUPPORTED_FEATURES)
    if not isinstance(supported, int):
        return False
    return any(supported & feature == feature for feature in required)


class PartlyKnown(Exception):  # noqa: N818 - it says what happened
    """Whether the data is valid cannot be told from what is known of it."""


def check_partly_known(
    schema: Callable[[Any], Any],
    probe: dict[str, Any] | None,
    not_known: Collection[str],
) -> None:
    """Hold data not all known to the action's schema, as far as that tells.

    `probe` is the data as it renders, each value not known replaced by
    `PLACEHOLDER` where it sits, inside the mappings and lists around it.
    Its keys are known, even where their values are not: a key the action
    does not take is refused, whatever its value. Only what the schema says
    of the rest counts: a placeholder it refuses says nothing of the value
    a run would have.

    Raises `StepError` for what is refused regardless of those values, and
    `PartlyKnown` for what may come of a placeholder: a key the schema made
    itself, like the media fields media_player.play_media lifts out of
    `media`, or something about the data as a whole.
    """
    if probe is None:
        raise PartlyKnown

    errors = _errors(schema, probe)
    if not errors:
        return

    depends = False
    for error in errors:
        key = error.path[0] if error.path else None
        if key in not_known:
            # A key the schema would take with another kind of value, like
            # a mapping a preprocessor lifts the fields out of, is no error.
            if isinstance(error, probatio.ExtraKeysInvalid) and _extra_whatever(
                schema, probe, key
            ):
                raise StepError(safe_error_message(str(error)), stops_always=True)
            continue
        if key is not None and key in probe:
            raise StepError(safe_error_message(str(error)), stops_always=True)
        depends = True
    if depends:
        raise PartlyKnown


def _errors(
    schema: Callable[[Any], Any], probe: dict[str, Any]
) -> list[probatio.Invalid]:
    """Return what the schema refuses of the probe, nothing when it takes it."""
    try:
        schema(dict(probe))
    except probatio.Invalid as err:
        return list(err.errors) if isinstance(err, probatio.MultipleInvalid) else [err]
    # A placeholder can trip a validator that expects a real value in any
    # way it likes.
    except Exception:  # noqa: BLE001 # pylint: disable=broad-exception-caught
        raise PartlyKnown from None
    return []


def _extra_whatever(
    schema: Callable[[Any], Any], probe: dict[str, Any], key: str
) -> bool:
    """Return whether the schema refuses this key as extra, whatever kind its value.

    A template renders a text, a number, a list or a mapping.
    """
    for shape in (PLACEHOLDER, [], {}):
        try:
            errors = _errors(schema, {**probe, key: shape})
        except PartlyKnown:
            return False
        if not any(
            isinstance(error, probatio.ExtraKeysInvalid) and error.path == [key]
            for error in errors
        ):
            return False
    return True
