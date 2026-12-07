"""Spook - Your homie. A change to how an LLM conversation agent is set up.

Checked the way the integration's own form checks it, as far as that can be
done without the form: the prompt is a template that has to read, the APIs
have to be there, and a setting has to be one that agents of that
integration have. The form also asks the AI service which models there are,
which is not asked here: a model name with a typo is only found out on the
next request.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.diagnostics import REDACTED
from homeassistant.const import CONF_LLM_HASS_API, CONF_PROMPT
from homeassistant.exceptions import TemplateError
from homeassistant.helpers import llm
from homeassistant.helpers.template import Template

from .conversation_agents import (
    MODEL_KEYS,
    RECOMMENDED,
    SUBENTRY_KINDS,
    is_credential,
    known_settings,
    model_key,
    shown_value,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# The settings the integration's form shows whether or not the recommended
# settings are on. Every other one is only shown with those off.
_ALWAYS_SHOWN: Final = frozenset({CONF_PROMPT, CONF_LLM_HASS_API, RECOMMENDED})

_NOTHING: Final = "Nothing was changed."

# A setting that is not stored, told apart from one stored as null.
_UNSET: Final = object()


class ChangeRefused(Exception):  # noqa: N818
    """A change that cannot be made, with why, for the model to pass on."""


@dataclass(slots=True)
class PlannedChange:
    """The data a subentry gets, and what differs from what it has."""

    data: dict[str, Any]
    changes: list[JsonObjectType]


def _family(value: Any) -> str:
    """Return the kind of value a setting holds, the way JSON sees it.

    A true or false is not a number, though Python says it is.
    """
    if isinstance(value, bool):
        return "true or false"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "text"
    if isinstance(value, list):
        return "list"
    if isinstance(value, Mapping):
        return "object"
    return type(value).__name__


def _holds_redacted(value: Any) -> bool:
    """Return whether a value carries the mark of a hidden secret, also deep inside."""
    if isinstance(value, str):
        return REDACTED in value
    if isinstance(value, Mapping):
        return any(_holds_redacted(item) for item in value.values())
    if isinstance(value, list):
        return any(_holds_redacted(item) for item in value)
    return False


def _refuse_redacted(key: str, value: Any, current: Any) -> None:
    """Refuse a value that carries the mark of a secret Spook hid.

    The list shows a secret as that mark, also one inside an object. A
    model that edits what it was shown and hands it back would otherwise
    write the mark over the real secret.
    """
    if _holds_redacted(value) and not _holds_redacted(current):
        msg = (
            f"The new {key} holds {REDACTED}, where Spook hid a secret when "
            "it showed it. Writing that would replace the secret. Give the "
            f"whole {key} without it, or change it in the integration's own "
            f"form. {_NOTHING}"
        )
        raise ChangeRefused(msg)


def _checked_prompt(hass: HomeAssistant, prompt: str, current: Any) -> str:
    """Return a prompt that reads as a template, as the form's template field asks."""
    _refuse_redacted(CONF_PROMPT, prompt, current)
    try:
        Template(prompt, hass).ensure_valid()
    except TemplateError as err:
        msg = f"The prompt is a template, and this one does not read: {err}. {_NOTHING}"
        raise ChangeRefused(msg) from err
    return prompt


def _checked_apis(hass: HomeAssistant, api_ids: list[str]) -> list[str]:
    """Return the APIs to select, each once, refusing one that is not there."""
    registered = {api.id: api.name for api in llm.async_get_apis(hass)}
    wanted = list(dict.fromkeys(api_id.strip() for api_id in api_ids))
    if unknown := [api_id for api_id in wanted if api_id not in registered]:
        offered = ", ".join(f"{api_id} ({name})" for api_id, name in registered.items())
        msg = (
            f"There is no LLM API {', '.join(unknown)}. The APIs there are: "
            f"{offered or 'none'}. {_NOTHING}"
        )
        raise ChangeRefused(msg)
    return wanted


def _option_refusal(key: str, known: dict[str, list[Any]]) -> str | None:
    """Return why this agent cannot have a setting, None if it can."""
    if key in (CONF_PROMPT, CONF_LLM_HASS_API):
        return f"Change {key} with its own argument, not under options. {_NOTHING}"
    if is_credential(key):
        return (
            f"{key} looks like a secret, which Spook does not change. Change "
            f"it in the integration's own form. {_NOTHING}"
        )
    if key not in known:
        return (
            f"Agents of this integration have no setting {key}. The ones "
            f"they have: {', '.join(sorted(known)) or 'none'}. {_NOTHING}"
        )
    return None


