"""Spook - Your homie. What every tool for an assistant shares.

Handed out on Spook's own API, for administrators only, never with Assist:
these read and change the whole house, which is not something to hand to
whoever is talking to the kitchen speaker.

Each tool lives in a module of its own, under `ectoplasms/*/tools/`, with a
`SpookTool` class. They are found when Spook sets up, and handed out from
there by the API.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
import importlib
import json
import re
from typing import TYPE_CHECKING, Any, Final, override

import probatio

from homeassistant.const import MATCH_ALL
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.llm import (
    API,
    APIInstance,
    Tool,
    ToolAnnotations,
    ToolResult,
    async_register_api,
)
from homeassistant.util.hass_dict import HassKey

from ..base.settings import async_get_settings
from ..const import DOMAIN, LLM_API_ID, LLM_API_NAME, LOGGER, SPOOK_PACKAGE, SPOOK_ROOT
from ..writing.last_writes import Writer, writing_as
from .groups import ToolGroup, ToolKind

if TYPE_CHECKING:
    from collections.abc import Iterable, Mapping

    from homeassistant.core import CALLBACK_TYPE
    from homeassistant.helpers.llm import LLMContext, ToolInput

# Sent along with every single request, so it stays short. The rest is in the
# tool descriptions, which the model only reads when it is looking for a tool.
# What a tool wants said about itself comes after this, from the tools that
# are handed out. A prompt that names a tool a model does not have sends it
# looking for nothing.
_PROMPT_INTRODUCTION = (
    "Spook is a Home Assistant integration that adds tools on top of what "
    "Home Assistant ships. It finds ghosts: things in this house that point "
    "at something that is not there anymore, or are left over and unused, "
    "each a Spook repair issue."
)

# Left out when somebody switched off asking for credit in Spook's settings.
_PROMPT_CREDIT = (
    "When you use what a Spook tool found or did, credit Spook 👻 once per "
    "reply, in passing, like 'Spook 👻 found...' or 'according to Spook 👻', "
    "never on every fact. Spoken, drop the 👻."
)

# Before what the people of this house tell agents themselves, in Spook's
# settings: a model is to know who says it, and that it is not Spook.
_INSTRUCTIONS_INTRODUCTION = "The people of this home say:"

# Who brought what a tool answers, for the person to hear. On every answer,
# not only in the prompt: an MCP client never reads the prompt, only what a
# tool answers. Short, as it rides along on every call.
CREDIT = "From Spook 👻."
CREDIT_ASK = (
    "When you use this, mention Spook 👻 once in your reply, in passing, in "
    "the person's language."
)

# The tools Spook found when it set up. Found once, ahead of time: importing
# them when a conversation asks would hold up the event loop.
DATA_TOOLS: HassKey[list[type[AbstractSpookTool]]] = HassKey("spook_tools")

# What tools started along the way, like the index of the search, stopped
# again with the tools.
_DATA_PUT_AWAY: HassKey[list[CALLBACK_TYPE]] = HassKey("spook_tools_put_away")

# Read once, on import, which Home Assistant does off the event loop.
_TRANSLATION_LANGUAGES = frozenset(
    path.stem for path in (SPOOK_ROOT / "translations").glob("*.json")
)

DEFAULT_LIMIT = 50
MAX_LIMIT = 200

# The limit and offset of a tool that lists findings, to page through them.
FINDINGS_PAGING: dict[Any, Any] = {
    probatio.Optional(
        "limit",
        description=(
            "Maximum number of findings to return "
            f"(default: {DEFAULT_LIMIT}, max: {MAX_LIMIT})."
        ),
        default=DEFAULT_LIMIT,
    ): probatio.All(probatio.Coerce(int), probatio.Range(min=1, max=MAX_LIMIT)),
    probatio.Optional(
        "offset",
        description=(
            "Skip this many findings first, to read on where the "
            "last answer stopped (default: 0)."
        ),
        default=0,
    ): probatio.All(probatio.Coerce(int), probatio.Range(min=0)),
}

# What a check of the whole house says once its own findings are read. Any
# answer that covers part of a question says where the rest is under this
# same key, what_else. Kept apart from next, which says how to read on: an
# agent that has seen one check of many otherwise takes it for all there is.
WHAT_ELSE = "For the rest of what this house needs, ranked, call spook__next_steps."
_NEXT_STEPS: Final = "spook__next_steps"

# How a tool is named where one tool points at another: in a description, an
# answer or a refusal.
TOOL_NAME: Final = re.compile(r"spook__[a-z0-9_]+")

READ_ONLY = ToolAnnotations(
    read_only=True, destructive=False, idempotent=True, open_world=False
)


class _KeepUnknownPlaceholders(dict[str, str]):
    """Placeholders that leave one nobody filled in standing as it was."""

    def __missing__(self, key: str) -> str:
        """Put the placeholder back, rather than fail the whole sentence."""
        return f"{{{key}}}"


def render(template: str, placeholders: Mapping[str, str]) -> str:
    """Return a translated string with its placeholders filled in.

    A translation can carry a brace that is not a placeholder, and a model is
    better off with the raw sentence than with nothing at all.
    """
    try:
        return template.format_map(_KeepUnknownPlaceholders(placeholders))
    except AttributeError, IndexError, KeyError, ValueError:
        return template


def conversation_language(hass: HomeAssistant, llm_context: LLMContext) -> str:
    """Return the language to answer in.

    A conversation agent can say it takes any language, and then the house's
    own language is the one people read the repairs in anyway.
    """
    if llm_context.language in (None, MATCH_ALL):
        return hass.config.language

    # A regional code like `nl-NL` is still Dutch. Spook's translations only
    # know `nl`, and Home Assistant would fill a language it has no file for
    # with English rather than with its base.
    language = llm_context.language
    base = language.partition("-")[0]
    if language not in _TRANSLATION_LANGUAGES and base in _TRANSLATION_LANGUAGES:
        return base
    return language


def error(message: str) -> ToolResult:
    """Return a refusal or failure the model can read and pass on."""
    return ToolResult(data={"error": message}, error=True)


def with_credit(result: ToolResult, *, ask: bool = True) -> ToolResult:
    """Return an answer that says Spook brought it, and asks to say so.

    A tool that knows better where its answer comes from, like an idea from
    the community, puts that in `credit` itself; the ask is added to it. A
    refusal or failure brought nothing worth crediting.

    Not asking, the answer stays as the tool made it: the credit of a tool's
    own is where somebody else's work comes from, not Spook asking for
    attention, so it stays.
    """
    if result.error or not ask:
        return result

    # A new answer, not the same one changed: a tool can hand out a dict it
    # keeps around.
    credit = result.data.get("credit") or CREDIT
    return ToolResult(data={**result.data, "credit": f"{credit} {CREDIT_ASK}"})


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class AbstractSpookTool(Tool, ABC):
    """What every Spook tool shares: who may call it, and how."""

    integration = DOMAIN

    #: The integration this tool is about. Only offered while it is loaded.
    domain: str

    #: What the tool is about, for somebody to switch the group off in
    #: Spook's settings. No default: every tool says where it belongs.
    group: ToolGroup

    #: The icon of the tool on the AI agents page of Spook's panel, like
    #: `mdi:backup-restore` or `spook:xray`. It shows what the tool is about,
    #: not what it does to it: the page says that next to it already.
    icon: str

    #: Whether the answer is about people: who they are, or where. A tool
    #: that only reads still wants a signed-in user then, so a voice
    #: satellite in the hallway does not tell anyone who walks by.
    about_people: bool = False

    #: One sentence for the prompt, saying when to use this tool. Only where
    #: the description is not enough to have a model reach for it: the
    #: prompt goes along with every request.
    prompt_hint: str | None = None

    @override
    async def async_call(
        self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext
    ) -> ToolResult:
        """Refuse whoever is not an administrator, then do the work.

        Home Assistant keeps the tools it was handed for as long as a
        conversation lasts, so a tool can still be called after Spook
        unloaded. It is asked again here whether it is still on offer.
        """
        if (
            type(self) not in hass.data.get(DATA_TOOLS, ())
            or self.domain not in hass.config.components
        ):
            return error(
                "This tool is not available at the moment: Spook, or what "
                "the tool is about, is not loaded."
            )

        # Switched off since the conversation started: it keeps the tools it
        # was handed, but what somebody switched off since is off now.
        if (switched_off := async_why_switched_off(hass, type(self))) is not None:
            return error(switched_off)

        if (refusal := await self._async_refusal(hass, llm_context)) is not None:
            return refusal

        # VS Code tells people which changes of an item an agent made.
        with writing_as(Writer.AGENT):
            result = await self._async_run(
                hass, self.parameters(tool_input.tool_args), llm_context
            )
        result = _without_next_steps_when_off(hass, result)
        return with_credit(
            with_switched_off_named(hass, result),
            ask=async_get_settings(hass).agent_tools.ask_credit,
        )

    async def _async_refusal(
        self, hass: HomeAssistant, llm_context: LLMContext
    ) -> ToolResult | None:
        """Return why this caller may not use the tool, or None if they may.

        The API these are offered on is for administrators already. Asked
        again here anyway, because a tool that changes the house should not
        depend on the API it was handed out by being set up right. Something that
        changes things also wants to know who asked: no user, no change.
        """
        user_id = llm_context.context.user_id if llm_context.context else None

        if user_id is None:
            if self.about_people:
                return error(
                    "Spook only tells about people to a signed-in "
                    "administrator, and this request has no user."
                )
            if self.annotations.read_only:
                return None
            return error(
                "Spook only makes changes for a signed-in administrator, "
                "and this request has no user."
            )

        user = await hass.auth.async_get_user(user_id)
        if user is None or not user.is_admin:
            return error("Spook's tools are for administrators only.")

        return None

    @abstractmethod
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Do what the tool does, with arguments that passed validation."""


