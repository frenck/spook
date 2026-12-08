"""Spook - Your homie. Human-friendly detail for unknown entity references.

Turns a flat list of unknown entity IDs into a bulleted description that,
where possible, explains why an entity is unknown: it was deleted (with
when and by which integration), it was renamed (to what, and when), or a
similarly named entity exists that was likely the intended target. Purely
cosmetic; it never changes which entities are reported.
"""

from __future__ import annotations

import difflib
from typing import TYPE_CHECKING, Any

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er

from .entity_filtering import (
    async_get_all_entity_ids_by_domain,
    async_get_rename_suggestion_cache,
    is_not_an_entity_id,
)
from .entity_renames import async_get_entity_renames
from .removal_evidence import (
    async_deleted_entry,
    async_removed_on_purpose,
    is_registry_id_shaped,
)

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable

    from homeassistant.core import HomeAssistant

# Only suggest a rename when the names are quite close, to avoid pointing
# at an unrelated entity.
_RENAME_SIMILARITY_CUTOFF = 0.8


async def async_describe_unknown_entities(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    *,
    note: str | None = None,
    referenced_by: Collection[str] = (),
) -> str:
    """Return a bulleted, enriched description of unknown entity IDs.

    A ``note`` is appended to every line, to qualify a group of entity IDs
    that share something worth saying once per entry.

    ``referenced_by`` holds the entity IDs of whatever references these,
    which are never suggested: a template sensor told it meant itself is
    no help. #1967.

    The rename suggestions are worked out in a thread first. Every repair
    describing what it found called the inline version, and each of those
    was its own chance to keep Home Assistant busy for seconds. A repair
    that already did that for its whole round finds them all in the cache,
    and this goes nowhere.
    """
    entity_ids = list(entity_ids)
    await async_warm_rename_suggestions(hass, entity_ids)
    return async_describe_warmed_unknown_entities(
        hass, entity_ids, note=note, referenced_by=referenced_by
    )


def async_describe_warmed_unknown_entities(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
    *,
    note: str | None = None,
    referenced_by: Collection[str] = (),
) -> str:
    """Describe unknown entity IDs whose suggestions were worked out already.

    For a caller that warmed the whole round at once with
    `async_warm_rename_suggestions`. Anything it missed is compared right
    here on the event loop, which is the stall the warming exists to avoid.
    """
    known_by_domain = async_get_all_entity_ids_by_domain(hass)
    suggestions = async_get_rename_suggestion_cache(hass)
    # Parenthesized, like the deleted-on and did-you-mean details below.
    suffix = f" ({note})" if note else ""

    return "\n".join(
        f"- `{entity_id}`"
        + _detail(
            hass,
            entity_id,
            known_by_domain,
            suggestions,
            referenced_by,
        )
        + suffix
        for entity_id in entity_ids
    )


@callback
def async_is_said_to_be_no_entity_id(hass: HomeAssistant, value: str) -> bool:
    """Return whether an issue lists this as something that is no entity ID.

    An entity registry ID no entry has is an entity reference all the same,
    only written the other way. It is described with the entities that do not
    exist, so a deleted one can say what it was. One that resolves is only
    ever reported where Home Assistant takes no registry ID at all.
    """
    if is_registry_id_shaped(value):
        return er.async_get(hass).entities.get_entry(value) is not None
    return is_not_an_entity_id(value)


def _detail(
    hass: HomeAssistant,
    entity_id: str,
    known_by_domain: dict[str, list[str]],
    suggestions: dict[str, str | None],
    referenced_by: Collection[str],
) -> str:
    """Return the trailing detail for a single unknown entity ID.

    Saying "deleted" is what a fix flow promises to act on, so it says so
    exactly when there is proof of it, asked the way the fix asks.
    """
    if is_registry_id_shaped(entity_id):
        return _registry_id_detail(hass, entity_id)

    if (deleted := async_deleted_entry(hass, entity_id)) is not None:
        when = deleted.modified_at.date().isoformat()
        return f" (deleted on {when}, was provided by `{deleted.platform}`)"

    # Spook saw this one being renamed, which beats any guess at what it
    # was meant to be.
    if (
        rename := async_get_entity_renames(hass).async_renamed_to(entity_id)
    ) is not None:
        when = rename.renamed_at.date().isoformat()
        return f" (renamed to `{rename.entity_id}` on {when})"

    # The suggestion is shared by every repair, so it is only here, where it
    # is known who references the entity, that pointing at itself shows.
    match = _rename_suggestion(entity_id, known_by_domain, suggestions)
    if match is None or match in referenced_by:
        return ""

    return f" (did you mean `{match}`?)"


