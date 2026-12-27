"""Spook - Your homie. Checking a draft for ghosts before it is saved.

Every unknown-reference repair waits for something to be saved, loaded and
then broken. This asks them the same question about something that is not
saved yet: the repairs themselves look at the draft, with the same readers
and the same idea of what exists. A second copy of that logic here would
drift from the repairs, and then a draft that passed would still get a repair
the moment it was saved.
"""

from __future__ import annotations

import asyncio
from copy import deepcopy
import json
from typing import TYPE_CHECKING, Any, Literal

import probatio

from homeassistant.components import automation, script
from homeassistant.const import CONF_ICON
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.script import Script

from ..base.configuration_cache import read_once, reading_for
from ..const import LOGGER
from ..dashboards.extraction import (
    cards_of_type,
    extract_actions_from_dashboard_node,
    extract_areas_from_dashboard_node,
    extract_devices_from_dashboard_node,
    extract_entities_from_dashboard_node,
    extract_markdown_areas_from_dashboard_node,
    extract_markdown_devices_from_dashboard_node,
    extract_markdown_devices_or_areas_from_dashboard_node,
    extract_markdown_entities_from_dashboard_node,
    extract_markdown_floors_from_dashboard_node,
    extract_markdown_floors_or_areas_from_dashboard_node,
    extract_markdown_labels_from_dashboard_node,
    extract_markdown_not_entity_ids_from_dashboard_node,
    extract_not_entity_ids_from_dashboard_node,
    extract_targeted_floors_from_dashboard_node,
    extract_targeted_labels_from_dashboard_node,
    is_view_node,
    views_and_strategy,
)
from ..ectoplasms.automation.repairs import (
    limited_template_functions as automation_limited_functions,
    never_true_templates as automation_templates,
    split_device_event_triggers as automation_split_event_triggers,
    split_device_references as automation_split_devices,
    state_compared_with_number as automation_states_compared,
    state_used_as_number as automation_states_as_numbers,
    unknown_area_references as automation_areas,
    unknown_attribute_references as automation_attributes,
    unknown_condition_references as automation_conditions,
    unknown_config_entry_references as automation_config_entries,
    unknown_device_references as automation_devices,
    unknown_entity_references as automation_entities,
    unknown_floor_references as automation_floors,
    unknown_icons as automation_icons,
    unknown_label_references as automation_labels,
    unknown_service_references as automation_services,
    unknown_state_references as automation_states,
    unknown_template_functions as automation_functions,
    unknown_template_variables as automation_variables,
    unknown_trigger_id_references as automation_trigger_ids,
    unknown_trigger_references as automation_triggers,
    unknown_user_references as automation_users,
    wrong_domain_targets as automation_wrong_domains,
)
from ..ectoplasms.lovelace.entity_names import async_check_dashboard_draft
from ..ectoplasms.lovelace.repairs.unknown_device_references import (
    async_unknown_dashboard_device_ids,
)
from ..ectoplasms.script.repairs import (
    limited_template_functions as script_limited_functions,
    never_true_templates as script_templates,
    split_device_references as script_split_devices,
    state_compared_with_number as script_states_compared,
    state_used_as_number as script_states_as_numbers,
    unknown_area_references as script_areas,
    unknown_attribute_references as script_attributes,
    unknown_condition_references as script_conditions,
    unknown_config_entry_references as script_config_entries,
    unknown_device_references as script_devices,
    unknown_entity_references as script_entities,
    unknown_floor_references as script_floors,
    unknown_icons as script_icons,
    unknown_label_references as script_labels,
    unknown_service_references as script_services,
    unknown_state_references as script_states,
    unknown_template_functions as script_functions,
    unknown_trigger_references as script_triggers,
    unknown_user_references as script_users,
    wrong_domain_targets as script_wrong_domains,
)
from ..frontend.sidebar_tools import check_icon
from ..references.action_extraction import ActionDescriptionsUnavailableError
from ..references.entity_filtering import (
    async_filter_known_area_ids,
    async_filter_known_device_ids,
    async_filter_known_entity_ids,
    async_filter_known_floor_ids,
    async_filter_known_label_ids,
    async_filter_known_services,
    async_get_all_area_ids,
    async_get_all_entity_ids,
    async_get_deleted_entities,
    async_get_rename_suggestion_cache,
    async_miscased_entity_ids,
    async_template_areas_not_found,
    async_template_floors_not_found,
    async_template_floors_or_areas_not_found,
    async_template_labels_not_found,
)
from ..references.entity_renames import async_get_entity_renames
from ..references.entity_suggestions import (
    async_is_said_to_be_no_entity_id,
    async_warm_rename_suggestions,
)
from ..references.extraction import without_never_rendered
from ..references.users import (
    async_get_user_ids,
    extract_user_ids_from_dashboard_node,
    extract_user_ids_from_view,
)
from ..repairs import AbstractSpookUnknownEntityNamesRepair, CouldNotLook
from ..templates.formatting import FORMAT_TEMPLATE, format_template
from ..templates.reading import is_template_string, templates_in_configuration
from .config_views import async_validate_config, draft_key
from .guide import best_practices_for
from .lint_rules import Family, lint, lint_rows

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Mapping
    from types import ModuleType

    from homeassistant.core import HomeAssistant

    from ..repairs import AbstractSpookEntityComponentUnknownReferencesRepair

