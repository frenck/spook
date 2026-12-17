"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.history_stats.const import (
    CONF_DURATION,
    CONF_END,
    CONF_PERIOD_KEYS,
    CONF_START,
    DOMAIN as HISTORY_STATS_DOMAIN,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.selector import TemplateSelector

from ....const import DOMAIN
from ....ui_helpers.options import (
    DURATION_WITH_DAYS,
    AbstractSpookHelperOptionsService,
    HelperOption,
)

# Home Assistant 2027.1 gives a sensor a period: a preset like today or
# yesterday, or a custom one of start, end and duration
# (home-assistant/core#192597). A preset leaves the three alone, so a
# sensor this action changes gets a custom period. Before 2027.1 there are
# no presets: the three are the period. Can go once Spook requires Home
# Assistant 2027.1 or later.
try:
    from homeassistant.components.history_stats.const import (
        CONF_PERIOD,
        Period,
    )
except ImportError:
    CONF_PERIOD = None

if TYPE_CHECKING:
    from collections.abc import Mapping

# Checked the way the dialog checks its template fields: the template has
# to be one, what it renders to is up to the sensor.
_TEMPLATE = TemplateSelector()

# Of start, end and duration: the period follows from any two.
_PERIOD_PARTS = 2


class SpookService(AbstractSpookHelperOptionsService):
    """History stats service to change the period its sensors measure.

    What the options dialog of a history stats sensor changes, from an
    automation: when the period starts, when it ends, and how long it lasts.
    A sensor has exactly two of the three, so null clears one.

    An automation renders the templates in what it hands an action, so a
    start template arrives as the time it renders to then. A template that
    has to stay one is written inside raw tags, and arrives as written.
    """

    domain = HISTORY_STATS_DOMAIN
    service = "set_period"
    fields = {
        "start": HelperOption(CONF_START, _TEMPLATE, clearable=True),
        "end": HelperOption(CONF_END, _TEMPLATE, clearable=True),
        "duration": HelperOption(CONF_DURATION, DURATION_WITH_DAYS, clearable=True),
    }

    def _settings(self, data: Mapping[str, Any]) -> dict[str, Any]:
        """Return the settings the call changes, a custom period with them."""
        settings = super()._settings(data)
        if CONF_PERIOD is not None and settings:
            settings[CONF_PERIOD] = Period.CUSTOM
        return settings

    def _check(self, entity_id: str, settings: Mapping[str, Any]) -> None:
        """Refuse a period without exactly two of start, end and duration.

        The dialog refuses it too, once the flow is under way. Checked here,
        a second sensor that would end up with three is refused before the
        first one changes.
        """
        count = sum(key in settings for key in CONF_PERIOD_KEYS)
        if count != _PERIOD_PARTS:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="history_stats_two_of_three",
                translation_placeholders={"entity_id": entity_id, "count": str(count)},
            )
