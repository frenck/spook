"""Spook - Your homie.

Uninstalling an app, in two steps, the way `spook__remove_config_entry`
removes an entry: the first call shows what goes and what uses it, with a
confirm token. The second works all of it out again, and only uninstalls
when the token is still the same.

What uses an app, as far as Home Assistant knows:

- The device Home Assistant's Supervisor integration keeps for it, with
  the entities on it. Once the app is gone, that integration removes the
  device itself at its next update, and the device registry removes the
  entities with it. See `async_remove_devices_from_dev_reg` in its
  coordinator.
- Every integration set up from the app's discovery, like MQTT from the
  Mosquitto broker. Those talk to the app, and stop working without it.
  When the app goes, the Supervisor drops its discovery messages and tells
  Home Assistant, which removes an entry set up from one only when the
  entry's unique ID is the discovery's ID. See `async_process_del` in its
  discovery. Every other entry stays.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Final, override

from aiohasupervisor.models import AddonState, AddonsUninstall
import probatio

from homeassistant.config_entries import SOURCE_HASSIO
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import ToolGroup, error
from ....system.apps import DOMAIN, AbstractSpookAppTool, async_resolve_installed_app
from ....usage.registry_removing import CONFIRM_FIELDS, async_usages_removal

if TYPE_CHECKING:
    from aiohasupervisor import SupervisorClient
    from aiohasupervisor.models import InstalledAddonComplete

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext
    from homeassistant.util.json import JsonObjectType

    from ....usage.registry_removing import Removal

#: Where a person uninstalls an app whose list is too long to show.
_ELSEWHERE: Final = "Uninstall it on its page under Settings > Apps instead."

#: Why a confirm is refused: the house moved on since the list was shown.
_NOT_WHAT_WAS_SHOWN: Final = (
    "The app, or what uses it, is not what the list with this confirm token "
    "showed: its state or version changed, remove_config is not the same, "
    "a device, an entity or a place using one was added, changed or "
    "removed since, or the token is of another list. Nothing was "
    "uninstalled. List again without confirm, show the person that list, "
    "and confirm with its token."
)

#: Why a confirm is refused: something joined while Spook was looking.
_CHANGED_WHILE_LOOKING: Final = (
    "A device, an entity or an integration set up from the app joined or "
    "left while Spook looked for what uses them, so the list is already out "
    "of date. Nothing was uninstalled. List again without confirm, show the "
    "person that list, and confirm with its token."
)

#: The version of the discovery keys Home Assistant's Supervisor integration
#: hands out: the discovery's ID, as hex.
_DISCOVERY_KEY_VERSION: Final = 1


@dataclass(frozen=True, slots=True)
class _Found:
    """What uses the app in Home Assistant, at one moment."""

    #: The device the Supervisor integration keeps for the app, if it has one.
    device: dr.DeviceEntry | None
    #: The config entries set up from the app's discovery.
    entries: list[ConfigEntry]
    #: The IDs of the app's discovery messages, as hex.
    discovery_ids: frozenset[str]


def _discovered_from(
    hass: HomeAssistant, discovery_ids: frozenset[str]
) -> list[ConfigEntry]:
    """Return the config entries set up from one of these discoveries."""
    return [
        entry
        for entry in hass.config_entries.async_entries()
        if any(
            key.version == _DISCOVERY_KEY_VERSION and key.key in discovery_ids
            for key in entry.discovery_keys.get(DOMAIN, ())
        )
    ]


def _find(hass: HomeAssistant, slug: str, discovery_ids: frozenset[str]) -> _Found:
    """Return the app's device, and the config entries set up from it."""
    device = dr.async_get(hass).async_get_device(identifiers={(DOMAIN, slug)})
    return _Found(
        device=device,
        entries=_discovered_from(hass, discovery_ids),
        discovery_ids=discovery_ids,
    )


def _entities_of_device(hass: HomeAssistant, device_id: str) -> list[str]:
    """Return the entity IDs on a device, disabled ones too."""
    return [
        entity.entity_id
        for entity in er.async_entries_for_device(
            er.async_get(hass), device_id, include_disabled_entities=True
        )
    ]


def _entities_of_entry(hass: HomeAssistant, entry_id: str) -> list[str]:
    """Return the entity IDs of a config entry."""
    return [
        entity.entity_id
        for entity in er.async_entries_for_config_entry(er.async_get(hass), entry_id)
    ]


def _look(
    hass: HomeAssistant, slug: str, discovery_ids: frozenset[str]
) -> tuple[list[Any], list[str]]:
    """Return the devices and entities that use the app, in Home Assistant."""
    device_registry = dr.async_get(hass)
    found = _find(hass, slug, discovery_ids)

    devices: dict[str, Any] = {}
    entity_ids: set[str] = set()
    if found.device is not None:
        devices[found.device.id] = found.device
        entity_ids.update(_entities_of_device(hass, found.device.id))
    for entry in found.entries:
        for device in dr.async_entries_for_config_entry(
            device_registry, entry.entry_id
        ):
            devices.setdefault(device.id, device)
        entity_ids.update(_entities_of_entry(hass, entry.entry_id))
    return list(devices.values()), sorted(entity_ids)


