"""Spook - Your homie. Action configuration entity reference extraction helpers."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    CONF_ENABLED,
    CONF_SERVICE_TEMPLATE,
    EVENT_SERVICE_REGISTERED,
    EVENT_SERVICE_REMOVED,
)
from homeassistant.core import callback, valid_entity_id
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.service import async_get_all_descriptions
from homeassistant.helpers.template import Template

from ..base.configuration_cache import forget_reader, owned_readings, read_once
from ..templates.reading import (
    TEMPLATE_ENTITY_DATA_KEYS,
    async_entity_ids_in_configuration,
    is_template_string,
    not_entity_ids_in_configuration,
    without_values_compared_as_text,
)
from .entity_filtering import (
    ENTITY_ID_PATTERN,
    KEYS_NAMING_A_FILE,
    KNOWN_DOMAINS,
    NEVER_AN_ENTITY_PREFIXES,
    async_drop_existing_action_names,
    async_get_all_services,
    async_is_ignored_entity_id,
    is_not_an_entity_id,
    split_comma_separated_entity_ids,
)
from .entity_renames import async_get_entity_renames
from .extraction import (
    VALUE_KEYS,
    collect_mentioned_strings,
    event_payload_keys_to_leave_alone,
    harmless_entity_mentions,
    mentioned_only_in_disabled_steps,
    names_given_to_templates,
    threshold_entities,
    without_disabled_steps,
    without_never_rendered,
)
from .removal_evidence import is_registry_id_shaped

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable, Iterable, Mapping

    from homeassistant.core import Event, HomeAssistant

# The pattern enumerates every known domain, so it is long. This walker
# visits every value in a configuration, so compile it once.
_ENTITY_ID_RE = re.compile(rf"^{ENTITY_ID_PATTERN}$")


async def async_extract_entities_from_action_config(
    hass: HomeAssistant,
    config: dict[str, Any] | list,
    *,
    include_disabled: bool = True,
    known_services: set[str] | None = None,
    _in_sequence: bool = False,
    _in_payload: bool = False,
    _is_payload: bool = False,
    _in_values: bool = False,
    _service: str | None = None,
    shadowed: frozenset[str] = frozenset(),
) -> set[str]:
    """Extract entity IDs from action configuration.

    Steps carrying ``enabled: false`` are skipped when ``include_disabled`` is
    False. Extracting twice and taking the difference tells which entities a
    configuration only references from steps that do not run.

    ``enabled`` only counts on list members, which is where steps, triggers and
    conditions live, and never below a ``data`` key. Service data is arbitrary
    payload: a dict or a list in there that happens to carry an ``enabled`` key
    of its own must not hide the entities around it.

    ``known_services`` is what tells an action name apart from an entity id,
    and building it flattens every service Home Assistant has. So it is built
    once here and handed down, rather than rebuilt for every template string
    this walks past. A caller that inspects one configuration after another
    should build it once and pass it in, or it pays for a rebuild per
    configuration.

    A service named on the action decides which of its data fields are plain
    text, and whether a ``target`` in there belongs to notify. The value of
    ``data`` is payload, not an action: a ``service`` key there is a field,
    so the service resolved further out still judges the fields beside it.

    ``shadowed`` holds the names the whole configuration gives its
    templates, as `reference_extraction.names_given_to_templates` finds
    them. This walks a part of it, so it cannot find them itself.
    """
    entities = set()

    if not config:
        return entities

    if known_services is None:
        known_services = async_get_all_services(hass)

    if isinstance(config, list):
        for item in config:
            entities.update(
                await async_extract_entities_from_action_config(
                    hass,
                    item,
                    include_disabled=include_disabled,
                    known_services=known_services,
                    _in_sequence=True,
                    _in_payload=_in_payload,
                    _is_payload=_is_payload,
                    _in_values=_in_values,
                    _service=_service,
                    shadowed=shadowed,
                )
            )
        return entities

    if not isinstance(config, dict):
        return entities

    if (
        not include_disabled
        and _in_sequence
        and not _in_payload
        and config.get(CONF_ENABLED) is False
    ):
        return entities

    # The action's own name wins. A `service` key on the `data` payload is a
    # field, not a new action, so the name from further out still applies.
    service = _get_action_service(config, is_payload=_is_payload) or _service

    # Extract entity IDs from direct fields
    entities.update(
        await _extract_entities_from_action_fields(
            hass, config, known_services, shadowed
        )
    )

    # A condition or a trigger waited for in a step can compare against an
    # entity. Below a key that holds values, like action data, event data or
    # variables, nothing is either, whatever its shape.
    if not _in_values:
        entities.update(threshold_entities(config))

    # Extract entities from target configuration
    entities.update(
        await _extract_entities_from_target(hass, config, known_services, shadowed)
    )

    # `scene.apply` and `scene.create` name the entities they set by the keys
    # of `entities`.
    # Below a key that holds values, an action is only data, whatever its
    # shape.
    if not _in_values:
        entities.update(_scene_state_entities(service, config))

    # Extract entities from service data
    entities.update(
        await _extract_entities_from_service_data(
            hass, config, known_services, service, shadowed
        )
    )

    # Extract from nested configs (like if/then/else, repeat, etc.)
    entities.update(
        await _extract_entities_from_nested_configs(
            hass,
            config,
            known_services,
            include_disabled=include_disabled,
            in_payload=_in_payload,
            _in_values=_in_values,
            _service=service,
            shadowed=shadowed,
        )
    )

    return entities


async def async_extract_entities_from_helper_actions(
    hass: HomeAssistant,
    options: Mapping[str, Any],
    *,
    include_disabled: bool = True,
    known_services: set[str],
    shadowed: frozenset[str] = frozenset(),
) -> set[str]:
    """Extract entity IDs from the actions in a helper's options.

    Template helpers can run action sequences: a button's press, a switch's
    turn_on/turn_off, a cover's open/close, an alarm's arm/disarm and so on.
    Those reference entities through structured config (target, entity_id,
    service data) rather than through Jinja, so reading the templates alone
    does not see them.
    """
    entities: set[str] = set()
    for option in options.values():
        # Only structured options can hold an action; a plain string option
        # walks straight back out of the extractor.
        if not isinstance(option, (dict, list)):
            continue

        entities |= await async_extract_entities_from_action_config(
            hass,
            option,
            include_disabled=include_disabled,
            known_services=known_services,
            shadowed=shadowed,
        )

    return entities


async def _extract_entities_from_action_fields(
    hass: HomeAssistant,
    config: dict[str, Any],
    known_services: set[str],
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from direct action fields."""
    entities = set()
    for key in ("entity_id", "device_id"):
        if key in config:
            entities.update(
                await async_extract_entities_from_value(
                    hass, config[key], known_services=known_services, shadowed=shadowed
                )
            )
    return entities


