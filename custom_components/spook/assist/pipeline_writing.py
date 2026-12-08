"""Spook - Your homie. Creating and changing Assist pipelines.

The tools that write pipelines do it the way the voice assistants page
does: through the collection Assist keeps them in, with the same calls
the websocket commands behind that page make. Never by writing the file.

Assist itself takes any engine ID and any language, and only finds out at
the next voice command that it cannot work. The UI only offers what is
there. These tools check the same: the conversation agent, speech-to-text
and text-to-speech engines have to exist, and speak the language, and a
voice has to be one the engine has. A refusal lists what there is.

Assist's modules are imported where they are used, for the same reason as
in `voice_tools`: they need libraries that are only there once Assist is.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

import probatio

from homeassistant.const import MATCH_ALL

from .voice_tools import pipelines

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import HomeAssistant

# The agent every Assist has, also the one a new pipeline talks to when no
# other is given.
HOME_ASSISTANT_AGENT: Final = "conversation.home_assistant"

#: What a tool that creates or updates a pipeline takes, besides the name.
#: Left out, the update keeps what was there. The create picks for itself.
SETTINGS_FIELDS: Final = {
    probatio.Optional(
        "language",
        description=(
            "The language people speak to it in, like 'en' or 'nl'. Each "
            "engine picks its own language to match, unless one is given."
        ),
    ): probatio.All(str, probatio.Length(min=1)),
    probatio.Optional(
        "conversation_engine",
        description=(
            "The conversation agent: its entity ID, like "
            f"'{HOME_ASSISTANT_AGENT}' for Home Assistant's own."
        ),
    ): probatio.All(str, probatio.Length(min=1)),
    probatio.Optional(
        "conversation_language",
        description="The language the agent works in, if not the matching one.",
    ): probatio.All(str, probatio.Length(min=1)),
    probatio.Optional(
        "prefer_local_intents",
        description=(
            "Handle commands Home Assistant knows itself first, and only "
            "hand the rest to the agent."
        ),
    ): bool,
    probatio.Optional(
        "stt_engine",
        description="The speech-to-text engine: its entity ID, or null for none.",
    ): probatio.Any(None, probatio.All(str, probatio.Length(min=1))),
    probatio.Optional(
        "stt_language",
        description="The language speech-to-text listens for, if not the matching one.",
    ): probatio.All(str, probatio.Length(min=1)),
    probatio.Optional(
        "tts_engine",
        description="The text-to-speech engine: its entity ID, or null for none.",
    ): probatio.Any(None, probatio.All(str, probatio.Length(min=1))),
    probatio.Optional(
        "tts_language",
        description="The language text-to-speech speaks, if not the matching one.",
    ): probatio.All(str, probatio.Length(min=1)),
    probatio.Optional(
        "tts_voice",
        description="The voice text-to-speech speaks with, if not its first one.",
    ): probatio.All(str, probatio.Length(min=1)),
}

#: The settings a tool can change, the keys of the fields above.
SETTINGS: Final = tuple(str(key) for key in SETTINGS_FIELDS)


class PipelineRefusedError(Exception):
    """A pipeline that cannot be written like this, with why in the message."""


@dataclass(frozen=True, slots=True)
class Engine:
    """An engine a pipeline step can use, and what it speaks."""

    engine_id: str
    name: str
    #: Every language it takes, or MATCH_ALL when it takes any.
    languages: list[str] | str
    #: The engine itself, which text-to-speech asks for its voices.
    instance: Any = None


@dataclass(frozen=True, slots=True)
class _Step:
    """One step of a pipeline, and the settings it keeps them in."""

    label: str
    engine_key: str
    language_key: str
    engines: Callable[[HomeAssistant], dict[str, Engine]]


def _conversation_engines(hass: HomeAssistant) -> dict[str, Engine]:
    """Return the conversation agents, the same ones the UI lists."""
    # pylint: disable=import-outside-toplevel
    from homeassistant.components.conversation import (  # noqa: PLC0415
        ConversationEntity,
    )
    from homeassistant.components.conversation.agent_manager import (  # noqa: PLC0415
        get_agent_manager,
    )
    from homeassistant.components.conversation.const import (  # noqa: PLC0415
        DATA_COMPONENT,
    )

    # pylint: enable=import-outside-toplevel

    engines: dict[str, Engine] = {}
    for entity in hass.data[DATA_COMPONENT].entities:
        state = hass.states.get(entity.entity_id)
        engines[entity.entity_id] = Engine(
            entity.entity_id,
            entity.entity_id if state is None else state.name,
            entity.supported_languages,
        )

    # Agents from before they were entities, still kept by the manager.
    manager = get_agent_manager(hass)
    for info in manager.async_get_agent_info():
        agent = manager.async_get_agent(info.id)
        if agent is None or isinstance(agent, ConversationEntity):
            continue
        engines[info.id] = Engine(info.id, info.name, agent.supported_languages)

    return engines


def _stt_engines(hass: HomeAssistant) -> dict[str, Engine]:
    """Return the speech-to-text engines, entities and older providers."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.stt.const import (  # noqa: PLC0415
        DATA_COMPONENT,
        DATA_PROVIDERS,
    )

    engines: dict[str, Engine] = {}
    for entity in hass.data[DATA_COMPONENT].entities:
        state = hass.states.get(entity.entity_id)
        engines[entity.entity_id] = Engine(
            entity.entity_id,
            entity.entity_id if state is None else state.name,
            list(entity.supported_languages),
        )
    for engine_id, provider in hass.data.get(DATA_PROVIDERS, {}).items():
        engines.setdefault(
            engine_id,
            Engine(
                engine_id,
                getattr(provider, "name", engine_id),
                list(provider.supported_languages),
            ),
        )
    return engines