type DraftKind = Literal["automation", "script", "scene", "dashboard"]

DRAFT_KINDS: tuple[DraftKind, ...] = ("automation", "script", "scene", "dashboard")

# The repairs that read an automation or a script, and nothing else. Listed
# rather than discovered: a new repair that cannot take a draft would
# otherwise be handed one, and find out in front of somebody. A test holds
# this list to the repairs on disk, so a new one cannot be forgotten here.
DRAFT_REPAIRS: dict[str, tuple[ModuleType, ...]] = {
    automation.DOMAIN: (
        automation_areas,
        automation_attributes,
        automation_conditions,
        automation_config_entries,
        automation_devices,
        automation_entities,
        automation_floors,
        automation_functions,
        automation_icons,
        automation_labels,
        automation_limited_functions,
        automation_services,
        automation_split_devices,
        automation_split_event_triggers,
        automation_states_compared,
        automation_states_as_numbers,
        automation_states,
        automation_templates,
        automation_trigger_ids,
        automation_triggers,
        automation_users,
        automation_variables,
        automation_wrong_domains,
    ),
    script.DOMAIN: (
        script_areas,
        script_attributes,
        script_conditions,
        script_config_entries,
        script_devices,
        script_entities,
        script_floors,
        script_functions,
        script_icons,
        script_labels,
        script_limited_functions,
        script_services,
        script_split_devices,
        script_states_compared,
        script_states_as_numbers,
        script_states,
        script_templates,
        script_triggers,
        script_users,
        script_wrong_domains,
    ),
}


# The repairs that say a reference written in an automation or a script
# leads nowhere: what the code editor marks where it is written. Not the
# ones about what an action, a trigger or a template does: those say more
# than where a reference is.
REFERENCE_REPAIRS: dict[str, tuple[ModuleType, ...]] = {
    automation.DOMAIN: (
        automation_areas,
        automation_devices,
        automation_entities,
        automation_floors,
        automation_labels,
    ),
    script.DOMAIN: (
        script_areas,
        script_devices,
        script_entities,
        script_floors,
        script_labels,
    ),
}


class DraftError(Exception):
    """A draft that cannot be read as what it says it is."""


