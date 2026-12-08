"""Spook - Your homie. Telling an empty area, floor or label from a used one."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from homeassistant.components.automation import DOMAIN as AUTOMATION_DOMAIN
from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN
from homeassistant.components.vacuum import DOMAIN as VACUUM_DOMAIN
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)

from .reference_extraction import async_collect_mentioned_strings, async_referencing

if TYPE_CHECKING:
    from collections.abc import Callable, Container, Sequence

    from homeassistant.core import HomeAssistant

    from .reference_extraction import CoreReferenceKind
    from .usage_finding import ReferenceType

# In one place because two things ask it and they must not drift: the repair
# that offers to remove one, and the fix that does. The fix asks again right
# before it deletes anything, because an issue can sit there for days and
# something may have moved in since.
#
# `mentioned` is every string named somewhere in an automation or script
# without being a target of it. That is not proof of use: it takes every
# string it finds, and a coincidence counts the same as a reference. It is
# enough to stop offering to delete something, which is all this decides.
#
# The same goes for what is read from further away: the template helpers, the
# template entities from YAML, the dashboards, and what any template looks up
# by name or alias. A name that two of them share keeps both. That reading
# costs more than the rest together, so it only happens when the rest leaves
# something unused, once for all of those, and with the readers that find
# where something is used (`usage_finding`), so the two cannot drift either.
# The three repairs share one reading while it still holds. The fix never
# does: it reads anew, right before it deletes.

# How many are looked at before the event loop gets a turn. The same as the
# repairs use (`repairs.INSPECTION_YIELD_INTERVAL`), which cannot be imported
# from here: the repairs import this.
_YIELD_INTERVAL = 50


def _targeted_by_automation_or_script(
    hass: HomeAssistant, kind: CoreReferenceKind, reference: str
) -> bool:
    """Return whether Home Assistant says an automation or script targets this.

    Asked one automation or script at a time, rather than through
    `automations_with_area` and its siblings. Those give up on the first
    automation Home Assistant cannot read. What that one names as a plain
    string is still in `mentioned`, so it keeps this in use either way.
    """
    return any(
        async_referencing(hass, domain, kind, reference)
        for domain in (AUTOMATION_DOMAIN, SCRIPT_DOMAIN)
    )


def _vacuum_cleans_area(hass: HomeAssistant, area_id: str) -> bool:
    """Return whether a vacuum has rooms of its own mapped to this area.

    That mapping is made by hand, and it is how cleaning an area by name
    works, from an action or by voice. An area that only a vacuum knows is
    still a room someone asks to have cleaned.
    """
    return any(
        area_id in (entry.options.get(VACUUM_DOMAIN, {}).get("area_mapping") or {})
        for entry in er.async_get(hass).entities.values()
    )


# Spook's count helper counts what its target selects. Its keys are core's
# target keys; the helper's own module is not imported, sub-integrations keep
# to themselves.
_COUNT_DOMAIN = "spook_count"
_COUNT_TARGET = "target"
_COUNT_EXCLUDE = "exclude"


def _targeted_by_count(hass: HomeAssistant, key: str, item_id: str) -> bool:
    """Return whether a count helper selects this, to count or to leave out.

    An empty label a count is set to follow is a label waiting for its first
    window. Deleting it would leave the count pointing at nothing.
    """
    for entry in hass.config_entries.async_entries(_COUNT_DOMAIN):
        target = entry.options.get(_COUNT_TARGET) or {}
        for selection in (target, target.get(_COUNT_EXCLUDE) or {}):
            ids = selection.get(key) or ()
            if item_id == ids or (not isinstance(ids, str) and item_id in ids):
                return True
    return False


def async_area_in_use(
    hass: HomeAssistant,
    area_id: str,
    mentioned: Container[str],
) -> bool:
    """Return whether anything lives in, targets, names or cleans this area.

    Only what is cheap to ask. See `async_unused_areas` for the rest.
    """
    return bool(
        dr.async_entries_for_area(dr.async_get(hass), area_id)
        or er.async_entries_for_area(er.async_get(hass), area_id)
        or _targeted_by_automation_or_script(hass, "areas", area_id)
        or area_id in mentioned
        or _vacuum_cleans_area(hass, area_id)
        or _targeted_by_count(hass, "area_id", area_id)
    )


def async_floor_in_use(
    hass: HomeAssistant,
    floor_id: str,
    mentioned: Container[str],
) -> bool:
    """Return whether any area is on, or anything targets or names, this floor.

    Only what is cheap to ask. See `async_empty_floors` for the rest.
    """
    return bool(
        ar.async_entries_for_floor(ar.async_get(hass), floor_id)
        or _targeted_by_automation_or_script(hass, "floors", floor_id)
        or floor_id in mentioned
        or _targeted_by_count(hass, "floor_id", floor_id)
    )


def async_label_in_use(
    hass: HomeAssistant,
    label_id: str,
    mentioned: Container[str],
) -> bool:
    """Return whether anything carries, targets or names this label.

    Only what is cheap to ask. See `async_unused_labels` for the rest.
    """
    return bool(
        er.async_entries_for_label(er.async_get(hass), label_id)
        or dr.async_entries_for_label(dr.async_get(hass), label_id)
        or ar.async_entries_for_label(ar.async_get(hass), label_id)
        or _targeted_by_automation_or_script(hass, "labels", label_id)
        or label_id in mentioned
        or _targeted_by_count(hass, "label_id", label_id)
    )


# How each is asked about cheaply, and where its ID is.
_IN_USE: dict[ReferenceType, Callable[[HomeAssistant, str, Container[str]], bool]] = {
    "area": async_area_in_use,
    "floor": async_floor_in_use,
    "label": async_label_in_use,
}
_ID: dict[ReferenceType, str] = {"area": "id", "floor": "floor_id", "label": "label_id"}


def _as_it_is_now(
    hass: HomeAssistant, kind: ReferenceType, reference: str
) -> ar.AreaEntry | fr.FloorEntry | lr.LabelEntry | None:
    """Return an area, floor or label as the registry holds it now.

    A registry hands out a new entry for every change, so one taken before a
    wait still has the name it had then.
    """
    if kind == "area":
        return ar.async_get(hass).async_get_area(reference)
    if kind == "floor":
        return fr.async_get(hass).async_get_floor(reference)
    return lr.async_get(hass).async_get_label(reference)


async def _async_not_used[Entry: (ar.AreaEntry, fr.FloorEntry, lr.LabelEntry)](
    hass: HomeAssistant,
    kind: ReferenceType,
    entries: Sequence[Entry],
    *,
    shared: bool,
) -> list[Entry]:
    """Return the ones of these that nothing uses, cheap questions first.

    Most of them are in use for a plain reason: a device in the area, an
    entity carrying the label. Only when that leaves any unused, everything
    else is read, once for all of them. With `shared`, once for all three
    repairs, see `usage_finding.async_registry_names_everywhere`.

    Raises `CouldNotLook` when a dashboard could not be read and something
    would be said to be unused: that dashboard may well use it.
    """
    mentioned = async_collect_mentioned_strings(hass)
    in_use = _IN_USE[kind]
    id_attribute = _ID[kind]

    left: list[Entry] = []
    for index, entry in enumerate(entries):
        if index and index % _YIELD_INTERVAL == 0:
            await asyncio.sleep(0)
        if not in_use(hass, getattr(entry, id_attribute), mentioned):
            left.append(entry)

    if not left:
        return left

    # Imported here: what reads every place something is used reads the
    # automations the way their repairs do, and those import the repairs,
    # which import this.
    # pylint: disable-next=import-outside-toplevel
    from .usage_finding import (  # noqa: PLC0415
        async_registry_names_everywhere,
        normalized_names_of,
    )

    named = await async_registry_names_everywhere(hass, kind, shared=shared)

    # Renamed while that was read, or given an alias, it may now go by a name
    # a template uses. And one removed meanwhile is nothing to report.
    unused = [
        entry
        for entry in left
        if (now := _as_it_is_now(hass, kind, getattr(entry, id_attribute))) is not None
        and not named.names(getattr(entry, id_attribute), normalized_names_of(now))
    ]

    # The event loop moved on while that was read: a device may have moved
    # into the area, or a label been put on something. For the fix, about to
    # delete, the cheap questions are asked once more, with nothing in
    # between that hands the loop a turn. A repair needs no such thing: what
    # changed meanwhile asks it for another look anyway.
    if not shared:
        mentioned = async_collect_mentioned_strings(hass)
        unused = [
            entry
            for entry in unused
            if not in_use(hass, getattr(entry, id_attribute), mentioned)
        ]

    if unused:
        named.raise_if_incomplete()

    return unused


async def async_unused_areas(
    hass: HomeAssistant, areas: Sequence[ar.AreaEntry], *, shared: bool = False
) -> list[ar.AreaEntry]:
    """Return the areas of these that nothing lives in, targets, names or cleans.

    Named counts anywhere: an automation, a script, a template helper, a
    template entity from YAML or a dashboard, by its ID, or in a template by
    its name or an alias.

    `shared` is for the repair, which may use what another of the three just
    read. Never for the fix: that reads anew, right before it deletes.
    """
    return await _async_not_used(hass, "area", areas, shared=shared)


async def async_empty_floors(
    hass: HomeAssistant, floors: Sequence[fr.FloorEntry], *, shared: bool = False
) -> list[fr.FloorEntry]:
    """Return the floors of these that no area is on, and nothing targets or names.

    Named counts in the same places as for an area, see `async_unused_areas`.
    """
    return await _async_not_used(hass, "floor", floors, shared=shared)


async def async_unused_labels(
    hass: HomeAssistant, labels: Sequence[lr.LabelEntry], *, shared: bool = False
) -> list[lr.LabelEntry]:
    """Return the labels of these that nothing carries, targets or names.

    Named counts in the same places as for an area, see `async_unused_areas`.
    A label has no aliases, only a name.
    """
    return await _async_not_used(hass, "label", labels, shared=shared)
