"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.input_select import InputSelect
from homeassistant.const import CONF_OPTIONS
from homeassistant.helpers import config_validation as cv

if TYPE_CHECKING:
    from homeassistant.helpers.entity import Entity

# The options to add or remove, read the way `input_select.set_options` reads
# them. Compared as they are, the way `input_select.select_option` compares
# an option: "guest room" is not "Guest room".
OPTIONS_SCHEMA = {
    vol.Required(CONF_OPTIONS): vol.All(cv.ensure_list, [cv.string], vol.Length(min=1)),
}


async def async_onto_an_option(entity: Entity) -> None:
    """Move an input select whose option is gone to the first one it has.

    Home Assistant changes the options of a stored select and leaves it at
    the option it was at, one it no longer has, and its state unknown.
    `input_select.set_options` moves it to the first option instead, and so
    does this. Its own method, not an action: an action called from inside
    an entity action can wait on itself.
    """
    if not isinstance(entity, InputSelect) or entity.current_option in entity.options:
        return

    await entity.async_select_option(entity.options[0])