class _DraftEntity:
    """What the repairs read off an automation or script, made from a draft.

    The repairs take an entity, because that is what they find in a running
    house. A draft has none, so this stands in for it with the parts they
    read: the configuration as written, and Home Assistant's own script for
    what Home Assistant itself would say the steps reference.
    """

    # The same for every draft: never saved, so no ID yet, and nothing off.
    unique_id = None
    is_on = True

    def __init__(
        self,
        hass: HomeAssistant,
        domain: str,
        config: dict[str, Any],
        blueprint: str | None = None,
        *,
        steps_must_validate: bool = True,
    ) -> None:
        """Build the stand-in, validating the steps the way Home Assistant does.

        Without `steps_must_validate`, steps that do not validate yet leave
        it without Home Assistant's script: then only what Spook's own
        readers find in the configuration counts, which is less, never more.
        """
        steps_key = "sequence" if domain == script.DOMAIN else "actions"
        steps = config.get(steps_key, config.get("action", []))

        loaded: Script | None = None
        try:
            sequence = cv.SCRIPT_SCHEMA(steps)
        except probatio.Invalid as err:
            if steps_must_validate:
                message = f"The steps of this {domain} do not validate: {err}"
                raise DraftError(message) from err
        else:
            # Not a top-level script, so Home Assistant does not count it
            # among the scripts to stop at shutdown. It never runs anyway.
            loaded = Script(hass, sequence, "draft", domain, top_level=False)

        self.raw_config = config
        self.entity_id = f"{domain}.draft"
        self.name = config.get("alias", "draft")

        # Made from a blueprint, the repairs leave out what it switches off
        # with a template, the way they judge one that is saved.
        self.referenced_blueprint = blueprint

        # Automations and scripts keep their script under different names.
        self.action_script = loaded
        self.script = loaded

    # Read when a repair asks, not copied in up front. Home Assistant raises
    # on some action data, and the repairs know how to carry on without it.
    # Copied here, the draft would fail before a single repair got to look.

    @property
    def referenced_areas(self) -> set[str]:
        """Return the areas Home Assistant says the steps reference."""
        return self._referenced("areas")

    @property
    def referenced_devices(self) -> set[str]:
        """Return the devices Home Assistant says the steps reference."""
        return self._referenced("devices")

    @property
    def referenced_entities(self) -> set[str]:
        """Return the entities Home Assistant says the steps reference."""
        return self._referenced("entities")

    @property
    def referenced_floors(self) -> set[str]:
        """Return the floors Home Assistant says the steps reference."""
        return self._referenced("floors")

    @property
    def referenced_labels(self) -> set[str]:
        """Return the labels Home Assistant says the steps reference."""
        return self._referenced("labels")

    def _referenced(self, kind: str) -> set[str]:
        """Return what Home Assistant says the steps reference, of one kind.

        The steps pass Home Assistant's schema, but the triggers a step
        waits for are only checked when the script loads, and a draft never
        does. Home Assistant reading one still being typed, like a trigger
        that is only text, raises: then the repairs go by what Spook's own
        readers find, the same as without a script.
        """
        if self.script is None:
            return set()
        try:
            return getattr(self.script, f"referenced_{kind}")
        except (AttributeError, KeyError, TypeError, ValueError) as err:
            LOGGER.debug(
                "Home Assistant could not list the %s of a draft: %s", kind, err
            )
            return set()


