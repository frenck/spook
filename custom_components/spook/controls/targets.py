"""Spook - Your homie. Working out what an action call is aimed at."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.auth.permissions.const import POLICY_CONTROL, POLICY_READ
from homeassistant.components.group import DOMAIN as GROUP_DOMAIN
from homeassistant.const import ATTR_ENTITY_ID
from homeassistant.core import callback, split_entity_id
from homeassistant.exceptions import Unauthorized, UnknownUser
from homeassistant.helpers.entity_platform import async_get_platforms
from homeassistant.helpers.target import (
    TargetSelection,
    async_extract_referenced_entity_ids,
)

from ..base.core_compat import async_extract_excluded_entity_ids

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from homeassistant.core import HomeAssistant, ServiceCall


@callback
def async_named_as_given(hass: HomeAssistant, call: ServiceCall) -> set[str]:
    """Return the entities named outright, groups not opened up.

    Less what was left out, through a group helper too: one excluded is
    not named, so it is no reason to refuse the call either.
    """
    referenced = async_extract_referenced_entity_ids(
        hass, TargetSelection(call.data), expand_group=False
    )
    return referenced.referenced - async_excluded(hass, call)


@callback
def async_excluded(hass: HomeAssistant, call: ServiceCall) -> set[str]:
    """Return everything the call leaves out, its groups opened up.

    Home Assistant takes the excluded ones out before the groups are
    opened up, so a member left out on purpose would be back in through
    its group. A group left out is its members left out, the same way it
    is its members taken along when it is not.
    """
    excluded = async_extract_excluded_entity_ids(call)
    plain, members = async_split_group_helpers(hass, excluded)
    return excluded | plain | members


@callback
def async_targets(
    hass: HomeAssistant, call: ServiceCall, *, primary_entities_only: bool = True
) -> tuple[set[str], set[str]]:
    """Return the entities named outright, and everything the call is aimed at.

    Groups are opened up here rather than by Home Assistant, which would
    count the members of an old-style group as named, and refuse the
    whole call for one of them that is out of reach. Opened up here, an
    old-style group and a group helper go the same way.

    An area, a device or a floor brings only its primary entities along,
    as it does for any action of Home Assistant. Not its configuration and
    diagnostic entities, unless asked for: an update entity is one of
    those, and would never be picked up by the device it updates.
    """
    referenced = async_extract_referenced_entity_ids(
        hass,
        TargetSelection(call.data),
        expand_group=False,
        primary_entities_only=primary_entities_only,
    )
    named, members = async_split_group_helpers(hass, referenced.referenced)
    indirect, indirect_members = async_split_group_helpers(
        hass, referenced.indirectly_referenced
    )

    excluded = async_excluded(hass, call)

    # And one named outright stays named, also when a group it is in was
    # named next to it.
    named -= excluded
    picked_up = (members | indirect | indirect_members) - named - excluded

    return named, named | picked_up


@callback
def async_split_group_helpers(
    hass: HomeAssistant, entity_ids: set[str]
) -> tuple[set[str], set[str]]:
    """Return the entities that are not group helpers, and the helpers' members.

    Home Assistant would hand an old-style group over as its members, and
    leaves a group helper, like a light group, as one entity. Taken as one,
    a light group with one lamp on and one off goes back to on as a whole,
    and the lamp that was off comes on with it. Taken member by member,
    each goes back to where it was, and the one already off is left alone.

    A group is anything the group integration set up: an old-style group,
    or a helper from the interface or from YAML, with or without a unique
    ID. Its members are picked up rather than named: the group was named,
    not them, so one that cannot be taken along is passed over.
    """
    # An old-style group lives in the group domain, and is told apart by
    # that, the way Home Assistant does. A helper lives in the domain of
    # what it groups, and only the group integration knows it set it up.
    group_helpers = {
        entity_id
        for platform in async_get_platforms(hass, GROUP_DOMAIN)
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

        state = hass.states.get(entity_id)
        group_members = (
            state.attributes.get(ATTR_ENTITY_ID) if state is not None else None
        )
        is_group = (
            entity_id in group_helpers or split_entity_id(entity_id)[0] == GROUP_DOMAIN
        )
        if is_group and isinstance(group_members, (list, tuple)):
            pending.extend(group_members)
            continue

        (plain if entity_id in entity_ids else members).add(entity_id)

    return plain, members


async def async_permission_check(
    hass: HomeAssistant, call: ServiceCall
) -> Callable[[str, str], bool] | None:
    """Return the check for who called, or nothing when anything goes.

    What Home Assistant does for an entity action: an administrator, or
    an automation with nobody behind it, may control everything; anybody
    else what their rights allow.
    """
    if not call.context.user_id:
        return None

    user = await hass.auth.async_get_user(call.context.user_id)
    if user is None:
        raise UnknownUser(context=call.context)
    if user.is_admin:
        return None
    return user.permissions.check_entity


async def async_ensure_may_control(
    hass: HomeAssistant, call: ServiceCall, entity_ids: Iterable[str]
) -> None:
    """Refuse the call when who called may not control one of these entities.

    All of them checked before anything is touched, the way Home Assistant
    does it for an entity action. One at a time, the ones allowed would
    already have been dealt with by the time one that is not refused.
    """
    await _async_ensure_allowed(hass, call, entity_ids, POLICY_CONTROL)


async def async_ensure_may_read(
    hass: HomeAssistant, call: ServiceCall, entity_ids: Iterable[str]
) -> None:
    """Refuse the call when who called may not read one of these entities.

    For an action that tells about an entity, like its history: what Home
    Assistant's own history checks before it answers.
    """
    await _async_ensure_allowed(hass, call, entity_ids, POLICY_READ)


async def _async_ensure_allowed(
    hass: HomeAssistant, call: ServiceCall, entity_ids: Iterable[str], policy: str
) -> None:
    """Refuse the call when who called lacks the policy on one of these."""
    if (allowed := await async_permission_check(hass, call)) is None:
        return

    for entity_id in entity_ids:
        if not allowed(entity_id, policy):
            raise Unauthorized(
                context=call.context,
                entity_id=entity_id,
                permission=policy,
            )
