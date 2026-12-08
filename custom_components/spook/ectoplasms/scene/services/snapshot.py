"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.components.scene import DOMAIN
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ENTITY_MATCH_ALL,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
)
from homeassistant.core import SupportsResponse, callback, split_entity_id
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.loader import IntegrationNotFound, async_get_integration

from ....const import DOMAIN as SPOOK_DOMAIN
from ....controls.targets import async_ensure_may_control, async_targets
from ....services import AbstractSpookService
from ..snapshots import (
    ATTR_SNAPSHOT_ID,
    SNAPSHOT_ID,
    as_written_down,
    async_get_scene_snapshots,
)

if TYPE_CHECKING:
    from homeassistant.core import ServiceCall, ServiceResponse, State

# Why an entity was left out of a snapshot, as the response says it.
REASON_MISSING = "missing"
REASON_UNAVAILABLE = "unavailable"
REASON_UNKNOWN = "unknown"
REASON_CANNOT_BE_REPRODUCED = "cannot_be_reproduced"
REASON_CANNOT_BE_STORED = "cannot_be_stored"


class SpookService(AbstractSpookService):
    """Scene service that records how entities are, to put them back later.

    Home Assistant's own `scene.create` can take a snapshot too, of entity
    IDs only, and keeps it in memory: a restart takes it away. This one
    takes what any action target takes, an area, a floor, a label, and
    writes the snapshot down.

    A plain action that finds its own entities, rather than an entity
    action: it records any domain, and makes no scene entity to act on.
    """

    domain = DOMAIN
    service = "snapshot"
    supports_response = SupportsResponse.OPTIONAL
    schema = cv.make_entity_service_schema(
        {vol.Required(ATTR_SNAPSHOT_ID): SNAPSHOT_ID}
    )

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Record every entity the call is aimed at, and keep it."""
        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # Everything in the house, put back the way it was an hour ago,
            # automations included, is not something to do because a
            # selector said "all".
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_everything",
            )

        # Named or picked up makes no difference here. A snapshot of a room
        # should not fail on the one sensor in it, so whatever cannot be
        # recorded is left out either way, and the response says why.
        _named, everything = async_targets(self.hass, call)

        recorded: list[State] = []
        left_out: dict[str, str] = {}

        for entity_id in sorted(everything):
            if not await self._async_can_be_reproduced(entity_id):
                left_out[entity_id] = REASON_CANNOT_BE_REPRODUCED
            elif isinstance(reading := self._async_record(entity_id), str):
                left_out[entity_id] = reading
            else:
                recorded.append(reading)

        snapshot_id = call.data[ATTR_SNAPSHOT_ID]
        if not recorded:
            # Kept as an empty snapshot, putting it back would do nothing,
            # and say nothing about it either. And one taken earlier under
            # the same ID would be gone.
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_nothing",
                translation_placeholders={"snapshot_id": snapshot_id},
            )

        # Putting it back moves these, so only somebody who may move them
        # takes the snapshot. And one taken under this ID before is thrown
        # away by this, so its entities count too: being allowed the porch
        # light is no licence to drop somebody's snapshot of the whole house.
        snapshots = async_get_scene_snapshots(self.hass)
        replaced = snapshots.async_get(snapshot_id) or []
        await async_ensure_may_control(
            self.hass,
            call,
            sorted(
                {state.entity_id for state in recorded}
                | {state.entity_id for state in replaced}
            ),
        )

        # Read once more, now that nothing is waited on any more between
        # this and storing it: an entity renamed or gone while Home Assistant
        # was loading what puts a domain back, or while the rights were
        # looked up, would otherwise be stored under a name nothing answers
        # to, and the registry would have had nothing to follow yet.
        final: list[State] = []
        for state in recorded:
            if isinstance(reading := self._async_record(state.entity_id), str):
                left_out[state.entity_id] = reading
            else:
                final.append(reading)

        if not final:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="scene_snapshot_nothing",
                translation_placeholders={"snapshot_id": snapshot_id},
            )

        await snapshots.async_record(snapshot_id, final)
        recorded = final

        return {
            "recorded": [state.entity_id for state in recorded],
            "left_out": left_out,
        }

    @callback
    def _async_record(self, entity_id: str) -> State | str:
        """Return an entity as it would be written down, or why it cannot be."""
        if (state := self.hass.states.get(entity_id)) is None:
            return REASON_MISSING

        if state.state == STATE_UNAVAILABLE:
            return REASON_UNAVAILABLE

        if state.state == STATE_UNKNOWN:
            # Put back, it would be told to be in a state nobody knows.
            return REASON_UNKNOWN

        if (written := as_written_down(state)) is None:
            return REASON_CANNOT_BE_STORED

        return written

    async def _async_can_be_reproduced(self, entity_id: str) -> bool:
        """Return whether Home Assistant knows how to put this entity back.

        Asked the way Home Assistant's own state reproduction finds out: its
        domain has a `reproduce_state` platform, or it is skipped with a line
        in the log. Recorded anyway, it would be skipped on the way back too,
        which is a snapshot that quietly does not put back what it says.
        """
        try:
            integration = await async_get_integration(
                self.hass, split_entity_id(entity_id)[0]
            )
        except IntegrationNotFound:
            return False

        try:
            await integration.async_get_platform("reproduce_state")
        except ImportError:
            return False

        return True