async def _extract_entities_from_target(
    hass: HomeAssistant,
    config: dict[str, Any],
    known_services: set[str],
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from target configuration."""
    entities = set()
    if "target" in config and isinstance(config["target"], dict):
        target = config["target"]
        for key in ("entity_id", "device_id", "area_id", "label_id"):
            if key in target:
                entities.update(
                    await async_extract_entities_from_value(
                        hass,
                        target[key],
                        known_services=known_services,
                        shadowed=shadowed,
                    )
                )
    return entities


def _get_action_service(
    config: dict[str, Any], *, is_payload: bool = False
) -> str | None:
    """Return the action's service name, ignoring a payload ``service`` field.

    The old `service_template` names an action too. Home Assistant takes a
    plain action name in it, and calls it exactly like `action`. A real
    template there is whatever it renders to, so that one names nothing.
    """
    if is_payload:
        return None

    service = config.get("service", config.get("action"))
    if isinstance(service, str):
        return service

    service_template = config.get(CONF_SERVICE_TEMPLATE)
    if isinstance(service_template, str) and not is_template_string(service_template):
        return service_template

    return None


def _should_skip_service_data_value(
    service: str | None,
    key: str,
) -> bool:
    """Return if a service data value should not be scanned for entity IDs."""
    return service is not None and service.startswith("notify.") and key == "target"


# Action data fields that are words for a person to read, or an identifier
# the service keeps as text: a notification, a spoken announcement, the title
# above either, the tag a phone uses to replace an earlier notification, the
# logger name a log line is filed under. A template in one can name an
# entity, and that is a reference like any other. Plain text that happens to
# look like an entity ID is still just text, and it goes out saying exactly
# that.
#
# Which fields those are depends on the integration. Notify treats
# `message`, `title` and `tag` as text; assist_satellite,
# persistent_notification and tts treat `message` and `title` that way;
# system_log treats `logger` and `message` that way. Anything else, a script
# field or a custom action without a schema, is free to call one of its
# fields `message` or `tag` and put an entity ID in it.
_FREE_TEXT_FIELDS: dict[str, frozenset[str]] = {
    "assist_satellite": frozenset({"message", "title"}),
    "notify": frozenset({"message", "tag", "title"}),
    "persistent_notification": frozenset({"message", "title"}),
    "system_log": frozenset({"logger", "message"}),
    "tts": frozenset({"message", "title"}),
}


def _is_text_field(service: str | None, key: str) -> bool:
    """Return whether this data field holds words, whatever is written in it.

    Or the name of a file, whichever action it is for.
    """
    if key in KEYS_NAMING_A_FILE:
        return True
    return service is not None and key in _FREE_TEXT_FIELDS.get(
        service.split(".", 1)[0], ()
    )


def _is_plain_text(service: str | None, key: str, value: Any) -> bool:
    """Return whether this data value is plain text, not something to resolve."""
    return (
        _is_text_field(service, key)
        and isinstance(value, str)
        and not is_template_string(value)
    )


async def _extract_entities_from_field(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    service: str | None,
    key: str,
    value: Any,
    *,
    known_services: set[str],
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from what one field of the data of an action holds."""
    if _is_plain_text(service, key, value):
        return set()

    # Some actions take several files by `filename`, and each is a template
    # or plain text of its own.
    if isinstance(value, list):
        value = [item for item in value if not _is_plain_text(service, key, item)]

    return await async_extract_entities_from_value(
        hass,
        value,
        known_services=known_services,
        shadowed=shadowed,
        written_is_reference=not _is_text_field(service, key),
    )


async def _extract_entities_from_service_data(
    hass: HomeAssistant,
    config: dict[str, Any],
    known_services: set[str],
    service: str | None,
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from service data.

    Under `data`, and under `data_template`, the old name Home Assistant
    still takes and merges into the data.
    """
    entities = set()
    for data_key in sorted(_ACTION_DATA_KEYS & config.keys()):
        data_value = config[data_key]
        if isinstance(data_value, str):
            # data field is a template string itself
            entities.update(
                await async_extract_entities_from_value(
                    hass, data_value, known_services=known_services, shadowed=shadowed
                )
            )
        elif isinstance(data_value, dict):
            # data field is a dictionary, process all its values
            for key, value in data_value.items():
                if _should_skip_service_data_value(service, key):
                    continue
                entities.update(
                    await _extract_entities_from_field(
                        hass,
                        service,
                        key,
                        value,
                        known_services=known_services,
                        shadowed=shadowed,
                    )
                )

    if service == "script.turn_on":
        entities.update(
            await _extract_entities_from_script_variables(
                hass, config, known_services, shadowed
            )
        )

    return entities


# The actions that take the states to set as `entities`, keyed by entity ID:
# `scene.apply` sets them right away, `scene.create` keeps them in a scene
# made on the fly. Home Assistant takes each key as an entity ID, and skips
# one that does not exist with only a warning in the log.
_SCENE_STATE_ACTIONS = frozenset({"scene.apply", "scene.create"})


def _scene_state_entities(service: str | None, config: dict[str, Any]) -> set[str]:
    """Return the entities a scene action sets a state for.

    Only the keys written out. A key that is a template is not rendered,
    and another action is free to key an `entities` of its own by anything.
    Home Assistant merges `data_template` over `data`, so only the
    `entities` it ends up with counts.
    """
    if service is None or service.lower() not in _SCENE_STATE_ACTIONS:
        return set()

    states = _config_entry_data(config, "entities")
    if not isinstance(states, dict):
        return set()

    # Home Assistant lower cases each key before it checks it.
    return {
        entity_id
        for key in states
        if isinstance(key, str) and valid_entity_id(entity_id := key.lower())
    }


async def _extract_entities_from_script_variables(
    hass: HomeAssistant,
    config: dict[str, Any],
    known_services: set[str],
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from the variables script.turn_on hands a script.

    script.turn_on hands the script its fields under `variables`, where
    calling the script by name takes them as the data itself. Either way
    they become the same script variables, so they are read the same way.
    Home Assistant merges the old `data_template` into the data, so the
    variables can sit in either.
    """
    entities = set()
    for data_key in _ACTION_DATA_KEYS:
        data_value = config.get(data_key)
        if not isinstance(data_value, dict):
            continue

        variables = data_value.get("variables")
        if not isinstance(variables, dict):
            continue

        for key, value in variables.items():
            entities.update(
                await _extract_entities_from_field(
                    hass,
                    "script.turn_on",
                    key,
                    value,
                    known_services=known_services,
                    shadowed=shadowed,
                )
            )

    return entities


# Where an action keeps the data it hands over. `data_template` is the old
# name, which Home Assistant still takes and merges into the data.
_ACTION_DATA_KEYS = frozenset({"data", "data_template"})


async def _extract_entities_from_nested_configs(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    config: dict[str, Any],
    known_services: set[str],
    *,
    include_disabled: bool = True,
    in_payload: bool = False,
    _in_values: bool = False,
    _service: str | None = None,
    shadowed: frozenset[str],
) -> set[str]:
    """Extract entities from nested configurations.

    The payload of somebody's own event waited for in a step is left alone:
    it is whatever the sender puts there, not something this one needs.
    Inside action data nothing is a trigger, whatever its shape.
    """
    entities = set()
    payload_keys = (
        frozenset() if in_payload else event_payload_keys_to_leave_alone(config)
    )
    for key, value in config.items():
        if key in payload_keys:
            continue
        if isinstance(value, (dict, list)):
            entities.update(
                await async_extract_entities_from_action_config(
                    hass,
                    value,
                    include_disabled=include_disabled,
                    known_services=known_services,
                    _in_payload=in_payload or key in _ACTION_DATA_KEYS,
                    _is_payload=key in _ACTION_DATA_KEYS,
                    _in_values=_in_values or key in VALUE_KEYS,
                    _service=_service,
                    shadowed=shadowed,
                )
            )
    return entities


async def async_extract_entities_from_value(
    hass: HomeAssistant,
    value: Any,
    *,
    known_services: set[str] | None = None,
    shadowed: frozenset[str] = frozenset(),
    written_is_reference: bool = True,
) -> set[str]:
    """Extract entity IDs from a configuration value.

    See `async_extract_entities_from_action_config` for what
    ``known_services`` and ``shadowed`` are and why passing them in matters.

    A template that is the whole value writes out the value itself, so its
    output names an entity the same way the value written out plainly
    would: `sensor: "{{ 'sensor.x' }}"` is `sensor: sensor.x`. Not in a
    field that holds words for people (``written_is_reference`` false):
    there what it writes is text, and only what it looks up counts.
    """
    entities = set()

    if isinstance(value, str):
        if is_template_string(value):
            if known_services is None:
                known_services = async_get_all_services(hass)

            # Put together for this one reading, so it is not remembered:
            # a new one every round would pile up with the automation.
            with read_once():
                looked_up = await async_entity_ids_in_configuration(
                    value, shadowed, known_services=known_services
                )
                entities.update(looked_up)

                if written_is_reference:
                    written = await async_entity_ids_in_configuration(
                        {ATTR_ENTITY_ID: value},
                        shadowed,
                        known_services=known_services,
                    )
                    # What it only writes out is held to the rule of a value
                    # written out plainly, below: under a domain of entities.
                    # `image_1.png` is no entity, picked by a template or not.
                    entities.update(
                        entity_id
                        for entity_id in written - looked_up
                        if entity_id.partition(".")[0] in KNOWN_DOMAINS
                    )
        elif not value.startswith(NEVER_AN_ENTITY_PREFIXES) and _ENTITY_ID_RE.match(
            value
        ):
            # Check if it matches the entity ID pattern with known domains
            entities.add(value)
    elif isinstance(value, list):
        if known_services is None:
            known_services = async_get_all_services(hass)
        for item in value:
            entities.update(
                await async_extract_entities_from_value(
                    hass,
                    item,
                    known_services=known_services,
                    shadowed=shadowed,
                    written_is_reference=written_is_reference,
                )
            )
    elif (
        isinstance(value, dict)
        and isinstance(value.get("entity"), str)
        and not value["entity"].startswith(NEVER_AN_ENTITY_PREFIXES)
    ):
        # Handle entity dict format like {"entity": "light.living_room"}
        entities.add(value["entity"])

    return entities


# How Home Assistant's own actions check an `entity_id` handed to them. An
# entity action, made with `make_entity_service_schema`, checks it with
# `comp_entity_ids`. A few others, like `homeassistant.turn_on`, ask for one
# of these in a schema of their own.
_ENTITY_ID_VALIDATORS = (cv.entity_id, cv.entity_ids, cv.comp_entity_ids)

# The order Home Assistant merges the data in: `data_template` goes last, so
# an `entity_id` in there is the one the action gets.
_DATA_KEYS_LAST_FIRST = ("data_template", "data")


def _action_checks_entity_id(hass: HomeAssistant, action: str) -> bool:
    """Return whether this action refuses an `entity_id` that is no entity ID.

    Home Assistant only checks action data when the action runs, against
    the action's own schema. One that has no schema, or keeps `entity_id`
    for something of its own, like a script handed it as a field, takes
    anything. So only an action that exists right now, and checks it.
    """
    domain, _, service = action.lower().partition(".")
    registered = hass.services.async_services_for_domain(domain).get(service)
    if registered is None or (schema := registered.schema) is None:
        return False

    if cv.is_entity_service_schema(schema):
        return True

    fields = getattr(schema, "schema", None)
    return isinstance(fields, dict) and any(
        fields.get(ATTR_ENTITY_ID) is validator for validator in _ENTITY_ID_VALIDATORS
    )


def _data_entity_id(config: dict[str, Any]) -> Any:
    """Return the `entity_id` an action takes from its data, if it gets that one.

    A target and an `entity_id` on the step go over the data, as does data
    rendered from a template: what that holds is only known when it runs.
    """
    target = config.get("target")
    if ATTR_ENTITY_ID in config or (
        target is not None
        and (not isinstance(target, dict) or ATTR_ENTITY_ID in target)
    ):
        return None

    for key in _DATA_KEYS_LAST_FIRST:
        data = config.get(key)
        if isinstance(data, str):
            return None
        if isinstance(data, dict) and ATTR_ENTITY_ID in data:
            return data[ATTR_ENTITY_ID]
    return None


def _not_entity_ids_in_data(hass: HomeAssistant, config: dict[str, Any]) -> set[str]:
    """Return what an action hands over as `entity_id` data that is no entity ID.

    The old way of writing a target. Home Assistant takes text with commas
    as a list, and a template in there is whatever it renders to.
    """
    action = _get_action_service(config)
    if action is None or not _action_checks_entity_id(hass, action):
        return set()

    value = _data_entity_id(config)
    values = value if isinstance(value, list) else [value]
    return {
        entity_id
        for item in values
        if not is_template_string(item)
        # Anything but text, like a number, splits into nothing.
        for entity_id in split_comma_separated_entity_ids(item)
        if is_not_an_entity_id(entity_id)
    }


def _collect_not_entity_ids(
    hass: HomeAssistant,
    config: Any,
    shadowed: frozenset[str],
    found: set[str],
    *,
    in_values: bool = False,
) -> None:
    """Collect what a part of a configuration names that is no entity ID."""
    if isinstance(config, str):
        # Asked first, so plain text does not push templates out of the cache.
        if is_template_string(config):
            found.update(not_entity_ids_in_configuration(config, shadowed))
        return

    if isinstance(config, list):
        for item in config:
            _collect_not_entity_ids(hass, item, shadowed, found, in_values=in_values)
        return

    if not isinstance(config, dict):
        return

    # Below a key that holds values, nothing is an action, whatever its shape.
    if not in_values:
        found.update(_not_entity_ids_in_data(hass, config))
        # Never rendered, so no template, whatever it looks like.
        config = without_values_compared_as_text(config)

    # Somebody's own event is whatever the sender puts there.
    payload_keys = event_payload_keys_to_leave_alone(config)
    for key, value in config.items():
        if key in payload_keys:
            continue
        # A template entity's attributes are values too, whatever they are
        # called, also all the way down.
        _collect_not_entity_ids(
            hass,
            value,
            shadowed,
            found,
            in_values=in_values
            or key in VALUE_KEYS
            or key in TEMPLATE_ENTITY_DATA_KEYS,
        )


def extract_not_entity_ids_from_config(hass: HomeAssistant, config: Any) -> set[str]:
    """Return what an automation or script names as an entity that is no entity ID.

    Two places only, both of which Home Assistant first looks at while
    running. The `entity_id` an action takes as data, which the action
    refuses then. And the literal handed to a template lookup like
    `states()`, which finds nothing. A trigger, a condition and a target
    are checked by Home Assistant when it loads them, and it says so itself.

    Disabled steps do nothing, and text that is only shown is never
    rendered, so neither is read. A name the configuration gives its
    templates hides a lookup called by that name.
    """
    found: set[str] = set()
    _collect_not_entity_ids(
        hass,
        without_never_rendered(without_disabled_steps(config)),
        names_given_to_templates(config),
        found,
    )
    return found


def _collect_target_registry_ids(
    config: Any, found: set[str], *, in_values: bool = False
) -> None:
    """Collect the entity registry IDs the targets of actions name."""
    if isinstance(config, list):
        for item in config:
            _collect_target_registry_ids(item, found, in_values=in_values)
        return

    if not isinstance(config, dict):
        return

    # Below a key that holds values, nothing is an action, whatever its shape.
    target = config.get("target")
    # A templated `service_template` counts too: whichever action it renders
    # to, the target is handed over the same.
    is_action = _get_action_service(config) is not None or isinstance(
        config.get(CONF_SERVICE_TEMPLATE), str
    )
    if not in_values and is_action and isinstance(target, dict):
        value = target.get(ATTR_ENTITY_ID)
        for item in value if isinstance(value, list) else [value]:
            # A template is the template reader's to read: its commas, and
            # its comments, are no list of IDs.
            if not isinstance(item, str) or is_template_string(item):
                continue
            found.update(
                entity_id
                for entity_id in split_comma_separated_entity_ids(item)
                if is_registry_id_shaped(entity_id)
            )

    payload_keys = event_payload_keys_to_leave_alone(config)
    for key, value in config.items():
        if key in payload_keys:
            continue
        _collect_target_registry_ids(
            value, found, in_values=in_values or key in VALUE_KEYS
        )


def unknown_registry_ids_in_targets(hass: HomeAssistant, config: Any) -> set[str]:
    """Return the entity registry IDs in the targets of actions that lead nowhere.

    Home Assistant takes one in place of an entity ID in a target, and only
    looks it up when the step runs: the automation loads, and the step fails
    every time. Only there. A trigger and a condition look it up when they
    load and say so themselves, the `entity_id` on the step or in the data
    takes no registry ID at all, and the one of a device action belongs to
    the device it names.
    """
    found: set[str] = set()
    _collect_target_registry_ids(
        without_never_rendered(without_disabled_steps(config)), found
    )

    registry = er.async_get(hass)
    return {
        registry_id
        for registry_id in found
        if registry.entities.get_entry(registry_id) is None
    }


async def async_unknown_entity_ids(
    hass: HomeAssistant,
    entity_ids: Iterable[Any],
    *,
    known_entity_ids: set[str],
    known_services: set[str],
    shadowed: frozenset[str] = frozenset(),
) -> set[str]:
    """Return which of what an automation or script names as an entity does not exist.

    Home Assistant's own list can hold a template where an entity ID goes.
    What it names is read like any template there, its output an entity ID
    too. Text with commas is a list, like Home Assistant takes it. Never
    reported: an existing action, the domains Spook leaves alone (unless the
    entity is gone on record), and what is no entity ID at all, which
    `extract_not_entity_ids_from_config` says apart.

    ``shadowed`` holds the names the configuration gives its templates, as
    `reference_extraction.names_given_to_templates` finds them.
    """
    candidates: set[str] = set()
    for value in entity_ids:
        text = value.template if isinstance(value, Template) else value
        if not isinstance(text, str):
            continue

        if is_template_string(text):
            # Read as the `entity_id` it was found under. Put together for
            # this one reading, so it is not remembered with the automation.
            with read_once():
                candidates |= await async_entity_ids_in_configuration(
                    {ATTR_ENTITY_ID: text}, shadowed, known_services=known_services
                )
            continue

        candidates.update(
            entity_id
            for entity_id in split_comma_separated_entity_ids(text)
            if not entity_id.startswith(NEVER_AN_ENTITY_PREFIXES)
        )

    unknown = {
        entity_id
        for entity_id in candidates
        if entity_id not in known_entity_ids
        and valid_entity_id(entity_id)
        and not async_is_ignored_entity_id(hass, entity_id)
    }
    return async_drop_existing_action_names(hass, unknown)


async def async_unknown_entities_named(  # noqa: PLR0913 # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    entity_ids: set[str],
    raw_config: Any,
    *,
    named_in: Callable[[dict[str, Any], frozenset[str]], Awaitable[set[str]]],
    known_entity_ids: set[str],
    known_services: set[str],
) -> set[str]:
    """Return which of what an automation or script names does not exist.

    `entity_ids` is everything gathered for it, Home Assistant's own list
    included, and `named_in` reads a configuration the way the repair does,
    with the names the whole configuration gives its templates. Shared by the
    automation and script repairs, which settle it the same way.
    """
    entity_ids = set(entity_ids)
    shadowed = names_given_to_templates(raw_config)
    if isinstance(raw_config, dict):
        named = await named_in(raw_config, shadowed)

        # Home Assistant's own list takes the `entity_id` of somebody's own
        # event too, which is data from the sender, and the made-up entity
        # `logbook.log` files an entry under. Neither has to exist. Left out,
        # unless the repair finds it named somewhere else too.
        entity_ids -= harmless_entity_mentions(raw_config) - named

        # It includes disabled steps, triggers and conditions too. Something
        # parked that way does nothing, so what only it names is left out:
        # whatever the repair finds in the configuration, and no longer finds
        # once those are pruned. Home Assistant's own list also reads keys
        # the repair does not, like the `at` of a time trigger. Whatever only
        # a disabled part holds goes as well, whichever key it sits under.
        # The names stay those of all of it: a variable set in a disabled
        # step still hides the lookup in a template that runs.
        still_named = await named_in(without_disabled_steps(raw_config), shadowed)
        entity_ids -= (
            named | mentioned_only_in_disabled_steps(raw_config)
        ) - still_named

    unknown = await async_unknown_entity_ids(
        hass,
        entity_ids,
        known_entity_ids=known_entity_ids,
        known_services=known_services,
        shadowed=shadowed,
    )

    # Where an entity ID goes, something that is no entity ID at all finds
    # nothing, whatever exists. Listed with the rest, said apart.
    if isinstance(raw_config, dict):
        unknown |= extract_not_entity_ids_from_config(hass, raw_config)
        unknown |= unknown_registry_ids_in_targets(hass, raw_config)

    return unknown


def async_renamed_since_load(
    hass: HomeAssistant, entity_ids: Iterable[str], raw_config: Any, named: set[str]
) -> set[str]:
    """Return which entity IDs only stand for a registry ID in a device step.

    A device trigger, condition or action names its entity by registry ID, and
    Home Assistant looks up the entity ID once, when it loads the automation or
    script. Renamed since, the step is written correctly, but uses the old ID
    until it is loaded again. An old ID that is also written out somewhere is
    left out: loading it again does not fix that one. `named` is what the repair
    reads in the configuration, for an ID a template puts together.
    """
    written: set[str] = set()
    collect_mentioned_strings(raw_config, written)
    # Anywhere in a string counts, for templates and comma separated lists.
    text = "\n".join(written).lower()
    renames = async_get_entity_renames(hass)
    return {
        entity_id
        for entity_id in entity_ids
        if entity_id not in named
        and (rename := renames.async_renamed_to(entity_id)) is not None
        and rename.registry_id in written
        and not re.search(rf"(?<!\w){re.escape(entity_id)}(?!\w)", text)
    }


# The selector an action describes a config entry field with. Home Assistant
# offers nothing but config entries in it, of the one integration it names.
_CONFIG_ENTRY_SELECTOR = "config_entry"

# What each action takes a config entry in: the field, and the integration the
# entry must be of, when its selector names one.
type ConfigEntryFields = dict[str, dict[str, str | None]]


class ActionDescriptionsUnavailableError(HomeAssistantError):
    """What the actions take could not be read, so nothing can be judged.

    A Home Assistant error, as it is Home Assistant that could not read them,
    most likely over what one integration says about its actions. A repair
    that gives up its round on this logs it as that, not as Spook failing.
    """


async def _async_get_all_descriptions(
    hass: HomeAssistant,
) -> dict[str, dict[str, Any]]:
    """Return what every action says about itself.

    Home Assistant reads every services.yaml for this, and checks what each
    one filters on by importing that integration. Whatever goes wrong in
    there is raised as one error the callers can tell apart. Never an empty
    answer: that reads as "no action takes anything", and a repair would
    clean up every issue it raised before.
    """
    try:
        return await async_get_all_descriptions(hass)
    except Exception as exc:
        message = f"Failed to read what the actions take: {exc!r}"
        raise ActionDescriptionsUnavailableError(message) from exc


def _collect_config_entry_fields(fields: Any, found: dict[str, str | None]) -> None:
    """Collect the fields of an action description that take a config entry."""
    if not isinstance(fields, dict):
        return

    for name, field in fields.items():
        if not isinstance(field, dict):
            continue

        # A section only groups fields in the editor. Its fields still go
        # into the data like any other.
        if "fields" in field and "selector" not in field:
            _collect_config_entry_fields(field["fields"], found)
            continue

        selector = field.get("selector")
        if not isinstance(selector, dict) or _CONFIG_ENTRY_SELECTOR not in selector:
            continue

        config = selector[_CONFIG_ENTRY_SELECTOR]
        integration = config.get("integration") if isinstance(config, dict) else None
        found[name] = integration if isinstance(integration, str) else None


async def async_get_config_entry_fields(hass: HomeAssistant) -> ConfigEntryFields:
    """Return the actions that take a config entry, and in which fields.

    Read from what each action says about itself, never guessed from the
    name of a field: an integration is free to call a field `entry_id` and
    mean something else by it. Only actions that exist right now describe
    themselves, so an action of an integration that is not loaded is not
    judged here. The unknown action repair is about that one.

    A script's fields are left out. The selector there only tells the editor
    what to offer, and the script takes whatever it is handed.
    """
    descriptions = await _async_get_all_descriptions(hass)

    fields: ConfigEntryFields = {}
    for domain, services in descriptions.items():
        if domain == SCRIPT_DOMAIN:
            continue

        for service, description in services.items():
            found: dict[str, str | None] = {}
            _collect_config_entry_fields(description.get("fields"), found)
            if found:
                fields[f"{domain}.{service}"] = found

    return fields


def _config_entry_data(config: dict[str, Any], field: str) -> Any:
    """Return what an action hands over in this field, if it is known now.

    Home Assistant merges `data_template` over `data`, so that one wins. Data
    that is a template as a whole is only known when it runs.
    """
    for key in _DATA_KEYS_LAST_FIRST:
        data = config.get(key)
        if isinstance(data, str):
            return None
        if isinstance(data, dict) and field in data:
            return data[field]
    return None


def _collect_config_entry_references(
    config: Any,
    fields: ConfigEntryFields,
    found: set[tuple[str, str | None]],
    *,
    in_values: bool = False,
) -> None:
    """Collect the config entries the actions in a configuration name."""
    if isinstance(config, list):
        for item in config:
            _collect_config_entry_references(item, fields, found, in_values=in_values)
        return

    if not isinstance(config, dict):
        return

    # Below a key that holds values, nothing is an action, whatever its shape.
    if not in_values and (action := _get_action_service(config)) is not None:
        for field, integration in fields.get(action.lower(), {}).items():
            value = _config_entry_data(config, field)
            # Only a literal is judged. A template is whatever it renders to,
            # and an empty value lets some integrations pick their only entry.
            if isinstance(value, str) and value and not is_template_string(value):
                found.add((value, integration))

    for key, value in config.items():
        _collect_config_entry_references(
            value, fields, found, in_values=in_values or key in VALUE_KEYS
        )


def extract_config_entry_references_from_config(
    config: Any, fields: ConfigEntryFields
) -> set[tuple[str, str | None]]:
    """Return the config entries an automation or script hands its actions.

    Each with the integration the action wants it to be of, when it says.
    Disabled steps do nothing, and text that is only shown is never run, so
    neither is read.
    """
    found: set[tuple[str, str | None]] = set()
    _collect_config_entry_references(
        without_never_rendered(without_disabled_steps(config)), fields, found
    )
    return found


def unknown_config_entries(
    hass: HomeAssistant, config: Any, fields: ConfigEntryFields
) -> set[str]:
    """Return the config entries an automation or script names that go nowhere.

    That is one that does not exist, and one of another integration than the
    action asks for. Home Assistant refuses both, but only when the step runs.
    An entry that exists but is not loaded right now is runtime state, not a
    mistake in the configuration, so that one is left alone.
    """
    unknown: set[str] = set()
    for entry_id, integration in extract_config_entry_references_from_config(
        config, fields
    ):
        entry = hass.config_entries.async_get_entry(entry_id)
        if entry is None or (integration is not None and entry.domain != integration):
            unknown.add(entry_id)
    return unknown


# What each entity action acts on: the domains of the entities it takes.
type EntityActionDomains = dict[str, frozenset[str]]

# An old-style group hands an action its members, so `light.turn_on` on
# `group.kitchen` turns on the lights in it.
_GROUP_DOMAIN = "group"

# A target can leave entities out again, in a block of its own.
_EXCLUDE = "exclude"

# Stands in for an exclude block that is only known when the step runs.
_UNKNOWN = object()


def _target_entity_domains(description: Mapping[str, Any]) -> frozenset[str]:
    """Return the domains an action's description holds its target entities to.

    Nothing, unless every entity filter it has names a domain. One without
    a domain takes an entity of any kind.
    """
    target = description.get("target")
    if not isinstance(target, dict) or not (entity := target.get("entity")):
        return frozenset()

    domains: set[str] = set()
    for entity_filter in entity if isinstance(entity, list) else [entity]:
        if not isinstance(entity_filter, dict) or "domain" not in entity_filter:
            return frozenset()

        domain = entity_filter["domain"]
        domains.update(domain if isinstance(domain, list) else [domain])

    return frozenset(domains)


async def async_get_entity_action_domains(hass: HomeAssistant) -> EntityActionDomains:
    """Return the actions that only act on entities of their own kind.

    Read from what each action says about itself. Those that take entities
    of their own domain are the actions of an entity component, like
    `light.turn_on` or `input_number.set_value`. Home Assistant hands those
    only the entities of that component, and quietly drops the rest.

    An action of an integration that names another domain, like
    `hue.activate_scene` taking scenes, is left out. Some of those handle
    what they are given themselves, and take more than they say. So is an
    action without a domain in its filter, like `homeassistant.turn_on`.
    """
    descriptions = await _async_get_all_descriptions(hass)

    actions: EntityActionDomains = {}
    for domain, services in descriptions.items():
        for service, description in services.items():
            domains = _target_entity_domains(description)
            if domain in domains:
                actions[f"{domain}.{service}"] = domains

    return actions


def _entity_ids_handed_over(config: dict[str, Any]) -> Any:
    """Return the `entity_id` an action is handed, wherever it is written.

    On the step itself it goes over the target, and the target over the
    data, like Home Assistant puts them together.
    """
    if ATTR_ENTITY_ID in config:
        return config[ATTR_ENTITY_ID]

    target = config.get("target")
    if isinstance(target, dict) and ATTR_ENTITY_ID in target:
        return target[ATTR_ENTITY_ID]

    return _data_entity_id(config)


def _exclude_block(config: dict[str, Any]) -> Any:
    """Return the exclude block Home Assistant goes by, if that is known now.

    The target is laid over the data, and `data_template` over `data`, so
    the first block found wins, whole. A target or data that is a template
    as a whole can hold one of its own, only known when it runs.
    """
    target = config.get("target")
    if isinstance(target, str):
        return _UNKNOWN
    if isinstance(target, dict) and _EXCLUDE in target:
        return target[_EXCLUDE]

    for key in _DATA_KEYS_LAST_FIRST:
        data = config.get(key)
        if isinstance(data, str):
            return _UNKNOWN
        if isinstance(data, dict) and _EXCLUDE in data:
            return data[_EXCLUDE]

    return None


def _excluded_entity_ids(config: dict[str, Any]) -> set[str] | None:
    """Return the entity IDs a step leaves out of its target, if that is known.

    Home Assistant takes those out before it looks for the entities to act
    on. Left out by area, device, floor, label, group or template, which
    entities go is only known when it runs, so then nothing is known.
    """
    exclude = _exclude_block(config)
    if exclude is None:
        return set()
    if not isinstance(exclude, dict) or set(exclude) - {ATTR_ENTITY_ID}:
        return None

    excluded: set[str] = set()
    value = exclude.get(ATTR_ENTITY_ID)
    for item in value if isinstance(value, list) else [value]:
        if not isinstance(item, str):
            continue
        if is_template_string(item):
            return None

        for entity_id in split_comma_separated_entity_ids(item):
            lower_cased = entity_id.lower()
            # A group leaves out its members, whatever those are right now.
            if lower_cased.partition(".")[0] == _GROUP_DOMAIN:
                return None
            excluded.add(lower_cased)

    return excluded


def _wrong_domain_entity_ids(value: Any, domains: frozenset[str]) -> set[str]:
    """Return the entity IDs written out in ``value`` of none of these domains.

    A template is whatever it renders to. Text with commas is a list, like
    Home Assistant takes it. What is no entity ID, like `all`, is not judged.
    """
    found: set[str] = set()
    for item in value if isinstance(value, list) else [value]:
        if not isinstance(item, str) or is_template_string(item):
            continue

        for entity_id in split_comma_separated_entity_ids(item):
            lower_cased = entity_id.lower()
            if not valid_entity_id(lower_cased):
                continue

            domain = lower_cased.partition(".")[0]
            if domain != _GROUP_DOMAIN and domain not in domains:
                found.add(entity_id)

    return found


def _collect_wrong_domain_targets(
    config: Any,
    actions: EntityActionDomains,
    found: set[tuple[str, str]],
    *,
    in_values: bool = False,
) -> None:
    """Collect the entities the actions in a configuration cannot act on."""
    if isinstance(config, list):
        for item in config:
            _collect_wrong_domain_targets(item, actions, found, in_values=in_values)
        return

    if not isinstance(config, dict):
        return

    # Below a key that holds values, nothing is an action, whatever its shape.
    if (
        not in_values
        and (action := _get_action_service(config)) is not None
        and (domains := actions.get(action.lower())) is not None
        and (excluded := _excluded_entity_ids(config)) is not None
    ):
        found.update(
            (entity_id, action.lower())
            for entity_id in _wrong_domain_entity_ids(
                _entity_ids_handed_over(config), domains
            )
            if entity_id.lower() not in excluded
        )

    for key, value in config.items():
        _collect_wrong_domain_targets(
            value, actions, found, in_values=in_values or key in VALUE_KEYS
        )


def extract_wrong_domain_targets_from_config(
    config: Any, actions: EntityActionDomains
) -> set[tuple[str, str]]:
    """Return the entities an automation or script hands actions that skip them.

    Each with the action it is handed to. Only entity IDs written out: an
    area, a device, a floor or a label picks the entities of the action's
    own kind on purpose. Disabled steps do nothing, and text that is only
    shown is never run, so neither is read.

    Whether the entity exists does not matter. It is of the wrong kind
    either way, and the unknown entity repair says when it does not exist.
    """
    found: set[tuple[str, str]] = set()
    _collect_wrong_domain_targets(
        without_never_rendered(without_disabled_steps(config)), actions, found
    )
    return found


def format_wrong_domain_targets(
    found: Iterable[tuple[str, str]], actions: EntityActionDomains
) -> str:
    """Return the markdown list of entities handed to an action that skips them.

    Each with the action, and the kind of entities that one does act on.
    That says what to use instead: the action of the entity's own kind.
    """
    lines = []
    for entity_id, action in sorted(found):
        kinds = " or ".join(f"`{domain}`" for domain in sorted(actions[action]))
        lines.append(
            f"- `{entity_id}`, handed to `{action}`, "
            f"which only acts on {kinds} entities"
        )
    return "\n".join(lines)


type NamedReader = Callable[[dict[str, Any], frozenset[str]], Awaitable[set[str]]]


class RememberedNames:
    """What automations or scripts name, kept until the actions change.

    Reading the entities a configuration names walks every step and template
    in it. The repairs ask after every reload, registry change and loaded
    integration, and mostly about configurations that have not changed. What
    they find depends on the configuration and on the actions Home Assistant
    has: an action name is no entity ID, and an action's schema says whether
    its data holds one. So it is kept per configuration and forgotten as soon
    as an action is registered, removed, or the set of actions looks
    different at the start of a round. #2005.

    Kept with the automation or script being read, see `reading_for`, so it
    goes when Home Assistant drops that one, or when this stops following
    the actions, whichever comes first. Keyed by the configuration
    itself, which is kept along so no other can take its key, and by the
    names it gives its templates. Without an automation or script to keep it
    with, like for a draft, nothing is kept.
    """

    def __init__(self) -> None:
        """Start with nothing remembered."""
        self._actions: set[str] | None = None

        # Replaced whenever the actions change. A reading made under an
        # earlier one is read again, and takes the place of the old one.
        self._actions_seen = object()

        # Set once stopped. A round can be halfway through the automations
        # when its repair goes, and what it reads after that is kept nowhere.
        self._stopped = False

    @callback
    def async_follow_actions(self, hass: HomeAssistant) -> Callable[[], None]:
        """Forget everything whenever an action comes or goes, and once stopped.

        Stopped is when the repair it belongs to goes. The automations and
        scripts stay, and so would everything read for them, under a reader
        no one asks again.
        """
        self._stopped = False

        @callback
        def _forget(_: Event) -> None:
            self._actions_seen = object()

        stops = [
            hass.bus.async_listen(event, _forget)
            for event in (EVENT_SERVICE_REGISTERED, EVENT_SERVICE_REMOVED)
        ]

        @callback
        def _stop() -> None:
            for stop in stops:
                stop()

            self._stopped = True
            forget_reader(self)

        return _stop

    def start_round(self, known_services: set[str]) -> None:
        """Forget everything if the actions are not the ones it was read with."""
        if known_services != self._actions:
            self._actions_seen = object()
            self._actions = known_services

    async def async_named_in(
        self, config: dict[str, Any], shadowed: frozenset[str], read: NamedReader
    ) -> set[str]:
        """Return what ``read`` finds in ``config``, read once."""
        if self._stopped or (readings := owned_readings(self)) is None:
            return await read(config, shadowed)

        key = (id(config), shadowed)
        if (
            (known := readings.get(key)) is not None
            and known[0] is config
            and known[1] is self._actions_seen
        ):
            return set(known[2])

        named = await read(config, shadowed)
        readings[key] = (config, self._actions_seen, set(named))
        return named