def _device_row(hass: HomeAssistant, device: dr.DeviceEntry | None) -> JsonObjectType:
    """Return the app's own device, the way the list shows it."""
    if device is None:
        return {"device_id": None, "entities": 0}
    return {
        "device_id": device.id,
        "name": device.name_by_user or device.name,
        "entities": len(_entities_of_device(hass, device.id)),
    }


def _removed_with_the_app(entry: ConfigEntry, found: _Found) -> bool:
    """Return whether Home Assistant removes the entry itself, once the app goes.

    Only one whose unique ID is the ID of the app's discovery.
    """
    return entry.source == SOURCE_HASSIO and entry.unique_id in found.discovery_ids


def _entry_rows(hass: HomeAssistant, found: _Found) -> list[JsonObjectType]:
    """Return the config entries set up from the app, the way the list shows them.

    Not their state: one that retries now and then would hand out a new
    confirm token every few minutes, for a house that did not change.
    """
    device_registry = dr.async_get(hass)
    return [
        {
            "entry_id": entry.entry_id,
            "integration": entry.domain,
            "title": entry.title,
            "devices": len(
                dr.async_entries_for_config_entry(device_registry, entry.entry_id)
            ),
            "entities": len(_entities_of_entry(hass, entry.entry_id)),
            "removed_with_the_app": _removed_with_the_app(entry, found),
        }
        for entry in found.entries
    ]


def _app_row(info: InstalledAddonComplete) -> JsonObjectType:
    """Return the app, the way the list shows it."""
    return {
        "slug": info.slug,
        "name": info.name,
        "version": info.version,
        "state": str(info.state),
        "running": info.state == AddonState.STARTED,
    }


def _what_goes(*, remove_config: bool) -> JsonObjectType:
    """Return what uninstalling deletes, as the Supervisor does it."""
    config_folder = (
        "Deleted too: remove_config is true. That is the app's own folder "
        "under addon_configs, if it has one."
        if remove_config
        else (
            "Kept: remove_config is false. That is the app's own folder under "
            "addon_configs, if it has one. remove_config true deletes it too."
        )
    )
    return {
        "data": (
            "Deleted: everything the app keeps in its own data folder, its "
            "/data. That can not be undone. Only a backup that holds this app "
            "brings it back: spook__create_backup makes one first."
        ),
        "config_folder": config_folder,
        "remove_config": remove_config,
    }


def _uses(
    hass: HomeAssistant, found: _Found, entries: list[JsonObjectType]
) -> JsonObjectType:
    """Return what in Home Assistant uses the app, and what happens to it."""
    data: JsonObjectType = {
        "app_device": _device_row(hass, found.device),
        "discovered_config_entries": entries,
    }
    if found.device is not None:
        data["app_device_note"] = (
            "Home Assistant's Supervisor integration removes this device, and "
            "the entities on it, by itself once the app is gone."
        )
    if entries:
        data["discovered_config_entries_note"] = (
            "These integrations were set up from this app's discovery and "
            "talk to it. They stop working once it is gone. Home Assistant "
            "removes those with removed_with_the_app true by itself; the "
            "others stay, failing, until somebody removes them."
        )
    return data


def _after(found: _Found, removal: Removal) -> str:
    """Return what happened, and what is left to do."""
    steps = []
    if found.device is not None:
        steps.append(
            "Home Assistant's Supervisor integration removes the app's device "
            "and its entities at its next update. Spook did not remove them"
        )

    staying = [
        entry for entry in found.entries if not _removed_with_the_app(entry, found)
    ]
    if staying:
        steps.append(
            f"{len(staying)} integration entries set up from the app stay, "
            "and can no longer reach it. spook__remove_config_entry removes "
            "one the person no longer wants"
        )

    if places := removal.places():
        steps.append(
            f"{places} places used its devices or entities, and now use "
            "something unavailable or gone. spook__list_ghosts lists those "
            "once Spook looked again"
        )

    if not steps:
        return "Nothing in Home Assistant used the app."
    return "; ".join(steps) + "."


def _changed_while_looking(
    hass: HomeAssistant, found: _Found, removal: Removal
) -> bool:
    """Return whether what uses the app changed since Spook started looking.

    Its devices and entities by the removal's own last look, the entries
    set up from it against `found`, taken right before the scan for what
    uses them. An entry without devices or entities is only seen here.
    Nothing is awaited in here: asked right before the uninstall, it is the
    answer of that moment.
    """
    entries_now = [
        entry.entry_id for entry in _discovered_from(hass, found.discovery_ids)
    ]
    entries_then = [entry.entry_id for entry in found.entries]
    return removal.look_again() != removal.snapshot or entries_now != entries_then


