"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import CoreState
from homeassistant.helpers import entity_registry as er, llm
from homeassistant.helpers.llm import ToolResult

from ....const import LLM_API_ID
from ....llm_api_selection import (
    LLM_API_HOME_ASSISTANT,
    ApiSelection,
    api_selections,
    integration_name,
)
from ....llm_tools import READ_ONLY, AbstractSpookTool
from ....voice_tools import pipeline_devices, pipelines

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

# The MCP client registers an API per server, as `mcp-` and the slug the
# server was given, or the ID of its entry when it has none.
_MCP: Final = "mcp"
_MCP_SLUG: Final = "slug"

# APIs known to be for administrators only, for when one is not registered
# and cannot be asked.
_ADMIN_ONLY: Final = frozenset({LLM_API_HOME_ASSISTANT, LLM_API_ID})


def _registering_entry(hass: HomeAssistant, api_id: str) -> ConfigEntry | None:
    """Return the entry that registers an API, when that can be shown.

    An MCP client's API names its entry. Otherwise only an API named after
    an integration, like KNX's, is that integration's. Any other ID could be
    anyone's, so no entry is guessed for it.
    """
    domain, dash, slug = api_id.partition("-")
    if dash and domain == _MCP:
        return next(
            (
                entry
                for entry in hass.config_entries.async_entries(_MCP)
                if entry.data.get(_MCP_SLUG, entry.entry_id) == slug
            ),
            None,
        )
    if dash:
        return None

    # Spook's own entry and Home Assistant's `llm`, which has no entry, are
    # never on their way: the one is running this, the other set up first.
    entries = hass.config_entries.async_entries(api_id)
    return entries[0] if len(entries) == 1 else None


def _on_its_way(entry: ConfigEntry | None) -> bool:
    """Return whether an entry did not load yet, and may still.

    A disabled entry is not on its way.
    """
    return (
        entry is not None
        and entry.disabled_by is None
        and entry.state is not ConfigEntryState.LOADED
    )


def _place_row(selection: ApiSelection, integration: str) -> JsonObjectType:
    """Return where an assistant is set up, and where to change that."""
    return {
        "assistant": selection.name,
        "integration": integration,
        "entry_id": selection.entry.entry_id,
        "subentry_id": selection.subentry_id,
        "edit": f"/config/integrations/integration/{selection.entry.domain}",
    }


def _selections(hass: HomeAssistant) -> list[tuple[ApiSelection, str]]:
    """Return every place an API can be selected, with its integration's name."""
    found: list[tuple[ApiSelection, str]] = []
    for entry in hass.config_entries.async_entries():
        if entry.disabled_by is not None:
            continue
        name = integration_name(hass, entry)
        found.extend((selection, name) for selection in api_selections(entry, name))
    return found


def _missing_apis(
    hass: HomeAssistant,
    selections: list[tuple[ApiSelection, str]],
    registered: dict[str, llm.API],
) -> tuple[list[JsonObjectType], list[JsonObjectType]]:
    """Return the selected APIs that are gone, and those still on their way.

    An API is on its way while the entry that registers it did not load: it
    may be retrying, or failed. Only where that entry can be shown.
    """
    missing: list[JsonObjectType] = []
    waiting: list[JsonObjectType] = []
    # An entry that keeps the same selection in its data and its options is
    # one assistant, said once.
    seen: set[tuple[str, str]] = set()

    for selection, integration in selections:
        # The MCP server serves every API there is, whatever it selected.
        if selection.all_apis:
            continue

        for api_id in selection.api_ids:
            if api_id in registered or (selection.place_id, api_id) in seen:
                continue
            seen.add((selection.place_id, api_id))

            row = {**_place_row(selection, integration), "api": api_id}
            entry = _registering_entry(hass, api_id)
            if entry is not None and _on_its_way(entry):
                row["from_entry"] = entry.entry_id
                row["from_integration"] = entry.domain
                row["state"] = entry.state.value
                row["reason"] = entry.reason
                waiting.append(row)
            else:
                missing.append(row)

    return missing, waiting