def _registry_id_detail(hass: HomeAssistant, registry_id: str) -> str:
    """Return the trailing detail for an entity registry ID that is unknown.

    Nobody recognizes an entity by its registry ID, so the entity ID it was
    is named as well, while Home Assistant still remembers it.
    """
    if (deleted := async_deleted_entry(hass, registry_id)) is not None:
        when = deleted.modified_at.date().isoformat()
        return (
            f" (deleted on {when}, was `{deleted.entity_id}`, "
            f"provided by `{deleted.platform}`)"
        )

    if async_removed_on_purpose(hass, [registry_id]):
        return " (deleted)"

    return ""


def async_explain_warmed_unknown_entity(
    hass: HomeAssistant,
    entity_id: str,
    *,
    referenced_by: Collection[str] = (),
) -> dict[str, Any]:
    """Return what is known of one unknown entity ID, as data.

    The same findings `_detail` writes into a sentence, for a reader that
    is not a person: whether it was deleted or renamed, and what it was
    likely meant to be, with why. Its suggestion should be warmed already,
    like for the sentence.
    """
    explained: dict[str, Any] = {"reference": entity_id}

    if async_is_said_to_be_no_entity_id(hass, entity_id):
        explained["status"] = "not_an_entity_id"
        return explained

    if is_registry_id_shaped(entity_id):
        if (deleted := async_deleted_entry(hass, entity_id)) is not None:
            explained.update(
                status="deleted",
                deleted_on=deleted.modified_at.date().isoformat(),
                was=deleted.entity_id,
                provided_by=deleted.platform,
            )
        elif async_removed_on_purpose(hass, [entity_id]):
            explained["status"] = "deleted"
        else:
            explained["status"] = "unknown"
        explained["candidates"] = []
        return explained

    if (deleted := async_deleted_entry(hass, entity_id)) is not None:
        explained.update(
            status="deleted",
            deleted_on=deleted.modified_at.date().isoformat(),
            provided_by=deleted.platform,
            candidates=[],
        )
        return explained

    if (
        rename := async_get_entity_renames(hass).async_renamed_to(entity_id)
    ) is not None:
        explained.update(
            status="renamed",
            candidates=[
                {
                    "entity_id": rename.entity_id,
                    "reason": "renamed",
                    "renamed_on": rename.renamed_at.date().isoformat(),
                }
            ],
        )
        return explained

    explained["status"] = "unknown"
    match = _rename_suggestion(
        entity_id,
        async_get_all_entity_ids_by_domain(hass),
        async_get_rename_suggestion_cache(hass),
    )
    if match is None or match in referenced_by:
        explained["candidates"] = []
        return explained

    explained["candidates"] = [
        {
            "entity_id": match,
            "reason": (
                "same_id_other_case" if match == entity_id.lower() else "similar_name"
            ),
            "similarity": similarity(entity_id, match),
        }
    ]
    return explained


def _rename_suggestion(
    entity_id: str,
    known_by_domain: dict[str, list[str]],
    suggestions: dict[str, str | None],
) -> str | None:
    """Return a similarly named known entity ID, if one is close enough.

    Only entities in the same domain are considered. A rename that crossed
    domains is not a rename, and comparing against every entity in the
    instance is what made this expensive.
    """
    if entity_id in suggestions:
        return suggestions[entity_id]

    suggestions[entity_id] = _closest_known_entity_id(entity_id, known_by_domain)

    return suggestions[entity_id]


def _closest_known_entity_id(
    entity_id: str,
    known_by_domain: dict[str, list[str]],
) -> str | None:
    """Return the known entity ID most like this one, if any is close enough."""
    lower_cased = entity_id.lower()
    known = known_by_domain.get(lower_cased.split(".", 1)[0], ())

    # Written with capitals, like `light.KITCHEN`. Entity IDs are all lower
    # case, so the one it was meant to be is plain to see, however far the
    # fuzzy comparison below would put it.
    if lower_cased != entity_id and lower_cased in known:
        return lower_cased

    # Compared without the domain. Every candidate shares it, and comparing
    # it as well gave each one a head start: `binary_sensor.front_door`
    # came out at 0.81 against `binary_sensor.back_door`, past the cutoff,
    # for two different doors.
    domain = lower_cased.partition(".")[0]
    object_id = entity_id.partition(".")[2]
    matches = difflib.get_close_matches(
        object_id,
        [known_id.partition(".")[2] for known_id in known],
        n=max(len(known), 1),
        cutoff=_RENAME_SIMILARITY_CUTOFF,
    )
    return next(
        (
            f"{domain}.{match}"
            for match in matches
            if not _another_of_the_same_device(object_id, match)
        ),
        None,
    )


