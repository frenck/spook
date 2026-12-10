"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import AddonsOptions, AddonState
import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....system.apps import (
    MASK,
    AbstractSpookAppTool,
    async_resolve_installed_app,
    contains_mask,
    mask_options,
    mask_value,
    named_secret,
    secret_values,
    supervisor_failure,
    supervisor_message,
)

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import AddonsConfigValidate, InstalledAddonComplete

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType


def _nodes(schema: Sequence[Mapping[str, Any]] | None) -> dict[str, Mapping[str, Any]]:
    """Return the nodes of an app's schema by the name of their option."""
    return {
        node["name"]: node
        for node in schema or ()
        if isinstance(node, dict) and "name" in node
    }


def _unknown(
    values: Mapping[str, Any],
    schema: Sequence[Mapping[str, Any]] | None,
    prefix: str = "",
) -> list[str]:
    """Return the options the app's schema does not have, by their path.

    The Supervisor drops those without a word when it saves, so they would
    be gone while the answer says saved. Asked here, in groups and lists of
    groups too.
    """
    nodes = _nodes(schema)
    unknown: list[str] = []
    for name, value in values.items():
        path = f"{prefix}{name}"
        if (node := nodes.get(name)) is None:
            unknown.append(path)
            continue

        nested = node.get("schema")
        if node.get("type") != "schema" or nested is None:
            continue
        if isinstance(value, dict):
            unknown.extend(_unknown(value, nested, f"{path}."))
        elif isinstance(value, list):
            for index, item in enumerate(value):
                if isinstance(item, dict):
                    unknown.extend(_unknown(item, nested, f"{path}[{index}]."))
    return unknown


class _RefusedError(Exception):
    """Options that can not be saved, with why: said as it is, nothing saved."""


def _check_app(info: InstalledAddonComplete, given: Mapping[str, Any]) -> None:
    """Raise _RefusedError when these options can not be saved for this app."""
    if info.schema is None:
        msg = (
            f"{info.name} ({info.slug}) does not describe its options, and "
            "the Supervisor saves no option for an app like that. Its options "
            "can only change in its own files."
        )
        raise _RefusedError(msg)
    if unknown := _unknown(given, info.schema):
        msg = (
            f"{info.name} ({info.slug}) has no option {', '.join(unknown)}. "
            "The Supervisor would drop it without a word. spook__app_info "
            "lists the options it has."
        )
        raise _RefusedError(msg)


def _secret_field(name: str, node: Mapping[str, Any] | None) -> bool:
    """Return whether a field of a group can hold a secret, by schema or name."""
    if node is not None and node.get("format") == "password":
        return True
    return named_secret(name)


def _same_item(
    given: Mapping[str, Any],
    current: Mapping[str, Any],
    shown: Mapping[str, Any],
    nodes: Mapping[str, Mapping[str, Any]],
) -> bool:
    """Return whether an item of a list is the one at its place now.

    By every field that is not a secret: those are the ones the assistant
    saw, and sent back as they were. One with no such field can not be
    told apart from another.
    """
    compared = [
        name
        for name in {*given, *current}
        if not contains_mask(given.get(name))
        and not contains_mask(shown.get(name))
        and not _secret_field(name, nodes.get(name))
    ]
    return bool(compared) and all(
        given.get(name) == current.get(name) for name in compared
    )


def _keep_group(
    given: Mapping[str, Any],
    current: Mapping[str, Any],
    shown: Mapping[str, Any],
    nodes: Mapping[str, Mapping[str, Any]],
    path: str,
) -> dict[str, Any]:
    """Return a group with every mask in it swapped for the secret there now.

    A secret that is set now and left out of the group is refused: the
    Supervisor replaces a group whole, so it would be cleared without a
    word.
    """
    for name in current:
        if name in given or not contains_mask(shown.get(name)):
            continue
        node = nodes.get(name) or {}
        clearing = (
            f"Send the mask '{MASK}' to keep it."
            if node.get("required") or node.get("lengthMin")
            else f"Send the mask '{MASK}' to keep it, or an empty string to clear it."
        )
        msg = f"{path}{name} is left out, and holds a secret now. {clearing}"
        raise _RefusedError(msg)

    return {
        name: _keep(
            value,
            current.get(name),
            shown.get(name),
            nodes.get(name),
            f"{path}{name}",
        )
        for name, value in given.items()
    }