@dataclass(frozen=True, slots=True)
class _Uninstall:
    """What uninstalling the app deletes, and what uses it."""

    slug: str
    found: _Found
    removal: Removal
    #: The app, what is deleted, and what uses it, the way the list shows it.
    described: JsonObjectType
    token: str


async def _async_uninstall(
    hass: HomeAssistant,
    client: SupervisorClient,
    reference: str,
    *,
    remove_config: bool,
) -> _Uninstall:
    """Return what uninstalling the app deletes, and every place that uses it.

    Raises UnknownAppError for an app that is not installed, and
    SupervisorError when the Supervisor does not answer.
    """
    app = await async_resolve_installed_app(client, reference)
    slug = app.slug
    discovery_ids = frozenset(
        message.uuid.hex
        for message in await client.discovery.list()
        if message.addon == slug
    )
    # Taken right before the scan, with nothing awaited in between: the
    # last look before the uninstall compares against it, so an entry that
    # joins or leaves while Spook looks is caught.
    found = _find(hass, slug, discovery_ids)
    removal = await async_usages_removal(
        hass, lambda: _look(hass, slug, discovery_ids), elsewhere=_ELSEWHERE
    )

    # Read last, so its state is the one of right now.
    info = await client.addons.addon_info(slug)
    described = {
        "app": _app_row(info),
        **_what_goes(remove_config=remove_config),
        **_uses(hass, found, _entry_rows(hass, found)),
    }
    return _Uninstall(
        slug=slug,
        found=found,
        removal=removal,
        described=described,
        token=removal.token("app", described, sorted(discovery_ids)),
    )


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookAppTool):
    """Uninstall an app, after showing what goes and what uses it."""

    name = "spook__app_uninstall"
    group = ToolGroup.APPS_AND_UPDATES
    icon = "mdi:package-variant-closed-remove"
    title = "Uninstall an app"
    description = (
        "Uninstall a Home Assistant app (formerly add-on), like its Uninstall "
        "button under Settings > Apps. Use it when someone wants to uninstall, "
        "remove or delete an app or add-on. For a custom integration, card or "
        "theme, use spook__marketplace_uninstall instead. Deletes its data. "
        "Two steps: without confirm it uninstalls nothing, and returns the "
        "app, its state and version, what is deleted, its device and entities, "
        "the integrations set up from its discovery that stop working, and the "
        "automations, scripts, scenes, dashboards and helpers Spook found "
        "using any of those, with a confirm token. Show that to the person. "
        "Only after they agree, call again with confirm set to that token, and "
        "the same remove_config. It refuses when anything in the list changed "
        "since."
    )
    prompt_hint = (
        "Before uninstalling an app, call spook__app_uninstall without "
        "confirm and show the person what it lists."
    )
    # Its data only comes back from a backup.
    annotations = ToolAnnotations(
        read_only=False, destructive=True, idempotent=False, open_world=False
    )
    doing = "uninstall the app"
    parameters = probatio.Schema(
        {
            probatio.Required(
                "app",
                description=(
                    "The installed app, by its slug like 'core_mosquitto' "
                    "(preferred), or by its name like 'Mosquitto broker'."
                ),
            ): str,
            probatio.Optional(
                "remove_config",
                description=(
                    "Also delete the app's own folder under addon_configs "
                    "(default: false). Its data is deleted either way."
                ),
                default=False,
                # Pylint reads the validator factory as the validator itself.
                # pylint: disable-next=no-value-for-parameter
            ): probatio.All(probatio.Boolean(), bool),
            **CONFIRM_FIELDS,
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
        """List what goes and what uses it, or uninstall once that is confirmed."""
        remove_config: bool = args["remove_config"]
        confirm: str | None = args.get("confirm")
        limit: int = args["limit"]

        # Worked out again on the confirming call: what the person agreed
        # to may have changed in between.
        uninstall = await _async_uninstall(
            hass, client, args["app"], remove_config=remove_config
        )
        removal = uninstall.removal

        if confirm is None:
            return ToolResult(
                data={
                    "action": "nothing_uninstalled",
                    **uninstall.described,
                    **removal.preview(
                        uninstall.token,
                        limit,
                        "Show the person the app, what is deleted, and what "
                        "uses it. Only when they agree, call again with "
                        "confirm set to this confirm token, and the same "
                        "remove_config.",
                    ),
                }
            )

        # The last look, with nothing awaited between it and the uninstall:
        # a device, an entity or an integration entry can have joined while
        # Spook looked for what uses them.
        if (cut := removal.cut(limit)) is not None:
            return error(f"Nothing was uninstalled. {cut}")
        if _changed_while_looking(hass, uninstall.found, removal):
            return error(_CHANGED_WHILE_LOOKING)
        if confirm != uninstall.token:
            return error(_NOT_WHAT_WAS_SHOWN)

        await client.addons.uninstall_addon(
            uninstall.slug, AddonsUninstall(remove_config=remove_config)
        )

        return ToolResult(
            data={
                "action": "uninstalled",
                **uninstall.described,
                **removal.as_dict(limit),
                "next": _after(uninstall.found, removal),
            }
        )