def _another_of_the_same_device(object_id: str, match: str) -> bool:
    """Return whether a match only shares the name of a device, not the entity.

    The entities of one device share its name, often with a serial number:
    `shelly1lg3_28372f3e1950_input_1` and `shelly1lg3_28372f3e1950_cloud`
    are alike for most of their length, and two different things. So the
    words they share at the start are set aside, and what is left has to be
    alike too. Unless one of them ends there, or one rest starts the other,
    like `temp` and `temperature`: that is the same thing, named longer.
    """
    words, other_words = object_id.split("_"), match.split("_")
    shared = 0
    while (
        shared < min(len(words), len(other_words))
        and words[shared] == other_words[shared]
    ):
        shared += 1

    rest, other_rest = "_".join(words[shared:]), "_".join(other_words[shared:])
    if not shared or not rest or not other_rest:
        return False
    if rest.startswith(other_rest) or other_rest.startswith(rest):
        return False
    return (
        difflib.SequenceMatcher(None, other_rest, rest).ratio()
        < _RENAME_SIMILARITY_CUTOFF
    )


def similarity(entity_id: str, suggestion: str) -> float:
    """Return how alike two entity IDs of a domain are, from 0 to 1.

    The same measure the suggestion is picked by, rounded for a reader.
    SequenceMatcher is not symmetric: `get_close_matches` compares each
    candidate against the missing one, so this does too.
    """
    return round(
        difflib.SequenceMatcher(
            None, suggestion.partition(".")[2], entity_id.partition(".")[2]
        ).ratio(),
        2,
    )


def _work_out_suggestions(
    entity_ids: list[str],
    known_by_domain: dict[str, list[str]],
) -> dict[str, str | None]:
    """Work out a suggestion for each entity ID. Runs in an executor thread."""
    return {
        entity_id: _closest_known_entity_id(entity_id, known_by_domain)
        for entity_id in entity_ids
    }


async def async_warm_rename_suggestions(
    hass: HomeAssistant,
    entity_ids: Iterable[str],
) -> None:
    """Work out the rename suggestions for these entity IDs ahead of time.

    Every suggestion is a fuzzy comparison against every entity in its domain,
    and a house with a lot of broken references has a lot of them to do. Left
    where it used to be, inline in building one issue description after
    another, that is tens of seconds during which Home Assistant does nothing
    else at all, and a repair inspection is not worth an unresponsive house.
    So it goes to a thread, in one hop for the whole round. #1667.

    Only the comparing moves. What comes back is the same answer the inline
    version gave, and anything still missing from the cache afterwards is
    worked out where it always was, on the event loop. Which is the one
    outcome worth avoiding, so nothing here returns without filling the cache.
    """
    suggestions = async_get_rename_suggestion_cache(hass)

    # Deleted and renamed entities never reach the comparison: Spook has
    # something better to say about those, and says it instead. Asked the way
    # the description asks, so that the two agree on which ones those are: one
    # Home Assistant has forgotten deleting gets a suggestion, and needs it
    # worked out here.
    renames = async_get_entity_renames(hass)
    missing = [
        entity_id
        for entity_id in entity_ids
        if entity_id not in suggestions
        and not is_registry_id_shaped(entity_id)
        and async_deleted_entry(hass, entity_id) is None
        and renames.async_renamed_to(entity_id) is None
    ]
    if not missing:
        return

    # Handed to the thread as it is. The cache rebuilds this rather than
    # changing it in place, so the thread keeps reading the version it was
    # given even if the house replaces it mid-round.
    known_by_domain = async_get_all_entity_ids_by_domain(hass)

    worked_out = await hass.async_add_executor_job(
        _work_out_suggestions, missing, known_by_domain
    )

    # Written into whatever cache is there now, which may not be the one these
    # were worked out against: an entity registering during those seconds
    # throws the old one away. They go in anyway. A suggestion made against a
    # house half a minute out of date is the same cosmetic staleness this
    # already accepts for entities that never reach the registry, and the
    # alternative is leaving the cache empty for the caller that is about to
    # describe these, which sends every one of them through the comparison
    # again on the event loop. That is the stall, not the stale sentence.
    async_get_rename_suggestion_cache(hass).update(worked_out)