def _keep_list(
    given: list[Any],
    current: list[Any],
    shown: list[Any],
    node: Mapping[str, Any] | None,
    path: str,
) -> list[Any]:
    """Return a list with every mask in it swapped for the secret there now.

    An item of a group keeps the secrets of the item at its place now, only
    when it is that item: a list that was reordered, or lost one, would
    otherwise hand an item the password of another.
    """
    if not any(isinstance(item, dict) for item in given):
        if not contains_mask(given):
            return given

        # Plain secrets have nothing to tell them apart by. Only the list
        # as it was shown, with new ones after it, is clear.
        head = len(shown)
        if given[:head] == shown and not contains_mask(given[head:]):
            return [*current, *given[head:]]
        msg = (
            f"{path} holds the mask in a list of secrets that changed. Spook "
            "can not tell which secret is which. Give the list with the real "
            "values, or the list as it was shown with new ones at the end."
        )
        raise _RefusedError(msg)

    nodes = _nodes(node.get("schema") if node is not None else None)
    kept: list[Any] = []
    for index, item in enumerate(given):
        item_path = f"{path}[{index}]"
        if (
            isinstance(item, dict)
            and index < len(current)
            and isinstance(current[index], dict)
            and isinstance(shown[index], dict)
            and _same_item(item, current[index], shown[index], nodes)
        ):
            kept.append(
                _keep_group(item, current[index], shown[index], nodes, f"{item_path}.")
            )
        elif contains_mask(item):
            msg = (
                f"{item_path} holds the mask, but is not the item at that place "
                "now: one of its other fields differs, the list was reordered "
                "or lost an item, or it has nothing but secrets to tell it "
                "by. Spook will not guess whose secret it is. Give its real "
                "values."
            )
            raise _RefusedError(msg)
        else:
            kept.append(item)
    return kept


def _keep(
    given: Any,
    current: Any,
    shown: Any,
    node: Mapping[str, Any] | None,
    path: str,
) -> Any:
    """Return an option as it is saved: every mask in it the secret there now.

    `shown` is the current value as the assistant saw it, masked.
    """
    if given == shown:
        # Sent back as it was shown: it stays as it is.
        return current

    nested = _nodes(node.get("schema") if node is not None else None)
    if (
        isinstance(given, dict)
        and isinstance(current, dict)
        and isinstance(shown, dict)
    ):
        return _keep_group(given, current, shown, nested, f"{path}.")
    if (
        isinstance(given, list)
        and isinstance(current, list)
        and isinstance(shown, list)
    ):
        return _keep_list(given, current, shown, node, path)

    if contains_mask(given):
        msg = (
            f"{path} holds the mask, but there is no secret there now to keep. "
            "Give the real value."
        )
        raise _RefusedError(msg)
    return given


def _keep_secrets(
    given: Mapping[str, Any],
    current: Mapping[str, Any],
    schema: Sequence[Mapping[str, Any]] | None,
) -> dict[str, Any]:
    """Return the options given, every mask in them the secret there now.

    Raises _RefusedError, naming the option, for a mask that can not be
    worked out, or a secret left out of a group or a list item.
    """
    shown = mask_options(current, schema)
    nodes = _nodes(schema)
    return {
        name: _keep(value, current.get(name), shown.get(name), nodes.get(name), name)
        for name, value in given.items()
    }


def _merged(info: InstalledAddonComplete, given: Mapping[str, Any]) -> dict[str, Any]:
    """Return the app's options with the ones given, as they are saved.

    Raises _RefusedError, with why, for options that can not be saved.
    """
    _check_app(info, given)
    return {**info.options, **_keep_secrets(given, info.options, info.schema)}


