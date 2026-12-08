"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.input_select import DOMAIN, STORAGE_FIELDS
from homeassistant.components.input_select.const import CONF_INITIAL
from homeassistant.const import CONF_OPTIONS

from ....ui_helpers.managing import AbstractSpookUpdateHelperService
from . import OntoAnOption

if TYPE_CHECKING:
    from collections.abc import Mapping


class SpookService(OntoAnOption, AbstractSpookUpdateHelperService):
    """Input select service to change a dropdown made in the UI, and keep the change."""

    domain = DOMAIN
    fields = STORAGE_FIELDS

    def _changed(
        self, entity_id: str, stored: Mapping[str, Any], data: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Return the dropdown as changed, without a starting option it lost.

        New options without the one it starts at: as with removing options,
        it is no longer where it starts. One given in the same call is kept,
        for Home Assistant to judge.
        """
        changed = super()._changed(entity_id, stored, data)

        if (
            CONF_INITIAL not in data
            and CONF_INITIAL in changed
            and changed[CONF_INITIAL] not in changed[CONF_OPTIONS]
        ):
            del changed[CONF_INITIAL]

        return changed