async def _async_check_with_repairs(
    hass: HomeAssistant, draft: _DraftEntity, repairs: tuple[ModuleType, ...]
) -> dict[str, list[str]]:
    """Return what these repairs find unknown in the draft."""
    unknown: dict[str, list[str]] = {}

    for module in repairs:
        # Each goes over the whole draft, and looks at the home as it is then.
        await asyncio.sleep(0)
        repair: AbstractSpookEntityComponentUnknownReferencesRepair = (
            module.SpookRepair(hass)
        )
        # The attribute and state repairs work out a whole round in one go,
        # from the entities a round goes by, and a draft is not one of them.
        #
        # What is read from the draft is kept with it, here and below, and
        # goes when it goes. Every check hands in a new one: kept anywhere
        # else, every check kept another draft for good.
        if isinstance(repair, AbstractSpookUnknownEntityNamesRepair):
            with reading_for(draft):
                found_names = await repair.async_check_draft(draft)
            if found_names:
                unknown[repair.reference_label] = found_names
            continue

        # The two hooks a repair runs on every entity in a round, in the
        # order it runs them. Protected, as they are not meant to be called
        # from outside a round; this is the one round that has no house.
        # Reading what every action takes can fail. That should cost this
        # one check only, not the rest of the draft.
        try:
            # pylint: disable-next=protected-access
            await repair._async_setup_inspection()  # noqa: SLF001
        except ActionDescriptionsUnavailableError as exc:
            LOGGER.debug("Skipped %s on a draft: %s", repair.repair, exc.__cause__)
            continue
        except CouldNotLook as reason:
            # What it judges by is not there, like the icons of a frontend
            # built for development. Nothing to say about the draft either.
            LOGGER.debug("Skipped %s on a draft: %s", repair.repair, reason)
            continue

        with reading_for(draft):
            # pylint: disable-next=protected-access
            found = await repair._async_compute_unknown_references(draft)  # noqa: SLF001

        # Like the repair says in its issue, something where an entity ID goes
        # that is no entity ID at all is said apart from an entity that does
        # not exist.
        if repair.references_are_entities:
            if not_entity_ids := {
                value
                for value in found
                if async_is_said_to_be_no_entity_id(hass, value)
            }:
                unknown["not_entity_ids"] = sorted(not_entity_ids)
            found -= not_entity_ids

        if found:
            unknown[repair.reference_label] = sorted(found)

    return unknown


def _check_scene(hass: HomeAssistant, config: dict[str, Any]) -> dict[str, list[str]]:
    """Return the entities a draft scene sets that do not exist.

    Asked the way the scene repair asks it, of the entities it sets.
    """
    entities = config.get("entities")
    if not isinstance(entities, dict):
        message = "A scene sets its entities under `entities`, as a mapping"
        raise DraftError(message)

    unknown = async_filter_known_entity_ids(
        hass, entity_ids=set(entities), known_entity_ids=async_get_all_entity_ids(hass)
    )
    return {"entities": sorted(unknown)} if unknown else {}


def _extract_draft_user_ids(config: dict[str, Any]) -> set[str]:
    """Return the user IDs a draft card, view or dashboard names.

    A view handed over on its own has its own `visible` too, which a card
    does not have and the dashboard reader only reads below `views`. Like
    the repair, a dashboard run by a strategy has no users of its own: the
    views left stored next to it are never shown. A card has a type and a
    dashboard does not, so a custom card with options of those names is
    still read as a card.
    """
    if "type" not in config and "views" in config and "strategy" in config:
        return set()

    if "views" not in config and is_view_node(config):
        return extract_user_ids_from_view(config)

    return extract_user_ids_from_dashboard_node(config)


def _extract_draft_markdown_lookups(
    config: dict[str, Any], extract: Callable[[Any], frozenset[str]]
) -> set[str]:
    """Return what a draft's markdown card templates look up, by one reader.

    For a whole dashboard, only from its views and strategy, like the repair:
    a card kept at the root for another card to fill in is not drawn there.
    A dashboard root has no `type`, so a card with options of those names,
    or a view, is read whole.
    """
    if "type" in config or ("views" not in config and "strategy" not in config):
        return set(extract(config))

    return set().union(*map(extract, views_and_strategy(config)))


def async_unknown_written_on_dashboard(
    hass: HomeAssistant, config: Any, written: Mapping[str, Iterable[str]]
) -> dict[str, set[str]]:
    """Return which references a dashboard writes out lead nowhere, by label.

    `written` holds what the walks of the dashboard repairs took from it,
    outside of templates: `entities`, `areas`, `devices`, `floors`, `labels`
    and `services`. Each is judged the way its repair judges it: an entity
    a card names with capitals is reported as written, and the ID a split
    device had only where the browser looks it up. For the draft check, and
    for the code editor, which marks where each one is written.
    """
    entities = set(written.get("entities", ()))
    return {
        "entities": async_filter_known_entity_ids(
            hass,
            entity_ids=entities,
            known_entity_ids=async_get_all_entity_ids(hass, include_all_none=True),
        )
        | async_miscased_entity_ids(hass, entities),
        "areas": async_filter_known_area_ids(
            hass, area_ids=set(written.get("areas", ()))
        ),
        "devices": async_unknown_dashboard_device_ids(
            hass, config, set(written.get("devices", ()))
        ),
        "floors": async_filter_known_floor_ids(
            hass, floor_ids=set(written.get("floors", ()))
        ),
        "labels": async_filter_known_label_ids(
            hass, label_ids=set(written.get("labels", ()))
        ),
        "services": async_filter_known_services(
            hass, services=set(written.get("services", ()))
        ),
    }