def _saved(
    before: Mapping[str, Any],
    after: InstalledAddonComplete,
    given: Mapping[str, Any],
    validation: AddonsConfigValidate,
) -> JsonObjectType:
    """Return what was saved: each option given before and after, masked.

    Whether it changed is said apart, as a masked secret looks the same
    before and after.
    """
    nodes = _nodes(after.schema)
    data: JsonObjectType = {
        "slug": after.slug,
        "name": after.name,
        "saved": True,
        "options": {
            name: {
                "before": mask_value(name, before.get(name), nodes.get(name)),
                "after": mask_value(name, after.options.get(name), nodes.get(name)),
                "changed": before.get(name) != after.options.get(name),
            }
            for name in given
        },
    }

    if validation.pwned:
        data["pwned_note"] = (
            "A password in these options is in a public list of leaked "
            "passwords. The Supervisor saved it anyway, as it does from the "
            "app's page. Change it for one that is not."
        )
    elif validation.pwned is None:
        data["pwned_note"] = (
            "The Supervisor could not check the passwords against the list "
            "of leaked ones this time."
        )

    if after.state == AddonState.STARTED:
        data["restart_note"] = (
            f"{after.name} is running and reads its options when it starts. "
            "It needs a restart for this to apply: the Home Assistant action "
            "hassio.app_restart, or Restart on the app's page."
        )
    return data


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Set options on the Configuration tab of one installed app."""

    name = "spook__app_set_options"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:tune"
    title = "Set the options of an app"
    description = (
        "Set options of one installed Home Assistant app (formerly add-on), "
        "the ones on its Configuration tab. Use it when someone wants to "
        "configure an app or add-on or change its options, like a port, a "
        "password or a list of devices. For start on boot, watchdog or "
        "sidebar, use spook__app_set_settings instead. Only the options given "
        "change: each replaces the whole value of that option, so a group or a "
        "list is given in full. To keep a secret, send its mask ('**********') "
        "back as spook__app_info showed it: that keeps the secret there now, "
        "in a group by its field, in a list by its place when every other "
        "field is the same. A secret left out of a group or a list item is "
        "refused, not cleared. The Supervisor checks the result against the "
        "app's schema first; when it says no, nothing is saved and its reason "
        "comes back. An option the app does not have is refused. Answers with "
        "each option before and after, secrets masked. The app reads its "
        "options when it starts: a running app needs a restart for the change "
        "to apply, which this tool does not do."
    )
    # Only what is given changes, and the same change twice is the same app.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    doing = "set the app's options"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "app",
                description=(
                    "The app, by its slug like 'core_mosquitto' (preferred), "
                    "or by its name like 'Mosquitto broker'."
                ),
            ): str,
            probatio.Required(
                "options",
                description=(
                    "The options to set, by name, like {'log_level': 'debug'}. "
                    "Options left out keep their value. A secret sent as its "
                    "mask '**********' keeps its value."
                ),
            ): dict,
        }
    )

    @override
    async def _async_run_with(
        self,
        hass: HomeAssistant,
        client: SupervisorClient,
        args: dict[str, Any],
        llm_context: LLMContext,
    ) -> ToolResult:
        """Check the change with the Supervisor, then save it and read it back."""
        given: dict[str, Any] = args["options"]
        if not given:
            return error("Nothing to change: give at least one option. Nothing saved.")

        app = await async_resolve_installed_app(client, args["app"])
        info = await client.addons.addon_info(app.slug)
        try:
            merged = _merged(info, given)
        except _RefusedError as err:
            return error(f"{err} Nothing saved.")

        current = info.options
        # Whatever the Supervisor says goes through these too: it quotes the
        # options it checked, raw.
        secrets = secret_values(current, info.schema) | secret_values(
            merged, info.schema
        )

        validation = await client.addons.addon_config_validate(app.slug, merged)
        if not validation.valid:
            reason = supervisor_message(validation.message, secrets)
            return error(
                f"The Supervisor did not take these options for {info.name}: "
                f"{reason or 'no reason given'}. Nothing saved."
            )

        # Asked again after the check: someone may have saved in the
        # meantime, and this would overwrite that with what was read before.
        # Nothing waits between this comparison and the save.
        if (await client.addons.addon_info(app.slug)).options != current:
            return error(
                f"The options of {info.name} changed while these were being "
                "checked. Nothing saved. Read the app again and ask again."
            )
        try:
            await client.addons.set_addon_options(
                app.slug, AddonsOptions(config=merged)
            )
        except SupervisorError as err:
            return supervisor_failure(err, self.doing, secrets)

        after = await client.addons.addon_info(app.slug)
        return ToolResult(data=_saved(current, after, given, validation))