def _tts_engines(hass: HomeAssistant) -> dict[str, Engine]:
    """Return the text-to-speech engines, entities and older providers.

    A provider that has an entity is left out, the way the UI leaves it out:
    the entity is the one to use.
    """
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.tts.const import (  # noqa: PLC0415
        DATA_COMPONENT,
        DATA_TTS_MANAGER,
    )

    engines: dict[str, Engine] = {}
    for entity in hass.data[DATA_COMPONENT].entities:
        state = hass.states.get(entity.entity_id)
        engines[entity.entity_id] = Engine(
            entity.entity_id,
            entity.entity_id if state is None else state.name,
            list(entity.supported_languages),
            entity,
        )
    for engine_id, provider in hass.data[DATA_TTS_MANAGER].providers.items():
        if provider.has_entity:
            continue
        engines.setdefault(
            engine_id,
            Engine(
                engine_id,
                getattr(provider, "name", engine_id),
                list(provider.supported_languages),
                provider,
            ),
        )
    return engines


_CONVERSATION = _Step(
    "conversation agent",
    "conversation_engine",
    "conversation_language",
    _conversation_engines,
)
_STT = _Step("speech-to-text engine", "stt_engine", "stt_language", _stt_engines)
_TTS = _Step("text-to-speech engine", "tts_engine", "tts_language", _tts_engines)


def _listed(values: list[str]) -> str:
    """Return values for a refusal, sorted, or say there are none."""
    return ", ".join(sorted(values)) if values else "none"