def _agent_apis(
    hass: HomeAssistant,
    engine: str,
    selections: list[tuple[ApiSelection, str]],
) -> tuple[ApiSelection, str, list[str]] | None:
    """Return the place a pipeline's agent is set up, and its APIs, None if none.

    The agent is an entity of an entry, or of one of its subentries. Older
    pipelines name the entry by its ID.
    """
    entity = er.async_get(hass).async_get(engine)
    if entity is not None:
        entry_id = entity.config_entry_id
        subentry_id = entity.config_subentry_id
    else:
        entry_id, subentry_id = engine, None

    places = [
        (selection, integration)
        for selection, integration in selections
        if selection.entry.entry_id == entry_id and selection.subentry_id == subentry_id
    ]
    if not places:
        return None

    # An entry keeps its selection in its data or its options, whichever
    # the integration uses, so both are read.
    api_ids = list(
        dict.fromkeys(api_id for selection, _ in places for api_id in selection.api_ids)
    )
    selection, integration = places[0]
    return selection, integration, api_ids


def _is_admin_only(api_id: str, registered: dict[str, llm.API]) -> bool:
    """Return whether an API refuses whoever is not a signed-in administrator."""
    if (api := registered.get(api_id)) is not None:
        return api.requires_admin
    return api_id in _ADMIN_ONLY


def _admin_apis_on_voice(
    hass: HomeAssistant,
    selections: list[tuple[ApiSelection, str]],
    registered: dict[str, llm.API],
) -> list[JsonObjectType]:
    """Return the voice pipelines whose agent has an API for administrators only.

    Home Assistant refuses such an agent all of its APIs, not only that one,
    for any request without a signed-in administrator, and the person hears
    an error instead of an answer. A voice device talks without a user, so
    on a device it always fails. In the app, an administrator gets through.
    """
    devices = pipeline_devices(hass)
    found: list[JsonObjectType] = []
    for pipeline in pipelines(hass):
        if (
            agent := _agent_apis(hass, pipeline.conversation_engine, selections)
        ) is None:
            continue

        selection, integration, api_ids = agent
        admin_only = [
            api_id for api_id in api_ids if _is_admin_only(api_id, registered)
        ]
        if not admin_only:
            continue

        on_devices = devices.get(pipeline.id, [])
        found.append(
            {
                "pipeline": pipeline.name,
                "pipeline_id": pipeline.id,
                "agent": pipeline.conversation_engine,
                **_place_row(selection, integration),
                "admin_only_apis": admin_only,
                "fails_on_devices": on_devices,
                "fails": (
                    "on these voice devices, which talk without a user"
                    if on_devices
                    else "for anyone not signed in as an administrator; no "
                    "voice device uses this pipeline now"
                ),
            }
        )
    return found


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Find assistants that are set up in a way that cannot work."""

    domain = "conversation"
    name = "spook__assistant_setup_check"
    title = "Check how assistants are set up"
    description = (
        "Finds conversation agents and MCP servers set up in a way that "
        "cannot work. 'missing_apis': a selected LLM API that is not there, "
        "so the agent fails every request; 'waiting': one whose integration "
        "entry did not load yet, so it may come "
        "back, given with the entry that registers it. "
        "'admin_api_on_voice': a voice pipeline whose agent has an API for "
        "administrators only selected, like Home Assistant's administrator "
        "API or Spook's. Home Assistant refuses that agent all of its APIs "
        "for any request without a signed-in administrator, so it fails on "
        "the voice devices listed under fails_on_devices, which talk without "
        "a user; in the app it works for an administrator. Only judges once "
        "Home Assistant has fully started."
    )
    annotations = READ_ONLY
    parameters = probatio.Schema({})

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Check the selected APIs, and the agents of the voice pipelines."""
        # While Home Assistant starts, integrations register their APIs one
        # after the other. One that is not there yet is not gone.
        if hass.state is not CoreState.running:
            return ToolResult(
                data={
                    "checked": False,
                    "reason": (
                        "Home Assistant has not fully started, so APIs can "
                        "still be on their way. Ask again once it has."
                    ),
                }
            )

        registered = {api.id: api for api in llm.async_get_apis(hass)}
        selections = _selections(hass)
        missing, waiting = _missing_apis(hass, selections, registered)

        data: JsonObjectType = {
            "checked": True,
            "missing_apis": missing,
            "waiting": waiting,
        }

        if "assist_pipeline" in hass.config.components:
            data["admin_api_on_voice"] = _admin_apis_on_voice(
                hass, selections, registered
            )
        else:
            data["admin_api_on_voice"] = []
            data["pipelines_note"] = (
                "Assist pipelines are not loaded, so no voice pipeline was checked."
            )

        if not missing and not waiting and not data["admin_api_on_voice"]:
            data["hint"] = "Every assistant is set up in a way that can work."
        return ToolResult(data=data)