async def _async_check_dashboard(
    hass: HomeAssistant, config: dict[str, Any]
) -> dict[str, list[str]]:
    """Return what a draft card, view or dashboard names that does not exist.

    The dashboard readers take any node, so a single card is as welcome as a
    whole dashboard. Filtered the way the dashboard repairs filter, and the
    attributes and states held against what the entities have, like they are
    for an automation. Like the repair, a core card's entity field holding
    something that is no entity ID at all is said apart from an entity that
    does not exist. The entities, areas, devices, floors and labels a
    markdown card's templates look up are checked too: a template looks an
    entity up in any case, so what it names is never miscased.
    """
    written = async_unknown_written_on_dashboard(
        hass,
        config,
        {
            "entities": extract_entities_from_dashboard_node(config),
            "areas": extract_areas_from_dashboard_node(config),
            "devices": extract_devices_from_dashboard_node(config),
            "floors": extract_targeted_floors_from_dashboard_node(config),
            "labels": extract_targeted_labels_from_dashboard_node(config),
            "services": extract_actions_from_dashboard_node(config),
        },
    )
    checks = {
        "entities": written["entities"]
        | async_filter_known_entity_ids(
            hass,
            entity_ids=_extract_draft_markdown_lookups(
                config, extract_markdown_entities_from_dashboard_node
            ),
            known_entity_ids=async_get_all_entity_ids(hass, include_all_none=True),
        ),
        "not_entity_ids": extract_not_entity_ids_from_dashboard_node(config)
        | _extract_draft_markdown_lookups(
            config, extract_markdown_not_entity_ids_from_dashboard_node
        ),
        "areas": written["areas"]
        | async_template_areas_not_found(
            hass,
            _extract_draft_markdown_lookups(
                config, extract_markdown_areas_from_dashboard_node
            ),
        ),
        "devices": written["devices"]
        | async_filter_known_device_ids(
            hass,
            device_ids=_extract_draft_markdown_lookups(
                config, extract_markdown_devices_from_dashboard_node
            )
            | (
                _extract_draft_markdown_lookups(
                    config, extract_markdown_devices_or_areas_from_dashboard_node
                )
                - async_get_all_area_ids(hass)
            ),
        ),
        "floors": written["floors"]
        | async_template_floors_not_found(
            hass,
            _extract_draft_markdown_lookups(
                config, extract_markdown_floors_from_dashboard_node
            ),
        )
        | async_template_floors_or_areas_not_found(
            hass,
            _extract_draft_markdown_lookups(
                config, extract_markdown_floors_or_areas_from_dashboard_node
            ),
        ),
        "labels": written["labels"]
        | async_template_labels_not_found(
            hass,
            _extract_draft_markdown_lookups(
                config, extract_markdown_labels_from_dashboard_node
            ),
        ),
        "services": written["services"],
        "users": _extract_draft_user_ids(config) - await async_get_user_ids(hass),
    }
    return {
        **{label: sorted(found) for label, found in checks.items() if found},
        **await async_check_dashboard_draft(hass, config),
    }


