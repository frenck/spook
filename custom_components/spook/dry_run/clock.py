"""Spook - Your homie. The entities whose state is the clock, in other words.

At another time than now, the rest of the house stays as it is: that is what
somebody asks for with "what would this do at 23:00". But the state of the
sun, a schedule or a "time of day" sensor is only the clock, worked out by
an integration. Left as it is now, half of the clock would be pretended. So
their state is not known then, unless somebody says what it would be.

Spook can only name what surely follows the clock. A sensor another device
works out from the time looks like any other sensor.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import split_entity_id
from homeassistant.helpers.entity import entity_sources
from homeassistant.helpers.entity_platform import async_get_platforms

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

# What is of one of these domains follows the clock, whoever made it.
_DOMAINS: Final = frozenset({"calendar", "schedule", "sun", "timer"})

# And what one of these integrations made, of whatever domain.
_INTEGRATIONS: Final = frozenset(
    {
        "holiday",
        "islamic_prayer_times",
        "jewish_calendar",
        "moon",
        "season",
        "sun",
        "time_date",
        "tod",
        "workday",
        "worldclock",
    }
)
_TEMPLATE: Final = "template"


def follows_the_clock(hass: HomeAssistant) -> frozenset[str]:
    """Return the entities whose state would be another one at another time."""
    by_domain = {
        entity_id
        for entity_id in hass.states.async_entity_ids()
        if split_entity_id(entity_id)[0] in _DOMAINS
    }
    by_integration = {
        entity_id
        for entity_id, source in entity_sources(hass).items()
        if source["domain"] in _INTEGRATIONS
    }
    by_template = {
        entity_id
        for platform in async_get_platforms(hass, _TEMPLATE)
        for entity_id, entity in platform.entities.items()
        if _template_reads_the_clock(entity)
    }
    return frozenset(by_domain | by_integration | by_template)


def _template_reads_the_clock(entity: Any) -> bool:
    """Return whether a template entity renders `now()` or the like.

    Home Assistant keeps what each template read, to know when to render it
    again. That is no promised interface: one that is not shaped this way
    counts as any other sensor. One with triggers has none: that changes on
    its triggers, not with the clock.
    """
    tracked = getattr(entity, "_template_result_info", None)
    rendered = getattr(tracked, "_info", None)
    if not isinstance(rendered, dict):
        return False
    return any(getattr(info, "has_time", False) for info in rendered.values())
