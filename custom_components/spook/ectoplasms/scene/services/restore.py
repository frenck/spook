"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.scene import DOMAIN, SceneServiceArgument
from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.core import State, SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.state import async_reproduce_state

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.targets import async_ensure_may_control
from ....services import AbstractSpookService
from ..snapshots import ATTR_SNAPSHOT_ID, SNAPSHOT_ID, async_get_scene_snapshots

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse

# Why an entity in a snapshot was not put back, as the response says it.
REASON_MISSING = "missing"
REASON_UNAVAILABLE = "unavailable"


class SpookService(AbstractSpookService):
    """Scene service that puts back what a snapshot recorded.

    Through Home Assistant's own state reproduction, the same that
    `scene.turn_on` uses, so each domain puts its entities back the way it
    does for a scene. The snapshot stays, to be put back again.
    """

    domain = DOMAIN
    service = "restore"
    supports_response = SupportsResponse.OPTIONAL
    schema = {
        vol.Required(ATTR_SNAPSHOT_ID): SNAPSHOT_ID,
        # The same as `scene.turn_on` takes.
        vol.Optional(SceneServiceArgument.TRANSITION): vol.All(
            vol.Coerce(float), vol.Clamp(min=0, max=6553)
        ),
    }

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Put every entity in the snapshot back the way it was recorded."""
        snapshot_id = call.data[ATTR_SNAPSHOT_ID]
        recorded = async_get_scene_snapshots(self.hass).async_get(snapshot_id)
        if recorded is None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_unknown",
                translation_placeholders={"snapshot_id": snapshot_id},
            )

        restoring: list[State] = []
        skipped: dict[str, str] = {}

        # Gone or out of reach is passed over, rather than failing the rest:
        # the lamp that was unplugged is no reason to leave the room dark.
        for state in sorted(recorded, key=lambda state: state.entity_id):
            current = self.hass.states.get(state.entity_id)
            if current is None:
                skipped[state.entity_id] = REASON_MISSING
            elif current.state == STATE_UNAVAILABLE:
                skipped[state.entity_id] = REASON_UNAVAILABLE
            else:
                restoring.append(_shaped_like(state, current))

        # Each domain's own action would refuse one the caller may not
        # control anyway, but only once others were already put back.
        await async_ensure_may_control(
            self.hass, call, (state.entity_id for state in restoring)
        )

        reproduce_options: dict[str, Any] | None = None
        if SceneServiceArgument.TRANSITION in call.data:
            reproduce_options = {
                SceneServiceArgument.TRANSITION: call.data[
                    SceneServiceArgument.TRANSITION
                ]
            }

        await async_reproduce_state(
            self.hass,
            restoring,
            context=call.context,
            reproduce_options=reproduce_options,
        )

        return {
            "restored": [state.entity_id for state in restoring],
            "skipped": skipped,
        }


def _shaped_like(recorded: State, current: State) -> State:
    """Return a recorded state with its lists back as tuples where they were.

    Written to disk, a tuple comes back as a list: a light's `rgb_color` of
    `(255, 0, 0)` reads back as `[255, 0, 0]`. Home Assistant tells whether a
    light is already as asked by comparing the two as they are, and a list is
    never equal to a tuple, so a light already the color it was recorded in
    would be switched once more for nothing. Shaped like what the entity
    reports now, it is left alone.
    """
    attributes = {
        name: tuple(value)
        if isinstance(value, list) and isinstance(current.attributes.get(name), tuple)
        else value
        for name, value in recorded.attributes.items()
    }
    return State(recorded.entity_id, recorded.state, attributes)
