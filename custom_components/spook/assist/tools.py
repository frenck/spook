"""Spook - Your homie. What the tools about voice and exposure share.

The assistants entities are exposed to, and the voice pipelines of Assist.
Assist's modules are imported where they are used, not here: they need
libraries (like hassil) that are only there once Assist is, and Spook loads
its tools on every Home Assistant.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.homeassistant.const import DATA_EXPOSED_ENTITIES
from homeassistant.const import Platform
from homeassistant.core import valid_entity_id
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import device_registry as dr, entity_registry as er

from ..const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.components.homeassistant.exposed_entities import (
        ExposedEntities,
    )
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

ASSIST = "conversation"

# How the settings name the assistants.
ASSISTANT_NAMES = {
    ASSIST: "Assist",
    "cloud.alexa": "Amazon Alexa, through Home Assistant Cloud",
    "cloud.google_assistant": "Google Assistant, through Home Assistant Cloud",
}

ASSISTANT_DESCRIPTION = (
    "'conversation' is Assist, and every conversation agent and the MCP "
    "server with it. 'cloud.alexa' and 'cloud.google_assistant' are Alexa and "
    "Google Assistant through Home Assistant Cloud."
)

# What lets an assistant in, or shows it what is inside: the entities to
# look at first, and to ask about before exposing one. In this order, the
# front door before the blinds.
SENSITIVE_DOMAINS = ("lock", "alarm_control_panel", "cover", "camera")


# Whether an assistant gets what is exposed to it. Assist always does. The
# two of Home Assistant Cloud only once the cloud is signed in with a
# subscription that runs and they are switched on, and never by these
# settings when YAML decides for them.
IN_USE = "in_use"
CLOUD_NOT_SET_UP = "cloud_not_set_up"
NOT_SIGNED_IN = "not_signed_in"
SUBSCRIPTION_EXPIRED = "subscription_expired"
SWITCHED_OFF = "switched_off"
YAML_FILTER = "yaml_filter"

STATUS_NOTES = {
    CLOUD_NOT_SET_UP: "Home Assistant Cloud is not set up, so this assistant "
    "reaches nothing.",
    NOT_SIGNED_IN: "Home Assistant Cloud is not signed in, so this assistant "
    "reaches nothing now. What is exposed to it applies once it is.",
    SUBSCRIPTION_EXPIRED: "The Home Assistant Cloud subscription has expired, "
    "so this assistant reaches nothing now. What is exposed to it applies "
    "once it runs again.",
    SWITCHED_OFF: "This assistant is switched off in Home Assistant Cloud, so "
    "it reaches nothing now. What is exposed to it applies once it is on.",
    YAML_FILTER: "A filter in the YAML configuration of Home Assistant Cloud "
    "decides what this assistant reaches, not the exposure settings. Only "
    "that YAML can change it.",
}


def assistant_status(hass: HomeAssistant, assistant: str) -> str:
    """Return whether an assistant gets what is exposed to it, or why not.

    Loaded is not set up: the cloud comes with the default configuration,
    signed in or not.
    """
    if assistant == ASSIST:
        return IN_USE
    if "cloud" not in hass.config.components:
        return CLOUD_NOT_SET_UP

    # Imported here: the cloud's modules need its library, which is only
    # there once the cloud is.
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.cloud.const import (  # noqa: PLC0415
        CONF_FILTER,
        DATA_CLOUD,
    )

    if (cloud := hass.data.get(DATA_CLOUD)) is None:
        return CLOUD_NOT_SET_UP
    return _cloud_assistant_status(cloud, assistant, CONF_FILTER)


def _cloud_assistant_status(cloud: Any, assistant: str, conf_filter: str) -> str:
    """Return whether an assistant of Home Assistant Cloud is in use, or why not.

    A YAML filter decides first, whatever state the cloud is in: what is
    exposed in the settings never counts for that assistant then. After that
    the same checks the cloud makes itself before it serves one.
    """
    client = cloud.client
    if assistant == "cloud.alexa":
        enabled, yaml_config = client.prefs.alexa_enabled, client.alexa_user_config
    else:
        enabled, yaml_config = client.prefs.google_enabled, client.google_user_config

    if not yaml_config[conf_filter].empty_filter:
        return YAML_FILTER
    if not cloud.is_logged_in:
        return NOT_SIGNED_IN
    if cloud.subscription_expired:
        return SUBSCRIPTION_EXPIRED
    return IN_USE if enabled else SWITCHED_OFF


def exposed_entities(hass: HomeAssistant) -> ExposedEntities:
    """Return what Home Assistant keeps on which entity each assistant gets."""
    return hass.data[DATA_EXPOSED_ENTITIES]


def is_exposed(hass: HomeAssistant, assistant: str, entity_id: str) -> bool:
    """Return whether an assistant gets an entity.

    Read without storing anything. Home Assistant's own check stores the
    default it worked out for an entity nobody set, which a question should
    not do.
    """
    return exposed_entities(hass).async_get_should_expose(assistant, entity_id)


def pipeline_data(hass: HomeAssistant) -> Any:
    """Return what Assist keeps of its pipelines: the store, runs and devices."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.pipeline import (  # noqa: PLC0415
        KEY_ASSIST_PIPELINE,
    )

    return hass.data[KEY_ASSIST_PIPELINE]


