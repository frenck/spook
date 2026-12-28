"""Look up automation validators without attaching triggers or running checks."""

from __future__ import annotations

import inspect
from typing import TYPE_CHECKING, Any

import probatio

from homeassistant.components.homeassistant import trigger as core_trigger
from homeassistant.components.template.const import DOMAIN as TEMPLATE_DOMAIN
from homeassistant.helpers import config_validation as cv, trigger
from homeassistant.helpers.automation import get_relative_description_key
from homeassistant.helpers.condition import CONDITIONS
from homeassistant.loader import async_get_integration

from .input_schema import core_validator, input_schema

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def _trigger_aliases() -> dict[str, str]:
    """Include the built-in template trigger even before its first use."""
    return {
        **getattr(trigger, "_PLATFORM_ALIASES", {}),
        TEMPLATE_DOMAIN: TEMPLATE_DOMAIN,
    }


def base_schema(kind: str) -> dict[str, Any] | None:
    """Describe the fields shared by all platforms of this kind."""
    return input_schema(
        cv.TRIGGER_BASE_SCHEMA if kind == "trigger" else cv.CONDITION_BASE_SCHEMA
    )


def classic_platforms(hass: HomeAssistant, kind: str) -> list[str]:
    """Combine built-ins with bare keys registered by loaded integrations."""
    if kind == "condition":
        keys = cv.BUILT_IN_CONDITIONS.keys() | hass.data.get(CONDITIONS, {}).keys()
    else:
        aliases = _trigger_aliases()
        keys = aliases.keys() | hass.data.get(trigger.TRIGGERS, {}).keys()
        if device := aliases.get("device"):
            keys.discard(device)
    return sorted(key for key in keys if "." not in key)


async def _async_validator(hass: HomeAssistant, kind: str, key: str) -> Any:
    """Resolve only names claimed by Home Assistant, never user-supplied imports."""
    if kind == "condition":
        if key == "state":
            # The dispatcher is a function. Its two schemas share the same fields.
            return cv.STATE_CONDITION_STATE_SCHEMA
        if key in cv.BUILT_IN_CONDITIONS:
            return core_validator(cv.BUILT_IN_CONDITIONS[key])
        domain = hass.data.get(CONDITIONS, {}).get(key)
    else:
        domain = _trigger_aliases().get(key) or hass.data.get(trigger.TRIGGERS, {}).get(
            key
        )
        if domain == "homeassistant" and "." not in key:
            return await _async_core_validator(hass, key)

    if not domain:
        return None
    return await _async_registered_validator(hass, domain, kind, key)


async def _async_core_validator(hass: HomeAssistant, key: str) -> Any:
    """Resolve legacy trigger modules through the core dispatcher."""
    resolve = getattr(core_trigger, "_async_get_trigger_platform", None)
    if resolve is None:
        return None
    platform = await resolve(hass, key)
    if key == "state":
        return platform.TRIGGER_STATE_SCHEMA
    return getattr(platform, "TRIGGER_SCHEMA", None) or getattr(
        platform, "_TRIGGER_SCHEMA", None
    )


async def _async_registered_validator(
    hass: HomeAssistant, domain: str, kind: str, key: str
) -> Any:
    """Read an integration's registered class or legacy trigger module."""
    integration = await async_get_integration(hass, domain)
    module = await integration.async_get_platform(kind)
    provider = getattr(module, f"async_get_{kind}s", None)
    if provider:
        classes = await provider(hass)
        descriptor = classes.get(get_relative_description_key(domain, key))
        if descriptor:
            return _class_validator(descriptor)
    if kind == "trigger" and "." not in key:
        return getattr(module, "TRIGGER_SCHEMA", None)
    return None


def _class_validator(descriptor: type[Any]) -> Any:
    """Read the class schema or a single schema used by its validation method."""
    if (schema := getattr(descriptor, "_schema", None)) is not None:
        return schema
    # Spook and several core platforms use module-level validators instead.
    # Inspect references only. If the method can choose, don't guess a branch.
    references = inspect.getclosurevars(descriptor.async_validate_config)
    schemas = [
        value
        for value in references.globals.values()
        if isinstance(value, probatio.Schema)
    ]
    return schemas[0] if len(schemas) == 1 else None


async def async_platform_schema(
    hass: HomeAssistant, kind: str, key: str
) -> dict[str, Any] | None:
    """Return top-level inputs for classic keys or options for dotted keys."""
    try:
        validator = await _async_validator(hass, kind, key)
    except Exception:  # noqa: BLE001  # pylint: disable=broad-exception-caught
        # A custom platform's descriptor provider can fail independently.
        return None
    if validator is None:
        return None
    schema = await hass.async_add_executor_job(input_schema, validator)
    if not schema:
        return None
    fields = schema.get("properties", {})
    # Migrated platforms such as zone still accept their options at the top level.
    # A legacy platform may also have an input named options alongside other
    # inputs. Unwrapping it would incorrectly exclude those sibling fields.
    if "." in key or fields.keys() == {"options"}:
        return fields.get("options")
    return schema
