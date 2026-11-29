"""Spook - Your homie. Holding anything that is on or off, for a while."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components.climate import (
    DOMAIN as CLIMATE_DOMAIN,
    ClimateEntityFeature,
)
from homeassistant.components.fan import DOMAIN as FAN_DOMAIN, FanEntityFeature
from homeassistant.components.group import DOMAIN as GROUP_DOMAIN
from homeassistant.components.homeassistant import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.components.media_player import (
    DOMAIN as MEDIA_PLAYER_DOMAIN,
    MediaPlayerEntityFeature,
)
from homeassistant.components.siren import DOMAIN as SIREN_DOMAIN, SirenEntityFeature
from homeassistant.components.water_heater import (
    DOMAIN as WATER_HEATER_DOMAIN,
    WaterHeaterEntityFeature,
)
from homeassistant.const import (
    ATTR_ENTITY_ID,
    ATTR_SUPPORTED_FEATURES,
    ENTITY_MATCH_ALL,
    SERVICE_TURN_OFF,
    SERVICE_TURN_ON,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
)
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import ServiceValidationError, Unauthorized, UnknownUser
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.entity_platform import async_get_platforms
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)

from .const import DOMAIN as SPOOK_DOMAIN
from .core_compat import async_extract_excluded_entity_ids
from .services import AbstractSpookService
from .timed_states import a_stretch_of_time, async_get_timed_states

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import ServiceCall

CONF_DURATION = "duration"

# The domains whose `turn_on` and `turn_off` are only there for an entity that
# says it supports them, with what each needs for both ways. A fan that can be
# switched on but not off would be turned on and stay on: the way back raises.
# Home Assistant keeps this per action where an action cannot be asked about
# it, so it is written down here.
SWITCHING_FEATURES: dict[str, int] = {
    CLIMATE_DOMAIN: ClimateEntityFeature.TURN_ON | ClimateEntityFeature.TURN_OFF,
    FAN_DOMAIN: FanEntityFeature.TURN_ON | FanEntityFeature.TURN_OFF,
    MEDIA_PLAYER_DOMAIN: (
        MediaPlayerEntityFeature.TURN_ON | MediaPlayerEntityFeature.TURN_OFF
    ),
    SIREN_DOMAIN: SirenEntityFeature.TURN_ON | SirenEntityFeature.TURN_OFF,
    WATER_HEATER_DOMAIN: WaterHeaterEntityFeature.ON_OFF,
}


class AbstractHoldService(AbstractSpookService):
    """Shared half of the actions that hold an entity on or off for a while.

    `automation.turn_on_for` and `automation.snooze`, for everything else
    that is plainly on or off: a light, a switch, a fan. Same register, same
    rules, so a restart, a hand on the switch or a device out of reach mean
    the same thing here as they do for an automation.

    Plain actions that find their own entities rather than entity actions,
    because the two in `homeassistant` cross domains, the way
    `homeassistant.turn_on` does. The moves themselves go through each
    domain's own action, which is where an entity action would have ended up
    anyway.

    The ones a domain has for itself, like `light.turn_on_for`, are plain
    actions too, for a reason of their own: the move is a `light.turn_on`.
    Called from inside a light entity action, it waits for the platform's
    parallel updates lock, which that entity action is holding, and never
    gets it.
    """

    domain = HOMEASSISTANT_DOMAIN
    schema = cv.make_entity_service_schema(
        {vol.Required(CONF_DURATION): a_stretch_of_time}
    )

    #: The state the entities are held in, the other one is where they go back.
    state: str

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Hold every entity the call is aimed at, each on its own."""
        state = self._async_state_asked(call)

        if call.data.get(ATTR_ENTITY_ID) == ENTITY_MATCH_ALL:
            # `homeassistant.turn_on` does nothing with everything either.
            # Everything in the house off for an hour, automations included,
            # is not something to do because a selector said "all".
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_everything",
            )

        may_control = await self._async_permission_check(call)

        named, everything = self._async_targets(call)

        # An action a domain has for itself holds that domain alone. Named
        # from another, the call says so: a light group named in
        # `switch.turn_on_for` too, which is why this reads what was named
        # before the groups were opened up. An old-style group belongs to no
        # domain of its own, so it is not refused for that. Picked up through
        # an area or a group, another domain is passed over, so
        # `light.turn_on_for` on a room holds its lights, and the rest of the
        # room is none of its business: its permissions included.
        for entity_id in sorted(self._async_named_as_given(call)):
            if split_entity_id(entity_id)[0] == GROUP_DOMAIN:
                continue
            if not self._async_holds_domain_of(entity_id):
                raise ServiceValidationError(
                    translation_domain=SPOOK_DOMAIN,
                    translation_key="hold_other_domain",
                    translation_placeholders={
                        "entity_id": entity_id,
                        "domain": self.domain,
                    },
                )

        everything = {
            entity_id
            for entity_id in everything
            if self._async_holds_domain_of(entity_id)
        }

        # All of it checked before anything is touched, the way Home
        # Assistant does it for an entity action: an area with one light the
        # caller may not switch refuses the lot. Run one at a time, the ones
        # allowed would already be held by the time one that is not refused.
        if may_control is not None:
            for entity_id in sorted(everything):
                if not may_control(entity_id, POLICY_CONTROL):
                    raise Unauthorized(
                        context=call.context,
                        entity_id=entity_id,
                        permission=POLICY_CONTROL,
                    )

        # Named outright, it has to be holdable, or the call says why. Picked
        # up through an area, a device, a floor, a label or a group, it is
        # passed over: an area holds a thermostat and a motion sensor next to
        # its lights, and refusing the room for those makes the action useless
        # for rooms. `homeassistant.turn_on` draws the line in the same place.
        for entity_id in sorted(named):
            if (refusal := self._async_why_not_holdable(entity_id, state)) is not None:
                raise refusal

        holding = sorted(
            entity_id
            for entity_id in everything
            if self._async_why_not_holdable(entity_id, state) is None
        )

        timed_states = async_get_timed_states(self.hass)
        await asyncio.gather(
            *(
                timed_states.async_hold(
                    entity_id,
                    call.data[CONF_DURATION],
                    state,
                    # Carried through, so an automation watching this switch
                    # can still tell who asked for it. Spook's own context
                    # conditions read the person off exactly that.
                    context=call.context,
                )
                for entity_id in holding
            )
        )

    @callback
    def _async_state_asked(self, _call: ServiceCall) -> str:
        """Return the state the call holds its entities in.

        The same for every call, except where the call names it, like the
        mode in `climate.set_hvac_mode_for`.
        """
        return self.state

    @callback
    def _async_holds_domain_of(self, entity_id: str) -> bool:
        """Return whether this action holds entities of that one's domain.

        The two in `homeassistant` hold any domain. One a domain has for
        itself holds that one only.
        """
        return self.domain in (HOMEASSISTANT_DOMAIN, split_entity_id(entity_id)[0])

    @callback
    def _async_named_as_given(self, call: ServiceCall) -> set[str]:
        """Return the entities named outright, groups not opened up.

        Less what was left out, through a group helper too: one excluded is
        not named, so it is no reason to refuse the call either.
        """
        referenced = async_extract_referenced_entity_ids(
            self.hass, TargetSelection(call.data), expand_group=False
        )
        return referenced.referenced - self._async_excluded(call)

    @callback
    def _async_excluded(self, call: ServiceCall) -> set[str]:
        """Return everything the call leaves out, its groups opened up.

        Home Assistant takes the excluded ones out before the groups are
        opened up, so a member left out on purpose would be back in through
        its group. A group left out is its members left out, the same way it
        is its members held when it is not.
        """
        excluded = async_extract_excluded_entity_ids(call)
        plain, members = self._async_split_group_helpers(excluded)
        return excluded | plain | members

    @callback
    def _async_targets(self, call: ServiceCall) -> tuple[set[str], set[str]]:
        """Return the entities named outright, and everything the call is aimed at.

        Groups are opened up here rather than by Home Assistant, which would
        count the members of an old-style group as named, and refuse the
        whole call for one of them that is out of reach. Opened up here, an
        old-style group and a group helper go the same way.
        """
        referenced = async_extract_referenced_entity_ids(
            self.hass, TargetSelection(call.data), expand_group=False
        )
        named, members = self._async_split_group_helpers(referenced.referenced)
        indirect, indirect_members = self._async_split_group_helpers(
            referenced.indirectly_referenced
        )

        excluded = self._async_excluded(call)

        # And one named outright stays named, also when a group it is in was
        # named next to it.
        named -= excluded
        picked_up = (members | indirect | indirect_members) - named - excluded

        return named, named | picked_up

    @callback
    def _async_split_group_helpers(
        self, entity_ids: set[str]
    ) -> tuple[set[str], set[str]]:
        """Return the entities that are not group helpers, and the helpers' members.

        Home Assistant would hand an old-style group over as its members, and
        leaves a group helper, like a light group, as one entity. Held as one,
        a light group with one lamp on and one off goes back to on as a whole,
        and the lamp that was off comes on with it. Held member by member,
        each goes back to where it was, and the one already off is left alone.

        A group is anything the group integration set up: an old-style group,
        or a helper from the interface or from YAML, with or without a unique
        ID. Its members are picked up rather than named: the group was named,
        not them, so one that cannot be held is passed over.
        """
        # An old-style group lives in the group domain, and is told apart by
        # that, the way Home Assistant does. A helper lives in the domain of
        # what it groups, and only the group integration knows it set it up.
        group_helpers = {
            entity_id
            for platform in async_get_platforms(self.hass, GROUP_DOMAIN)
            for entity_id in platform.entities
        }
        plain: set[str] = set()
        members: set[str] = set()
        seen: set[str] = set()
        # Sorted, so the same call is worked out the same way every time.
        pending = sorted(entity_ids)

        while pending:
            entity_id = pending.pop()
            if entity_id in seen:
                continue
            seen.add(entity_id)

            state = self.hass.states.get(entity_id)
            group_members = (
                state.attributes.get(ATTR_ENTITY_ID) if state is not None else None
            )
            is_group = (
                entity_id in group_helpers
                or split_entity_id(entity_id)[0] == GROUP_DOMAIN
            )
            if is_group and isinstance(group_members, (list, tuple)):
                pending.extend(group_members)
                continue

            (plain if entity_id in entity_ids else members).add(entity_id)

        return plain, members

    @callback
    def _async_why_not_holdable(
        self,
        entity_id: str,
        _state: str,
    ) -> ServiceValidationError | None:
        """Return why an entity cannot be held in a state, or nothing when it can.

        It has to be switchable both ways, or there is no way back: its
        domain has to have both actions, and the entity has to support both
        where its domain asks that. And it has to be plainly on or off right
        now: a thermostat on `heat` or a player on `playing` turned off and
        back on comes back as whatever it decides, which is not putting it
        back. Which of the two it is held in makes no difference to that.
        """
        domain = split_entity_id(entity_id)[0]
        if domain == HOMEASSISTANT_DOMAIN or not (
            self.hass.services.has_service(domain, SERVICE_TURN_ON)
            and self.hass.services.has_service(domain, SERVICE_TURN_OFF)
        ):
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_cannot_switch",
                translation_placeholders={"entity_id": entity_id},
            )

        state = self.hass.states.get(entity_id)
        if state is None or state.state == STATE_UNAVAILABLE:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_unavailable",
                translation_placeholders={"entity_id": entity_id},
            )

        needed = SWITCHING_FEATURES.get(domain, 0)
        if (state.attributes.get(ATTR_SUPPORTED_FEATURES, 0) & needed) != needed:
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_cannot_switch",
                translation_placeholders={"entity_id": entity_id},
            )

        if state.state not in (STATE_ON, STATE_OFF):
            return ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="hold_not_on_or_off",
                translation_placeholders={
                    "entity_id": entity_id,
                    "state": state.state,
                },
            )

        return None

    async def _async_permission_check(
        self, call: ServiceCall
    ) -> Callable[[str, str], bool] | None:
        """Return the check for who called, or nothing when anything goes.

        What Home Assistant does for an entity action: an administrator, or
        an automation with nobody behind it, may control everything; anybody
        else what their rights allow.
        """
        if not call.context.user_id:
            return None

        user = await self.hass.auth.async_get_user(call.context.user_id)
        if user is None:
            raise UnknownUser(context=call.context)
        if user.is_admin:
            return None
        return user.permissions.check_entity