def pipelines(hass: HomeAssistant) -> list[Any]:
    """Return the Assist pipelines, in the order Assist lists them."""
    return pipeline_data(hass).pipeline_store.async_items()


def preferred_pipeline_id(hass: HomeAssistant) -> str:
    """Return the ID of the pipeline used where nothing else was chosen."""
    return pipeline_data(hass).pipeline_store.async_get_preferred_item()


def find_pipeline(hass: HomeAssistant, wanted: str) -> Any | None:
    """Return the pipeline with this ID, or else with this name, None if none.

    A model gets both from spook__list_pipelines and hands back either, and
    a person types the name the voice assistants page shows. Names do not
    have to be unique: the exact name first, then in any capitals, and a
    name that still fits more than one pipeline is refused, with their IDs.
    """
    found = pipelines(hass)
    by_id = next((pipeline for pipeline in found if pipeline.id == wanted), None)
    if by_id is not None:
        return by_id

    folded = wanted.casefold()
    for matches in (
        [pipeline for pipeline in found if pipeline.name == wanted],
        [pipeline for pipeline in found if pipeline.name.casefold() == folded],
    ):
        if len(matches) == 1:
            return matches[0]
        if matches:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="assist_pipeline_name_ambiguous",
                translation_placeholders={
                    "pipeline": wanted,
                    "pipeline_ids": ", ".join(pipeline.id for pipeline in matches),
                },
            )

    return None


def set_preferred_pipeline(hass: HomeAssistant, pipeline: Any) -> JsonObjectType:
    """Make a pipeline the preferred one, as the voice assistants page does.

    What the `assist_pipeline/pipeline/set_preferred` command of that page
    does, minus the write when it is the preferred one already: Assist would
    store the same thing again. Return the pipeline, the one preferred
    before, and whether anything changed, so the caller can switch back.
    """
    store = pipeline_data(hass).pipeline_store
    previous_id = preferred_pipeline_id(hass)
    previous = store.data.get(previous_id)
    changed = previous_id != pipeline.id

    if changed:
        store.async_set_preferred_item(pipeline.id)

    return {
        "pipeline": {"pipeline_id": pipeline.id, "name": pipeline.name},
        "previous": {
            "pipeline_id": previous_id,
            "name": None if previous is None else previous.name,
        },
        "changed": changed,
    }


