"""Spook - Your homie. What checking a draft would make Home Assistant install.

To check a configuration is to let Home Assistant validate it, and that
reads. With one exception, a trigger, a condition or an action of a device.
Read off Home Assistant 2026.12:

- `async_validate_device_automation_config` asks for the module that knows
  the devices of an integration, through
  `async_get_device_automation_platform`.
- That gets the integration with `async_get_integration_with_requirements`.
  When Home Assistant did not do so before, that looks at every Python
  package the integration asks for, and at those of the integrations it
  depends on, and installs with pip what is missing. Then it imports the
  integration. It sets up no config entry: it only waits for the one of the
  device, when that is being set up.
- It does all that before it looks at whether the device exists. And also
  for a draft that is wrong elsewhere: to report every error at once, Home
  Assistant validates each block again by itself.

What it got once, it keeps until it stops, in the requirements manager.
Every integration that runs is in there: setting it up starts the same way.
So for a device of an integration in use there is nothing to install, and
nothing to ask. Any other kind of trigger, condition or action only gets the
integration, without what it requires.

So this looks before anything is validated, at the configuration as it is
written, which can be wrong in any way.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.automation.helpers import (
    async_get_blueprints as async_get_automation_blueprints,
)
from homeassistant.components.blueprint import (
    BlueprintException,
    is_blueprint_instance_config,
)
from homeassistant.components.script.helpers import (
    async_get_blueprints as async_get_script_blueprints,
)
from homeassistant.const import (
    CONF_ACTION,
    CONF_ACTIONS,
    CONF_CHOOSE,
    CONF_CONDITION,
    CONF_CONDITIONS,
    CONF_DEFAULT,
    CONF_DEVICE_ID,
    CONF_DOMAIN,
    CONF_ELSE,
    CONF_IF,
    CONF_PARALLEL,
    CONF_REPEAT,
    CONF_SEQUENCE,
    CONF_THEN,
    CONF_TRIGGER,
    CONF_TRIGGERS,
    CONF_UNTIL,
    CONF_WAIT_FOR_TRIGGER,
    CONF_WHILE,
)
from homeassistant.exceptions import HomeAssistantError
from homeassistant.loader import (
    Integration,
    IntegrationNotFound,
    async_get_integration,
)
from homeassistant.requirements import DATA_REQUIREMENTS_MANAGER

if TYPE_CHECKING:
    from collections.abc import Iterator

    from homeassistant.core import HomeAssistant

_ALL_OF: Final = ("and", "not", "or")


@dataclass(slots=True)
class NotLoaded:
    """An integration a draft names a device of, that is not in use."""

    domain: str
    #: What it is called, from its manifest.
    name: str
    #: The triggers, conditions and actions it is about, by their path.
    steps: list[str] = field(default_factory=list)


async def async_not_loaded(
    hass: HomeAssistant, kind: str, config: dict[str, Any]
) -> list[NotLoaded]:
    """Return the integrations Home Assistant may install something for.

    When it is asked to validate this configuration. None: validating it
    only reads.
    """
    if hass.config.skip_pip:
        return []

    found: dict[str, NotLoaded] = {}
    written = await _async_written_out(hass, kind, config)
    for domain, path in _device_steps(kind, written):
        if domain in found:
            found[domain].steps.append(path)
            continue
        if _is_in_use(hass, domain):
            continue
        try:
            # Its manifest, which reads a file and installs nothing.
            integration = await async_get_integration(hass, domain)
        except IntegrationNotFound:
            # Nothing to install either: validating it says so.
            continue
        found[domain] = NotLoaded(domain, integration.name, [path])
    return list(found.values())


def _is_in_use(hass: HomeAssistant, domain: str) -> bool:
    """Return whether Home Assistant has all an integration requires already.

    Its requirements manager is no promised interface: when it is not shaped
    the way Spook reads it, nothing counts as in use, and Spook asks.
    """
    manager = hass.data.get(DATA_REQUIREMENTS_MANAGER)
    known = getattr(manager, "integrations_with_reqs", None)
    return isinstance(known, dict) and isinstance(known.get(domain), Integration)


async def _async_written_out(
    hass: HomeAssistant, kind: str, config: dict[str, Any]
) -> dict[str, Any]:
    """Return what is written out, for one made from a blueprint its blueprint.

    As it is when the blueprint or its inputs are wrong: Home Assistant stops
    there too, and gets to no device.
    """
    if not is_blueprint_instance_config(config):
        return config

    blueprints = (
        async_get_automation_blueprints(hass)
        if kind == AUTOMATION_DOMAIN
        else async_get_script_blueprints(hass)
    )
    try:
        inputs = await blueprints.async_inputs_from_config(dict(config))
        return inputs.async_substitute()
    except BlueprintException, HomeAssistantError:
        return config


def _device_steps(kind: str, config: Any) -> Iterator[tuple[str, str]]:
    """Return the domain and the path of everything here that is of a device."""
    if not isinstance(config, dict):
        return
    if kind != AUTOMATION_DOMAIN:
        yield from _in_steps(config.get(CONF_SEQUENCE), CONF_SEQUENCE)
        return

    # Each of them can be written in one way or the other.
    for keys, look, path in (
        ((CONF_TRIGGERS, CONF_TRIGGER), _in_triggers, "trigger"),
        ((CONF_CONDITIONS, CONF_CONDITION), _in_conditions, "condition"),
        ((CONF_ACTIONS, CONF_ACTION), _in_steps, "action"),
    ):
        for key in keys:
            yield from look(config.get(key), path)


def _each(value: Any) -> Iterator[tuple[int, dict[str, Any]]]:
    """Return the blocks in a list, or the one that is written without a list."""
    blocks = value if isinstance(value, list) else [value]
    for index, block in enumerate(blocks):
        if isinstance(block, dict):
            yield index, block


def _of_a_device(block: dict[str, Any], path: str) -> Iterator[tuple[str, str]]:
    """Return the domain and the path of a block, when it is of a device."""
    domain = block.get(CONF_DOMAIN)
    if CONF_DEVICE_ID in block and isinstance(domain, str) and domain:
        yield domain, path


def _in_triggers(value: Any, path: str) -> Iterator[tuple[str, str]]:
    """Return what is of a device in triggers, counted as Home Assistant does.

    It takes the triggers out of a group of them, one level deep.
    """
    triggers = [
        trigger
        for _index, block in _each(value)
        for _inner, trigger in (
            _each(block[CONF_TRIGGERS])
            if set(block) == {CONF_TRIGGERS}
            else [(0, block)]
        )
    ]
    for index, trigger in enumerate(triggers):
        yield from _of_a_device(trigger, f"{path}/{index}")


def _in_conditions(value: Any, path: str) -> Iterator[tuple[str, str]]:
    """Return what is of a device in conditions, also in those they hold."""
    for index, condition in _each(value):
        yield from _in_condition(condition, f"{path}/{index}")


def _in_condition(condition: dict[str, Any], path: str) -> Iterator[tuple[str, str]]:
    """Return what is of a device in one condition, also in those it holds."""
    yield from _of_a_device(condition, path)
    # `and: [...]` is short for a condition of that kind with conditions.
    for key in (CONF_CONDITIONS, *_ALL_OF):
        yield from _in_conditions(condition.get(key), f"{path}/conditions")


def _in_steps(value: Any, path: str) -> Iterator[tuple[str, str]]:
    """Return what is of a device in a sequence of steps, all the way down."""
    for index, step in _each(value):
        here = f"{path}/{index}"
        # A step that is a condition, or of a device itself.
        yield from _in_condition(step, here)

        yield from _in_conditions(step.get(CONF_IF), f"{here}/if/condition")
        for key in (CONF_THEN, CONF_ELSE, CONF_DEFAULT, CONF_SEQUENCE):
            yield from _in_steps(step.get(key), f"{here}/{key}")

        for number, option in _each(step.get(CONF_CHOOSE)):
            option_path = f"{here}/choose/{number}"
            yield from _in_conditions(
                option.get(CONF_CONDITIONS), f"{option_path}/conditions"
            )
            yield from _in_steps(option.get(CONF_SEQUENCE), f"{option_path}/sequence")

        for number, branch in _each(step.get(CONF_PARALLEL)):
            # A step on its own is a sequence of one there.
            steps = branch[CONF_SEQUENCE] if set(branch) == {CONF_SEQUENCE} else branch
            yield from _in_steps(steps, f"{here}/parallel/{number}/sequence")

        if isinstance(repeat := step.get(CONF_REPEAT), dict):
            yield from _in_steps(repeat.get(CONF_SEQUENCE), f"{here}/repeat/sequence")
            for key in (CONF_WHILE, CONF_UNTIL):
                yield from _in_conditions(repeat.get(key), f"{here}/repeat/{key}")

        yield from _in_triggers(
            step.get(CONF_WAIT_FOR_TRIGGER), f"{here}/wait_for_trigger"
        )
