"""Spook - Your homie. An action call, rendered the way the step renders it.

With Home Assistant's own `async_prepare_call_from_config`: the action, the
target and the data. What it calls and what it aims at have to be known. Data
that is not, is left out and noted.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ACTION,
    CONF_EXCLUDE,
    CONF_SERVICE_DATA,
    CONF_SERVICE_DATA_TEMPLATE,
    CONF_SERVICE_TEMPLATE,
    CONF_TARGET,
)
from homeassistant.exceptions import HomeAssistantError, TemplateError
from homeassistant.helpers.service import async_prepare_call_from_config

from .checks import PLACEHOLDER
from .reading import NotKnown, check_reads, on_its_own, render, uses_random
from .unknown import noticing_unknown_reads
from .walk import CANNOT_TELL, Ended, StepError
from .why import of_home_assistant, why

if TYPE_CHECKING:
    from .walk import Walk
    from .why import Why

# What a call aims at.
TARGET_KEYS: Final = frozenset(
    {"area_id", "device_id", "entity_id", "floor_id", "label_id"}
)
# And what it leaves out of that, which is no data for the action either.
AIM_KEYS: Final = TARGET_KEYS | {CONF_EXCLUDE}
_ACTION_KEYS: Final = (CONF_ACTION, CONF_SERVICE_TEMPLATE)
_AIMED_KEYS: Final = (CONF_TARGET, ATTR_ENTITY_ID)
DATA_KEYS: Final = (CONF_SERVICE_DATA, CONF_SERVICE_DATA_TEMPLATE)


def action_if_known(walk: Walk, config: dict[str, Any]) -> str | None:
    """Return which action a step calls, when that is known, else None."""
    action = next((config[key] for key in _ACTION_KEYS if key in config), None)
    if isinstance(action, str):
        return action
    if uses_random(action):
        return None
    try:
        return str(render(walk.taint, action, walk.variables))
    except NotKnown, TemplateError:
        return None


def prepare(
    walk: Walk, config: dict[str, Any], path: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the call rendered, and note which action it is when it cannot be."""
    try:
        return _prepare_known(walk, config, path)
    except Ended as end:
        walk.note_beside(
            path, action=action_if_known(walk, config), because=end.details["why"]
        )
        raise


def _prepare_known(
    walk: Walk, config: dict[str, Any], path: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return the call rendered, and what of its data is not known.

    The latter as the fields of `_Call` it fills: `data_unknown`,
    `unknown_keys` and `probe`.

    What it calls and what it aims at have to be known: without them there
    is no telling what the step does at all. Data that is not known still
    leaves a call to a known action on known entities.
    """
    for keys, code in (
        (_ACTION_KEYS, "action_unknown"),
        (_AIMED_KEYS, "target_unknown"),
    ):
        try:
            check_known(walk, _part(config, keys))
        except NotKnown as err:
            raise Ended(CANNOT_TELL, at=path, why=why(code, because=err.why)) from None

    data_unknown: Why | None = None
    unknown_keys: frozenset[str] = frozenset()
    probe_config: dict[str, Any] | None = None
    try:
        check_known(walk, _part(config, DATA_KEYS))
    except NotKnown as err:
        data_unknown = err.why
        probe_config = {
            **config,
            **{
                key: _with_placeholders(walk, config[key])
                for key in DATA_KEYS
                if key in config
            },
        }
        config, unknown_keys = _only_what_data_aims_at(walk, config, path, err.why)
        if not unknown_keys:
            # What was not known, a later mapping of the data replaces.
            data_unknown = None

    params = render_call(walk, config, path)

    probe = None
    if unknown_keys and probe_config is not None:
        probe = _render_probe(walk, probe_config)
    return params, {
        "data_unknown": data_unknown,
        "unknown_keys": unknown_keys,
        "probe": probe,
    }


def render_call(walk: Walk, config: dict[str, Any], path: str) -> dict[str, Any]:
    """Return a call whose parts are all known, the way the step renders it."""
    with noticing_unknown_reads() as touched:
        try:
            params = on_its_own(
                async_prepare_call_from_config,
                walk.hass,
                config,
                walk.variables,
                for_real=True,
            )
        except HomeAssistantError as err:
            if not touched:
                raise StepError(of_home_assistant(err), stops_always=False) from None
    if touched:
        raise Ended(CANNOT_TELL, at=path, why=touched[0].reason)
    return params


def _with_placeholders(walk: Walk, value: Any) -> Any:
    """Return the value with what is not known in it as `PLACEHOLDER`.

    The mappings and lists around it stay: a schema can tell a mapping
    from a text, like media_player.play_media does with `media`.
    """
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return {key: _with_placeholders(walk, inner) for key, inner in value.items()}
    if isinstance(value, list):
        return [_with_placeholders(walk, inner) for inner in value]
    try:
        check_known(walk, value)
    except NotKnown:
        return PLACEHOLDER
    return value


def _render_probe(walk: Walk, config: dict[str, Any]) -> dict[str, Any] | None:
    """Return the data and targets of the probe rendered, None if that fails."""
    with noticing_unknown_reads() as touched:
        try:
            params = on_its_own(
                async_prepare_call_from_config, walk.hass, config, walk.variables
            )
        except HomeAssistantError:
            return None
    if touched:
        return None
    return {**params["service_data"], **params["target"]}


def check_known(walk: Walk, value: Any) -> None:
    """Raise `NotKnown` when this reads what is not known, or draws at random.

    One draw is no prediction of the next: a brightness or an entity drawn
    at random is as good as not known.
    """
    check_reads(walk.taint, value, walk.variables)
    if uses_random(value):
        raise NotKnown(why("drawn"))


def _part(config: dict[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    """Return the part of a step under these keys."""
    return {key: config[key] for key in keys if key in config}


def _only_what_data_aims_at(
    walk: Walk, config: dict[str, Any], path: str, because: Why
) -> tuple[dict[str, Any], frozenset[str]]:
    """Return the step with only what of its data is known, and the keys not known.

    Data can aim too, like `data: {entity_id: light.hall}`, and that has to
    be known like a target: the brightness next to it not being known leaves
    a call to the hall light all the same. The rest that is known stays for
    the entities it hands the action, like the media player of tts.speak:
    those change all the same. Nothing judges it, the data is not known.
    """
    kept = {key: value for key, value in config.items() if key not in DATA_KEYS}
    known_by_key: dict[str, dict[str, Any]] = {}
    unknown_keys: set[str] = set()
    # In Home Assistant's order: data_template is merged over data, and what
    # it says of a key wins, known or not.
    for key in DATA_KEYS:
        if key not in config:
            continue

        data = config[key]
        # A template for all of the data, or for one of its keys, can aim
        # at anything.
        if not isinstance(data, dict) or not all(
            isinstance(inner, str) for inner in data
        ):
            raise Ended(
                CANNOT_TELL, at=path, why=why("target_unknown", because=because)
            )

        aims = {inner: value for inner, value in data.items() if inner in AIM_KEYS}
        try:
            check_known(walk, aims)
        except NotKnown as err:
            raise Ended(
                CANNOT_TELL, at=path, why=why("target_unknown", because=err.why)
            ) from None

        known = known_by_key[key] = dict(aims)
        for inner, value in data.items():
            if inner in AIM_KEYS:
                continue
            try:
                check_known(walk, value)
            except NotKnown:
                unknown_keys.add(inner)
                for earlier in known_by_key.values():
                    earlier.pop(inner, None)
                continue
            known[inner] = value
            unknown_keys.discard(inner)

    kept.update({key: known for key, known in known_by_key.items() if known})
    return kept, frozenset(unknown_keys)