def _chosen_pipeline_ids(
    hass: HomeAssistant, device_id: str, device: Any
) -> set[str | None]:
    """Return the IDs of the pipelines a voice device has chosen, None for preferred.

    A device can have more than one pipeline select, one per wake word, so
    each of them is read. One left on "preferred", or on a name no pipeline
    has (anymore), gets the preferred pipeline, as Assist picks it then.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.const import (  # noqa: PLC0415
        OPTION_PREFERRED,
    )

    # The first pipeline by a name wins, as Assist looks them up.
    names: dict[str, str] = {}
    for pipeline in pipelines(hass):
        names.setdefault(pipeline.name, pipeline.id)
    prefix = f"{device.unique_id_prefix}-pipeline"
    chosen: set[str | None] = set()

    for entity in er.async_entries_for_device(er.async_get(hass), device_id):
        if (
            entity.domain != Platform.SELECT
            or entity.platform != device.domain
            or not (
                entity.unique_id == prefix or entity.unique_id.startswith(f"{prefix}_")
            )
        ):
            continue

        # "preferred" means the preferred pipeline, even when a pipeline
        # happens to be called that: Assist reads it before any name.
        state = hass.states.get(entity.entity_id)
        if state is None or state.state == OPTION_PREFERRED:
            chosen.add(None)
        else:
            chosen.add(names.get(state.state))

    return chosen or {None}


def pipeline_devices(hass: HomeAssistant) -> dict[str, list[JsonObjectType]]:
    """Return the voice devices per pipeline they use, by pipeline ID.

    A device that left a pipeline select on "preferred" uses the preferred
    one, and is listed under it.
    """
    preferred = preferred_pipeline_id(hass)
    device_registry = dr.async_get(hass)
    devices: dict[str, list[JsonObjectType]] = {}

    for device_id, device in pipeline_data(hass).pipeline_devices.items():
        registered = device_registry.async_get(device_id)
        name = (
            None if registered is None else registered.name_by_user or registered.name
        )

        # Sorted so a device with a select on "preferred" and another one
        # chosen is listed the same way every time.
        listed: set[str] = set()
        for chosen in sorted(
            _chosen_pipeline_ids(hass, device_id, device), key=lambda id_: id_ or ""
        ):
            pipeline_id = chosen or preferred
            if pipeline_id in listed:
                continue
            listed.add(pipeline_id)
            devices.setdefault(pipeline_id, []).append(
                {
                    "device_id": device_id,
                    "name": name,
                    "follows_preferred": chosen is None,
                }
            )

    return devices


def _engine(
    hass: HomeAssistant, engine: str | None, **settings: Any
) -> JsonObjectType | None:
    """Return one step of a pipeline: its engine and how it is set, None if off.

    An engine is an entity nowadays, and then its name is known and whether
    it is there. Older pipelines can name a provider, like `cloud`, which is
    given as it is: whether one of those is there cannot be told.
    """
    if not engine:
        return None

    step: JsonObjectType = {"engine": engine, **settings}
    if valid_entity_id(engine):
        state = hass.states.get(engine)
        step["name"] = None if state is None else state.name
        step["found"] = state is not None
    return step


def pipeline_row(
    hass: HomeAssistant,
    pipeline: Any,
    preferred: str,
    devices: dict[str, list[JsonObjectType]],
) -> JsonObjectType:
    """Return how one pipeline is set up, with the voice devices on it."""
    return {
        "pipeline_id": pipeline.id,
        "name": pipeline.name,
        "preferred": pipeline.id == preferred,
        "language": pipeline.language,
        "conversation": _engine(
            hass,
            pipeline.conversation_engine,
            language=pipeline.conversation_language,
            prefer_local_intents=pipeline.prefer_local_intents,
        ),
        "speech_to_text": _engine(
            hass, pipeline.stt_engine, language=pipeline.stt_language
        ),
        "text_to_speech": _engine(
            hass,
            pipeline.tts_engine,
            language=pipeline.tts_language,
            voice=pipeline.tts_voice,
        ),
        "wake_word": _engine(
            hass, pipeline.wake_word_entity, wake_word_id=pipeline.wake_word_id
        ),
        "devices": devices.get(pipeline.id, []),
    }
