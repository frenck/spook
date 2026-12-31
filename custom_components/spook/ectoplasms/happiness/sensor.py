"""Spook - Your homie."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE
from homeassistant.core import callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from ...entity import SpookEntityDescription
from ...happiness.catalogue import Lens
from ...happiness.gathering import SIGNAL_HAPPINESS_CHANGED, async_get_happiness
from ...happiness.model import Mood
from .entity import HappinessSpookEntity

if TYPE_CHECKING:
    from collections.abc import Callable, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

    from ...happiness.model import Counts, Happiness


@dataclass(frozen=True, kw_only=True)
class HappinessSpookSensorEntityDescription(
    SpookEntityDescription,
    SensorEntityDescription,
):
    """Class describing Spook happiness sensor entities."""

    value_fn: Callable[[Happiness], int | str | None]
    attributes_fn: Callable[[Happiness], dict[str, Any]] | None = None

    # An icon for each state, for the one sensor whose state is a word.
    state_icons: Mapping[str, str] = field(default_factory=dict)


def _attributes(happiness: Happiness, counts: Counts) -> dict[str, Any]:
    """Return what a score is made of, so a number is never on its own.

    Only how many checks are in each state. Which finding, entity or name
    is behind them is for Spook's panel to ask: an attribute is recorded
    with every change, and the names in it can be anything.
    """
    return {"model_version": happiness.model_version, **asdict(counts)}


def _lens_description(lens: Lens, icon: str) -> HappinessSpookSensorEntityDescription:
    """Return the description of the sensor of one lens."""
    return HappinessSpookSensorEntityDescription(
        key=lens.value,
        translation_key=f"happiness_{lens.value}",
        entity_id=f"sensor.spook_happiness_{lens.value}",
        icon=icon,
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda happiness: happiness.lenses[lens].score,
        attributes_fn=lambda happiness: {
            **_attributes(happiness, happiness.lenses[lens].counts),
            "failed": list(happiness.lenses[lens].failing),
        },
    )


SENSORS: tuple[HappinessSpookSensorEntityDescription, ...] = (
    # The device is called Happiness, and this is the one sensor the device
    # is about. Without a name of its own it is called after the device,
    # rather than "Happiness Happiness".
    HappinessSpookSensorEntityDescription(
        key="overall",
        name=None,
        entity_id="sensor.spook_happiness",
        icon="mdi:ghost",
        native_unit_of_measurement=PERCENTAGE,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda happiness: happiness.number,
        attributes_fn=lambda happiness: _attributes(happiness, happiness.counts),
    ),
    # No attributes: the mood follows the number, which carries them. The
    # model version does not even cover the moods, so on here it would only
    # suggest it does.
    HappinessSpookSensorEntityDescription(
        key="mood",
        translation_key="happiness_mood",
        entity_id="sensor.spook_mood",
        icon="mdi:emoticon-outline",
        device_class=SensorDeviceClass.ENUM,
        options=[mood.value for mood in Mood],
        value_fn=lambda happiness: happiness.mood,
        state_icons={
            Mood.OVER_THE_MOON: "mdi:emoticon-excited",
            Mood.HAPPY: "mdi:emoticon-happy",
            Mood.OKAY: "mdi:emoticon-neutral",
            Mood.UNEASY: "mdi:emoticon-confused",
            Mood.SPOOKED: "mdi:emoticon-frown",
        },
    ),
    _lens_description(Lens.CONFIGURATION, "mdi:cog"),
    _lens_description(Lens.RELIABLE, "mdi:heart-pulse"),
    _lens_description(Lens.UP_TO_DATE, "mdi:update"),
    _lens_description(Lens.RECOVERABLE, "mdi:backup-restore"),
    _lens_description(Lens.SECURE, "mdi:shield-lock"),
    _lens_description(Lens.SYSTEM, "mdi:server"),
)


async def async_setup_entry(
    _hass: HomeAssistant,
    _entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Spook sensor."""
    async_add_entities(
        HappinessSpookSensorEntity(description) for description in SENSORS
    )


class HappinessSpookSensorEntity(HappinessSpookEntity, SensorEntity):
    """Spook sensor telling how happy Spook is with the home.

    Unknown until the home has settled after a start, and Spook has a word
    to say. Available all along: Spook is there, it is only not sure yet.
    """

    entity_description: HappinessSpookSensorEntityDescription

    _attr_should_poll = False

    _happiness: Happiness | None = None

    async def async_added_to_hass(self) -> None:
        """Take the happiness as it is, and follow it from here."""

        @callback
        def _update(happiness: Happiness) -> None:
            """Show the happiness as it was worked out again."""
            self._happiness = happiness
            self.async_write_ha_state()

        self.async_on_remove(
            async_dispatcher_connect(self.hass, SIGNAL_HAPPINESS_CHANGED, _update)
        )
        self._happiness = async_get_happiness(self.hass)

    @callback
    def async_entity_id_changed(self, old_entity_id: str) -> None:
        """Carry on under the new entity ID, as nothing here depends on it."""

    @property
    def native_value(self) -> int | str | None:
        """Return the score, or the mood."""
        if self._happiness is None:
            return None

        return self.entity_description.value_fn(self._happiness)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        """Return what the score is made of, once there is one."""
        if self._happiness is None or self.entity_description.attributes_fn is None:
            return None

        return self.entity_description.attributes_fn(self._happiness)

    @property
    def icon(self) -> str | None:
        """Return the icon of the state, for a sensor that has one per state."""
        if (state := self.native_value) in self.entity_description.state_icons:
            return self.entity_description.state_icons[state]

        return super().icon