async def async_describe_unknown_entities(
    hass: HomeAssistant, entity_ids: list[str]
) -> list[dict[str, str]]:
    """Return the unknown entities with what Spook can say about each.

    The same caches the repairs describe them from: when one was deleted and
    by what, what Spook saw it renamed to and when, or the entity it was
    most likely meant to be. A rename Spook saw beats an older deletion
    under the same ID and any guess, like in the repairs.
    """
    await async_warm_rename_suggestions(hass, entity_ids)
    deleted_by_entity_id = async_get_deleted_entities(hass)
    renames = async_get_entity_renames(hass)
    suggestions = async_get_rename_suggestion_cache(hass)

    described: list[dict[str, str]] = []
    for entity_id in entity_ids:
        detail = {"entity_id": entity_id}
        # A rename first: the registry keeps an older deletion under the same
        # ID, also once another entity took the ID and was renamed away.
        if (rename := renames.async_renamed_to(entity_id)) is not None:
            detail["renamed_to"] = rename.entity_id
            detail["renamed_on"] = rename.renamed_at.date().isoformat()
        elif (deleted := deleted_by_entity_id.get(entity_id)) is not None:
            detail["deleted_on"] = deleted.modified_at.date().isoformat()
            detail["was_provided_by"] = deleted.platform
        elif suggestion := suggestions.get(entity_id):
            detail["did_you_mean"] = suggestion
        described.append(detail)

    return described


def draft_entity(
    hass: HomeAssistant,
    domain: str,
    config: dict[str, Any],
    blueprint: str | None = None,
) -> Any:
    """Return what the readers read off an automation or script, made from a config.

    For reading one again the way the usage search read it, before it is
    saved. Raises `DraftError` when its steps do not validate.
    """
    return _DraftEntity(hass, domain, config, blueprint)


def draft_config(config: dict[str, Any]) -> dict[str, Any]:
    """Return the draft to check, also when it came in as a JSON string.

    Gemini takes no object without fixed properties, so Home Assistant's
    Gemini integration hands it the draft as an object holding one string,
    `json`. Read as it came, that draft names nothing, and nothing is clean.
    """
    if set(config) != {"json"} or not isinstance(config["json"], str):
        return config

    try:
        draft = json.loads(config["json"])
    except ValueError as err:
        message = f"The draft is not valid JSON: {err}"
        raise DraftError(message) from err

    if not isinstance(draft, dict):
        message = "The draft should be a JSON object."
        raise DraftError(message)
    return draft


async def async_check_draft(
    hass: HomeAssistant,
    kind: DraftKind,
    config: dict[str, Any],
    *,
    blueprint: str | None = None,
) -> dict[str, list[str]]:
    """Return what in the draft does not exist, by type. Empty means clean.

    An automation or script made from a blueprint is checked filled in, and
    `blueprint` says which one it is made from.

    Raises `DraftError` when the draft cannot be read as that kind.
    """
    if kind == "scene":
        return _check_scene(hass, config)
    if kind == "dashboard":
        return await _async_check_dashboard(hass, config)
    draft = _DraftEntity(hass, kind, config, blueprint)
    return await _async_check_with_repairs(hass, draft, DRAFT_REPAIRS[kind])


async def async_unknown_references(
    hass: HomeAssistant, domain: str, config: dict[str, Any]
) -> dict[str, list[str]]:
    """Return the references a draft automation or script names that lead nowhere.

    Asked of the reference repairs (`REFERENCE_REPAIRS`), by label, like
    `async_check_draft`. For a draft somebody is still typing: steps that do
    not validate yet are no reason to say nothing, only to say less.
    """
    draft = _DraftEntity(hass, domain, config, steps_must_validate=False)
    return await _async_check_with_repairs(hass, draft, REFERENCE_REPAIRS[domain])


async def async_invalid_draft(
    hass: HomeAssistant, kind: DraftKind, config: dict[str, Any]
) -> str | None:
    """Return why Home Assistant would not save this draft, None if it would.

    Validated by the editor's own view, the very check spook__save_config
    refuses a save by, so a draft that passes here is not refused there. A
    dashboard has no such check: its editor saves anything.
    """
    if kind == "dashboard":
        return None

    # On a copy: Home Assistant renames keys in place as it validates.
    draft = deepcopy(config)

    # An automation keeps its icon on its entity, not in its config.
    # spook__save_config takes one out and sets it there, so it is checked
    # here the way that save checks it, not refused for being there.
    if kind == automation.DOMAIN and CONF_ICON in draft:
        try:
            check_icon(str(draft.pop(CONF_ICON)))
        except ValueError as err:
            return f"Home Assistant does not take this {kind}: {err}"

    invalid = await async_validate_config(hass, kind, draft_key(kind, config), draft)
    if invalid is None:
        return None
    return f"Home Assistant does not take this {kind}: {invalid}"


