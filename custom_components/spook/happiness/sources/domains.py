"""Spook - Your homie. Whether the home has anything a check is about."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.core import callback

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# Loaded in every home that has any of them at all, so loaded says nothing.
# What counts is whether there is one.
_COUNTED_BY_ENTITY: Final = frozenset({"automation", "script", "scene", "group"})

# Spook's grab bag of rules about the home itself: always something there.
_ALWAYS_THERE: Final = "homeassistant"


@callback
def async_has_something_to_look_at(hass: HomeAssistant, domain: str) -> bool:
    """Return whether the home has anything of this domain to look at.

    A rule that found nothing says it looked fine, also when there was
    nothing to read. A home without scripts does not get a free pass for
    every script rule that way.
    """
    if domain == _ALWAYS_THERE:
        return True

    if domain not in hass.config.components:
        return False

    if domain in _COUNTED_BY_ENTITY:
        return hass.states.async_entity_ids_count(domain) > 0

    return True