def _checked_option(
    key: str, value: Any, current: Any, known: dict[str, list[Any]]
) -> None:
    """Refuse a setting this agent cannot have, or a value of the wrong kind.

    The kind is the one the agents of the integration store it as. A
    setting none of them stored yet takes any kind.
    """
    if (refusal := _option_refusal(key, known)) is not None:
        raise ChangeRefused(refusal)
    if value is None:
        return

    _refuse_redacted(key, value, current)

    families = {_family(example) for example in known[key] if example is not None}
    # A model is a name, also when no agent stores one yet to tell by: the
    # integration calls it with text and fails on anything else.
    if key in MODEL_KEYS:
        families = {"text"}
    if families and _family(value) not in families:
        msg = (
            f"{key} takes a {' or '.join(sorted(families))}, not a "
            f"{_family(value)}. {_NOTHING}"
        )
        raise ChangeRefused(msg)


def _model_key(
    current: Mapping[str, Any], known: dict[str, list[Any]], name: str
) -> str:
    """Return under which key this agent keeps its model."""
    if (key := model_key(current)) is not None:
        return key
    if (key := next((key for key in MODEL_KEYS if key in known), None)) is not None:
        return key
    msg = (
        f"{name} keeps no model setting Spook knows. Change the model in the "
        f"integration's own form. {_NOTHING}"
    )
    raise ChangeRefused(msg)


def _changes(
    before: Mapping[str, Any], after: Mapping[str, Any]
) -> list[JsonObjectType]:
    """Return each setting that differs, before and after, without secrets.

    Null for a setting that is not stored: the integration's default.
    """
    return [
        {
            "setting": key,
            "before": shown_value(key, before[key]) if key in before else None,
            "after": shown_value(key, after[key]) if key in after else None,
        }
        for key in sorted({*before, *after})
        if before.get(key, _UNSET) != after.get(key, _UNSET)
    ]


def _with_instructions(
    hass: HomeAssistant, data: dict[str, Any], args: Mapping[str, Any]
) -> None:
    """Put the new prompt and APIs in the data, as the form would store them."""
    if (prompt := args.get(CONF_PROMPT)) is not None:
        data[CONF_PROMPT] = _checked_prompt(hass, prompt, data.get(CONF_PROMPT))

    if (api_ids := args.get(CONF_LLM_HASS_API)) is not None:
        # None selected is no key at all, the way the form stores it.
        if selected := _checked_apis(hass, api_ids):
            data[CONF_LLM_HASS_API] = selected
        else:
            data.pop(CONF_LLM_HASS_API, None)


def _with_options(
    data: dict[str, Any],
    args: Mapping[str, Any],
    known: dict[str, list[Any]],
    name: str,
) -> None:
    """Put the new model and other settings in the data; null removes one."""
    if (model := args.get("model")) is not None:
        data[_model_key(data, known, name)] = model

    for key, value in (args.get("options") or {}).items():
        _checked_option(key, value, data.get(key), known)
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value


def plan_change(
    hass: HomeAssistant,
    entry: ConfigEntry,
    subentry: ConfigSubentry,
    args: Mapping[str, Any],
) -> PlannedChange:
    """Return the data the subentry gets, or raise why it cannot.

    Nothing is changed here: this is what the preview shows, and worked out
    again for the confirmation.
    """
    if (kind := SUBENTRY_KINDS.get(subentry.subentry_type)) is None:
        msg = (
            f"{subentry.title} is a {subentry.subentry_type} subentry, not a "
            f"conversation agent or AI Task. {_NOTHING}"
        )
        raise ChangeRefused(msg)

    if kind != "conversation" and (
        own := next(
            (
                key
                for key in (CONF_PROMPT, CONF_LLM_HASS_API)
                if args.get(key) is not None
            ),
            None,
        )
    ):
        msg = (
            f"{subentry.title} is an AI Task, which has no {own}: it is told "
            f"what to do with each task. {_NOTHING}"
        )
        raise ChangeRefused(msg)

    data = dict(subentry.data)
    _with_instructions(hass, data, args)
    _with_options(
        data, args, known_settings(hass, entry, subentry.subentry_type), subentry.title
    )
    changes = _changes(subentry.data, data)

    # The form only shows the other settings with the recommended ones off,
    # and drops them when somebody saves it with those on.
    if data.get(RECOMMENDED) is True and any(
        change["setting"] not in _ALWAYS_SHOWN for change in changes
    ):
        msg = (
            f"{subentry.title} uses the recommended settings, and its "
            "integration's form drops the model and other settings the next "
            "time somebody saves it like that. Set recommended to false in "
            "options with the same change, as the form does to show them. "
            f"{_NOTHING}"
        )
        raise ChangeRefused(msg)

    return PlannedChange(data=data, changes=changes)