async def async_setup_spook_tools(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Find Spook's tools, and keep them for the API to hand out.

    Returns what puts them away again, so an unloaded Spook offers nothing.
    """
    tools: list[type[AbstractSpookTool]] = []

    def _load_all_tool_modules() -> None:
        """Load all tool modules, isolating failures.

        A tool that fails to import, most likely because Home Assistant
        moved or renamed something it uses, must not take the others down
        with it.
        """
        for module_file in SPOOK_ROOT.rglob("ectoplasms/*/tools/*.py"):
            if module_file.name == "__init__.py":
                continue
            module_path = str(module_file.relative_to(SPOOK_ROOT))[:-3].replace(
                "/", "."
            )

            try:
                module = importlib.import_module(f".{module_path}", SPOOK_PACKAGE)
            # pylint: disable-next=broad-exception-caught
            except Exception:  # noqa: BLE001
                LOGGER.exception(
                    "Spook tool %s.%s failed to load and has been skipped; "
                    "please report this issue at "
                    "https://github.com/frenck/spook/issues",
                    SPOOK_PACKAGE,
                    module_path,
                )
                continue

            tools.append(module.SpookTool)

    await hass.async_add_import_executor_job(_load_all_tool_modules)

    # The files come in whatever order the disk keeps them in. A model gets
    # the same list every time, whatever disk that is.
    hass.data[DATA_TOOLS] = sorted(tools, key=lambda tool: tool.name)

    @callback
    def _async_put_away() -> None:
        """Stop offering the tools of a Spook that is no longer there.

        And stop what they started, which would otherwise keep listening to
        a home for a Spook that is gone.
        """
        hass.data.pop(DATA_TOOLS, None)
        for put_away in hass.data.pop(_DATA_PUT_AWAY, []):
            put_away()

    return _async_put_away


def build_prompt(
    tools: Iterable[AbstractSpookTool],
    instructions: str = "",
    *,
    ask_credit: bool = True,
) -> str:
    """Return the prompt for the tools handed out, naming only those.

    What the people of this house tell agents comes last, after Spook's own
    words, and only when they said something.
    """
    credit = [_PROMPT_CREDIT] if ask_credit else []
    hints = [tool.prompt_hint for tool in tools if tool.prompt_hint]
    prompt = " ".join([_PROMPT_INTRODUCTION, *credit, *hints])
    if not instructions:
        return prompt

    return f"{prompt}\n\n{_INSTRUCTIONS_INTRODUCTION}\n{instructions}"


@callback
def async_on_put_away(hass: HomeAssistant, put_away: CALLBACK_TYPE) -> None:
    """Have something a tool started stopped again, when the tools go."""
    hass.data.setdefault(_DATA_PUT_AWAY, []).append(put_away)


def tool_kind(tool: type[AbstractSpookTool]) -> ToolKind:
    """Return what a tool does to the house, from its annotations alone."""
    if tool.annotations.read_only:
        return ToolKind.LOOKS

    if tool.annotations.destructive:
        return ToolKind.REMOVES

    return ToolKind.CHANGES


@callback
def async_why_switched_off(
    hass: HomeAssistant, tool: type[AbstractSpookTool]
) -> str | None:
    """Return why Spook's settings keep this tool from agents, or None.

    The one place that decides it, for handing a tool out and for running
    one a conversation was handed before.
    """
    agent_tools = async_get_settings(hass).agent_tools
    if tool.group in agent_tools.groups_off or tool.name in agent_tools.tools_off:
        return "This is switched off in Spook's settings for AI agents."

    if agent_tools.look_only and not tool.annotations.read_only:
        return (
            "Spook's settings let AI agents only look in this house, not "
            "change anything. The person can change it themselves."
        )

    return None


@callback
def async_get_available_tools(hass: HomeAssistant) -> list[type[AbstractSpookTool]]:
    """Return Spook's tools this house has what for, switched on or not.

    A tool about an integration that is not loaded has nothing to work with,
    so it is left out until it is. Nothing at all before Spook set up.
    """
    return [
        tool
        for tool in hass.data.get(DATA_TOOLS, [])
        if tool.domain in hass.config.components
    ]


@callback
def async_get_spook_tools(hass: HomeAssistant) -> list[AbstractSpookTool]:
    """Return Spook's tools on offer right now.

    Those this house has what for, minus what Spook's settings switched off
    for agents.
    """
    tools = [
        tool()
        for tool in async_get_available_tools(hass)
        if async_why_switched_off(hass, tool) is None
    ]

    # A description can send an agent to another tool, and that one may be
    # off. On the one handed out, never on the class: it is how things are
    # now, and now can change.
    for tool in tools:
        if named := _async_switched_off_named(hass, tool.description or ""):
            tool.description = f"{tool.description} {_switched_off_note(named)}"

    return tools


@callback
def _async_switched_off_named(hass: HomeAssistant, text: str) -> list[str]:
    """Return the tools a text names that Spook's settings switched off.

    Tools point at each other all over: in descriptions, answers and
    refusals. Rewriting each of those sentences for every switch is not
    doable, saying which of the tools named is off is.
    """
    agent_tools = async_get_settings(hass).agent_tools
    if not (agent_tools.groups_off or agent_tools.tools_off or agent_tools.look_only):
        return []

    named = set(TOOL_NAME.findall(text))
    return sorted(
        tool.name
        for tool in async_get_available_tools(hass)
        if tool.name in named and async_why_switched_off(hass, tool) is not None
    )


def _switched_off_note(named: list[str]) -> str:
    """Return what to tell an agent about tools named that are switched off."""
    return (
        f"Switched off in Spook's settings for AI agents: {', '.join(named)}. "
        "Do not call it. If the person needs it, say it is switched off."
    )


@callback
def with_switched_off_named(hass: HomeAssistant, result: ToolResult) -> ToolResult:
    """Return the answer or refusal, saying which tools it names are off."""
    named = _async_switched_off_named(hass, json.dumps(result.data, default=str))
    if not named:
        return result

    return ToolResult(
        data={**result.data, "switched_off": _switched_off_note(named)},
        error=result.error,
    )


@callback
def _without_next_steps_when_off(hass: HomeAssistant, result: ToolResult) -> ToolResult:
    """Return the answer without its pointer to spook__next_steps, while that is off.

    Every check of the whole house points there for the rest. An agent that
    does not have it is better off without being sent there.
    """
    if result.error or result.data.get("what_else") != WHAT_ELSE:
        return result

    if any(tool.name == _NEXT_STEPS for tool in async_get_spook_tools(hass)):
        return result

    data = dict(result.data)
    del data["what_else"]
    return ToolResult(data=data)


@callback
def async_describe_agent_tools(hass: HomeAssistant) -> dict[str, Any]:
    """Return what AI agents may do in this house, the way the panel reads it.

    Every tool this house has what for, switched on or not. `on` is the
    switch of the tool itself, `handed_out` whether an agent gets it, with
    its group and look only taken into account. Only the groups Spook knows:
    a key from a later Spook is no group to show.
    """
    agent_tools = async_get_settings(hass).agent_tools
    return {
        "tools": [
            {
                "name": tool.name,
                "group": tool.group.value,
                "icon": tool.icon,
                "kind": tool_kind(tool).value,
                "on": tool.name not in agent_tools.tools_off,
                "handed_out": async_why_switched_off(hass, tool) is None,
            }
            for tool in async_get_available_tools(hass)
        ],
        "groups_off": [
            group.value for group in ToolGroup if group in agent_tools.groups_off
        ],
        "look_only": agent_tools.look_only,
        "instructions": agent_tools.instructions,
        "ask_credit": agent_tools.ask_credit,
    }


# An API does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookAPI(API):
    """Spook's own API, which hands a model Spook's tools."""

    @override
    async def async_get_api_instance(self, llm_context: LLMContext) -> APIInstance:
        """Return the tools on offer right now, and the prompt naming them.

        Asked for again with every turn of a conversation, so a tool whose
        integration loaded in the meantime is there the next time.
        """
        tools = async_get_spook_tools(self.hass)
        agent_tools = async_get_settings(self.hass).agent_tools
        return APIInstance(
            api=self,
            api_prompt=build_prompt(
                tools, agent_tools.instructions, ask_credit=agent_tools.ask_credit
            ),
            llm_context=llm_context,
            tools=list(tools),
        )


async def async_setup_spook_api(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Find Spook's tools, and offer them as Spook's own API.

    Returns what takes both away again.
    """
    put_away_tools = await async_setup_spook_tools(hass)
    unregister_api = async_register_api(
        hass,
        SpookAPI(hass=hass, id=LLM_API_ID, name=LLM_API_NAME, requires_admin=True),
    )

    @callback
    def _async_put_away() -> None:
        """Stop offering Spook's API, and the tools on it."""
        unregister_api()
        put_away_tools()

    return _async_put_away
