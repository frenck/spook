"""Spook - Your homie. What Home Assistant has loaded, and so what can run.

What somebody writes by hand in a YAML file has no saved version that Spook
can read. But only one thing can run: the configuration Home Assistant has
loaded, which it keeps on the entity, with the includes, the secrets and the
inputs of a blueprint filled in.
"""

from __future__ import annotations

import hashlib
import hmac
from secrets import token_bytes
from typing import TYPE_CHECKING, Any, Final

from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_component import DATA_INSTANCES

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity import Entity

# A revision is a hash with this in it. Without it, somebody who has the rest
# of the configuration could guess a short secret, and see when it is right.
_OF_THIS_START: Final = token_bytes(32)


def entity_of(hass: HomeAssistant, entity_id: str) -> Entity | None:
    """Return the entity itself, which knows more than its state tells."""
    component = hass.data.get(DATA_INSTANCES, {}).get(entity_id.partition(".")[0])
    return None if component is None else component.get_entity(entity_id)


def loaded_entity(hass: HomeAssistant, domain: str, key: str | None) -> Entity | None:
    """Return the automation or script Home Assistant loaded under this key."""
    if key is None:
        return None
    entity_id = er.async_get(hass).async_get_entity_id(domain, domain, key)
    return None if entity_id is None else entity_of(hass, entity_id)


def loaded_config(hass: HomeAssistant, entity: Entity) -> dict[str, Any] | None:
    """Return the configuration it runs, None for one that failed to load."""
    state = hass.states.get(entity.entity_id)
    config = getattr(entity, "raw_config", None)
    if state is None or state.state == STATE_UNAVAILABLE:
        return None
    return config if isinstance(config, dict) else None


def loaded_revision(key: str, config: dict[str, Any]) -> str:
    """Return what tells this configuration from any other, until a restart."""
    content = repr([key, _simple(config)])
    return hmac.new(_OF_THIS_START, content.encode(), hashlib.sha256).hexdigest()


def _simple(found: Any) -> Any:
    """Return a value of YAML without the classes that remember its line."""
    if isinstance(found, dict):
        return {_simple(key): _simple(value) for key, value in found.items()}
    if isinstance(found, list):
        return [_simple(value) for value in found]
    return str(found) if isinstance(found, str) else found