def _matching_language(
    hass: HomeAssistant, language: str, engine: Engine
) -> str | None:
    """Return the language of the engine that fits the pipeline's, like the UI picks it."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.util import language as language_util  # noqa: PLC0415

    if engine.languages == MATCH_ALL:
        return MATCH_ALL

    matches = language_util.matches(
        language, list(engine.languages), country=hass.config.country
    )
    return matches[0] if matches else None


def _resolve_step(
    hass: HomeAssistant, step: _Step, settings: dict[str, Any], given: dict[str, Any]
) -> Engine | None:
    """Check one step, and fill in its language. Return its engine, None if off.

    A language that is given has to be one the engine speaks. One that is
    not given is picked to match the pipeline's language, the way the UI
    picks it when the engine or the pipeline's language changes.
    """
    if (engine_id := settings[step.engine_key]) is None:
        # Dropped without a word, a language asked for looks taken.
        if given.get(step.language_key) is not None:
            msg = (
                f"The {step.label} is off in this pipeline, so it has no "
                f"language to set. Give a {step.label} with it."
            )
            raise PipelineRefusedError(msg)
        settings[step.language_key] = None
        return None

    engines = step.engines(hass)
    if (engine := engines.get(engine_id)) is None:
        known = [f"{found.engine_id} ({found.name})" for found in engines.values()]
        msg = (
            f"There is no {step.label} {engine_id!r}. The ones there are: "
            f"{_listed(known)}."
        )
        raise PipelineRefusedError(msg)

    if (language := given.get(step.language_key)) is not None:
        if engine.languages != MATCH_ALL and language not in engine.languages:
            msg = (
                f"The {step.label} {engine_id} does not take {language!r}. "
                f"It takes: {_listed(list(engine.languages))}."
            )
            raise PipelineRefusedError(msg)
        settings[step.language_key] = language
        return engine

    # Kept when neither the engine nor the pipeline's language changed: a
    # regional language somebody chose, like `nl-BE`, is not the first match.
    current = settings[step.language_key]
    if (
        current is not None
        and step.engine_key not in given
        and "language" not in given
        and (engine.languages == MATCH_ALL or current in engine.languages)
    ):
        return engine

    language = _matching_language(hass, settings["language"], engine)
    if language is None:
        msg = (
            f"The {step.label} {engine_id} does not speak the pipeline's "
            f"language {settings['language']!r}. It takes: "
            f"{_listed(list(engine.languages))}. Give another language, or "
            "another engine."
        )
        raise PipelineRefusedError(msg)
    settings[step.language_key] = language
    return engine


def _resolve_voice(
    engine: Engine | None, settings: dict[str, Any], given: dict[str, Any]
) -> None:
    """Check the voice, or pick one: the one it had if it still fits, else the first."""
    if engine is None:
        if given.get("tts_voice") is not None:
            msg = (
                "Text-to-speech is off in this pipeline, so it has no voice "
                "to set. Give a text-to-speech engine with it."
            )
            raise PipelineRefusedError(msg)
        settings["tts_voice"] = None
        return

    found = engine.instance.async_get_supported_voices(settings["tts_language"])
    voice_ids = [voice.voice_id for voice in found or []]

    if (voice := given.get("tts_voice")) is not None:
        if voice not in voice_ids:
            msg = (
                f"The text-to-speech engine {engine.engine_id} has no voice "
                f"{voice!r} for {settings['tts_language']}. Its voices: "
                f"{_listed(voice_ids)}."
            )
            raise PipelineRefusedError(msg)
        return

    if settings["tts_voice"] not in voice_ids:
        settings["tts_voice"] = voice_ids[0] if voice_ids else None


#: Settings that are what somebody asked for, never dropped as unchanged.
_ASKED_FOR: Final = frozenset(
    {"conversation_language", "stt_language", "tts_language", "tts_voice"}
)


def _touched(step: _Step, given: dict[str, Any]) -> bool:
    """Return whether a change reaches this step, so it is checked again.

    A step nobody changed is left as it is, even with an engine that is
    gone: renaming a pipeline should not fail on that.
    """
    return bool(
        {"language", step.engine_key, step.language_key} & given.keys()
        or (step is _TTS and "tts_voice" in given)
    )


def name_refusal(
    hass: HomeAssistant, name: str, besides: str | None = None
) -> str | None:
    """Return why a pipeline cannot have this name, None if it can.

    Assist takes two pipelines with one name. A voice device picks its
    pipeline by name, though, and gets the first, so the other one can
    never be picked there. Spook's tools find one by name too.
    """
    if not name.strip():
        return "A pipeline needs a name."

    wanted = name.strip().casefold()
    # A voice device's pipeline select has an option by this name that
    # stands for "the preferred one": a pipeline named so cannot be picked.
    if wanted == "preferred":
        return (
            "A voice device's pipeline select uses 'preferred' for the "
            "preferred pipeline, so a pipeline with that name cannot be "
            "picked there. Pick another name."
        )

    for pipeline in pipelines(hass):
        if pipeline.id != besides and pipeline.name.casefold() == wanted:
            return (
                f"There is a pipeline named {pipeline.name!r} already "
                f"({pipeline.id}). A voice device picks its pipeline by name, "
                "so two with one name cannot both be picked. Pick another name."
            )
    return None


def namesake(hass: HomeAssistant, pipeline: Any) -> Any | None:
    """Return another pipeline with this one's name, None if there is none.

    Spook refuses a second one, but Assist takes them: one made elsewhere
    can share the name. A voice device that picked the name goes to it.
    """
    return next(
        (
            other
            for other in pipelines(hass)
            if other.id != pipeline.id and other.name == pipeline.name
        ),
        None,
    )


def new_settings(
    hass: HomeAssistant, name: str, given: dict[str, Any]
) -> dict[str, Any]:
    """Return what a new pipeline is stored with, checked.

    Home Assistant's own agent and the house's language, unless given, and
    no speech engines unless given: picking one for the person is a choice
    they did not make.
    """
    settings: dict[str, Any] = {
        "name": name.strip(),
        "language": hass.config.language,
        "conversation_engine": HOME_ASSISTANT_AGENT,
        "conversation_language": None,
        "prefer_local_intents": False,
        "stt_engine": None,
        "stt_language": None,
        "tts_engine": None,
        "tts_language": None,
        "tts_voice": None,
        "wake_word_entity": None,
        "wake_word_id": None,
    }
    settings.update(given)

    _resolve_step(hass, _CONVERSATION, settings, given)
    _resolve_step(hass, _STT, settings, given)
    _resolve_voice(_resolve_step(hass, _TTS, settings, given), settings, given)
    return _validated(settings)


def updated_settings(
    hass: HomeAssistant, pipeline: Any, given: dict[str, Any]
) -> dict[str, Any]:
    """Return what a pipeline is stored with after the change, checked.

    Everything not given stays as it was. A step the change reaches is
    checked again, and a language not given is picked again to match.
    """
    settings = pipeline.to_json()
    settings.pop("id")

    # An engine or pipeline language given as it already is changes
    # nothing: counted as a change, it would pick the step's language again,
    # and a chosen `nl-BE` would go. A step language or voice given is kept,
    # as it is: asked for, it is checked against the engine it ends up with.
    given = {
        key: value
        for key, value in given.items()
        if key in _ASKED_FOR or settings.get(key) != value
    }
    settings.update(given)
    if "name" in given:
        settings["name"] = given["name"].strip()

    for step in (_CONVERSATION, _STT):
        if _touched(step, given):
            _resolve_step(hass, step, settings, given)
    if _touched(_TTS, given):
        _resolve_voice(_resolve_step(hass, _TTS, settings, given), settings, given)

    return _validated(settings)


def _validated(settings: dict[str, Any]) -> dict[str, Any]:
    """Return the settings as Assist's own websocket command validates them."""
    # pylint: disable-next=import-outside-toplevel
    from homeassistant.components.assist_pipeline.pipeline import (  # noqa: PLC0415
        PIPELINE_FIELDS,
        validate_language,
    )

    try:
        return validate_language(probatio.Schema(PIPELINE_FIELDS)(settings))
    except probatio.Invalid as err:
        msg = f"Home Assistant does not take this pipeline: {err}."
        raise PipelineRefusedError(msg) from err