async def async_review_draft(
    hass: HomeAssistant, kind: DraftKind, config: dict[str, Any]
) -> dict[str, Any]:
    """Return all spook__check_draft says of a draft: valid, its ghosts, its lint.

    For every tool that hands out or takes a draft, so each says the same
    of the same draft. `clean` is false when Home Assistant would not take
    it, when it names something that does not exist, or when it breaks a
    rule; advice alone never makes it unclean.

    Raises `DraftError` when the draft cannot be read as that kind.
    """
    # Linted first, on the draft as it is: validating the steps the way
    # Home Assistant does rewrites an old `service` to `action` in place,
    # and then the linter would never see it. Read once: nobody hands this
    # draft in again, so remembering what was read only keeps it around.
    with read_once():
        found = lint(hass, kind, config)
        to_format = templates_to_format(kind, config)

    invalid = await async_invalid_draft(hass, kind, config)

    # Checked on a copy, so the draft the caller holds stays as written. A
    # draft Home Assistant does not take can have steps the reference check
    # cannot read either: then that is said, not an empty "nothing unknown".
    unknown: dict[str, Any] | None
    try:
        unknown = await async_check_draft(hass, kind, deepcopy(config))
    except DraftError:
        if invalid is None:
            raise
        unknown = None
    if unknown and (entities := unknown.get("entities")):
        unknown["entities"] = await async_describe_unknown_entities(hass, entities)

    # Advice is for writing it better: what works is no reason to hold the
    # draft back.
    wrong = [rule for rule, _ in found if rule.family is not Family.ADVICE]
    review: dict[str, Any] = {
        "clean": invalid is None and not unknown and not wrong,
        "unknown": unknown,
        **lint_rows(found),
    }
    if invalid is not None:
        review["invalid"] = invalid
    if unknown is None:
        review["unknown_not_checked"] = (
            "Its steps do not validate, so what they name could not be "
            "looked up. Fix what invalid says, and check it again."
        )

    # How a template is spaced is style, not a mistake: it never makes a
    # draft unclean either.
    if to_format:
        review["templates_to_format"] = to_format
        review["format"] = (
            "These templates are not in house style. Use formatted for each "
            "one you wrote or changed; leave a person's own as they wrote it "
            f"unless they ask. {FORMAT_TEMPLATE} formats the rest of your work."
        )

    # Where the guide tells the rules that were found, advice too.
    if read := best_practices_for(rule for rule, _ in found):
        review["next"] = read
    return review


def templates_to_format(
    kind: DraftKind, config: dict[str, Any]
) -> list[dict[str, str]]:
    """Return each template of a draft not in house style, and how it reads formatted.

    Only what Home Assistant renders. A scene sets its values as written,
    and of a dashboard only a markdown card renders its content. Not of a
    draft made from a blueprint either: it only holds the inputs, and how
    the blueprint is written is for its author. Not what is never rendered,
    like an alias or a description of it or of a step: Home Assistant
    shows those as they are written.
    """
    if kind == "scene" or "use_blueprint" in config:
        return []

    if kind == "dashboard":
        templates = [
            card["content"]
            for card in cards_of_type(config, "markdown")
            if isinstance(card.get("content"), str)
            and is_template_string(card["content"])
        ]
    else:
        templates = [
            template
            for template, _reference in templates_in_configuration(
                without_never_rendered(config)
            )
        ]

    seen: set[str] = set()
    to_format = []
    for template in templates:
        if template in seen:
            continue
        seen.add(template)

        if (formatted := format_template(template)) != template:
            to_format.append({"template": template, "formatted": formatted})
    return to_format
