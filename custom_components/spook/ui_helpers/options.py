"""Spook - Your homie. Changing the settings of helpers from an automation.

Helpers like threshold, trend or derivative keep their settings in their
integration entry, and only their options dialog changes them. An action
on this base changes some of them, through that same dialog: Home
Assistant checks the new settings the way it checks what a person fills
in, and reloads the helper the way the dialog does.

A subclass says which integration, which fields of the action change
which settings, and which of those a helper can be without. One whose
fields do not map to settings one to one, like a field that picks which
setting another field changes, gives its own schema and `_settings`. One
whose dialog lets through settings the helper cannot work with refuses
them in `_check`. One whose helpers do not all have the same settings,
like a filter of one kind or another, refuses what a helper lacks in
`_check_given`.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any, ClassVar

import voluptuous as vol

from homeassistant.const import CONF_ENTITY_ID
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.entity_platform import async_get_platforms

from ..base.errors import entity_not_found
from ..const import DOMAIN
from ..services import AbstractSpookAdminService
from .flow_walking import FlowStopped, StopReason, async_walk

if TYPE_CHECKING:
    from collections.abc import Callable, Collection, Mapping

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import ServiceCall


def _as_stored_duration(value: timedelta) -> dict[str, float]:
    """Return a duration the way the duration field of a dialog stores it.

    Hours, minutes and seconds, so 90 minutes is 1 hour and 30 minutes.
    Home Assistant compares settings as stored, so another shape of the
    same duration would count as a change.
    """
    minutes, seconds = divmod(value.total_seconds(), 60)
    hours, minutes = divmod(int(minutes), 60)
    return {
        "hours": hours,
        "minutes": minutes,
        "seconds": int(seconds) if seconds.is_integer() else seconds,
    }


def _as_stored_duration_with_days(value: timedelta) -> dict[str, float]:
    """Return a duration the way a duration field with days stores it.

    Days, then hours, minutes and seconds, so 36 hours is 1 day and 12
    hours.
    """
    days, rest = divmod(value, timedelta(days=1))
    return {"days": days, **_as_stored_duration(rest)}


#: A duration Home Assistant takes, like "00:05:00" or {"minutes": 5}, for a
#: setting the dialog asks with a duration field.
DURATION = vol.All(cv.time_period, cv.positive_timedelta, _as_stored_duration)

#: The same, for a duration field that asks for days too.
DURATION_WITH_DAYS = vol.All(
    cv.time_period, cv.positive_timedelta, _as_stored_duration_with_days
)


@dataclass(frozen=True, slots=True)
class HelperOption:
    """A field of the action, and the setting of the helper it changes."""

    #: The setting, by its key in the options of the integration entry.
    key: str
    #: What the action takes for it.
    validator: Callable[[Any], Any]
    #: Whether null clears it, for a setting the dialog can leave empty.
    clearable: bool = False


@dataclass(frozen=True, slots=True)
class _Change:
    """A helper to change, and the entity ID it was named by."""

    entity_id: str
    entry: ConfigEntry


def _same(stored: Any, value: Any) -> bool:
    """Return whether a stored setting equals a new value.

    Durations by their length: a helper can have stored 24 hours as
    {"hours": 24}, while a new value comes as days, hours, minutes and
    seconds.
    """
    if isinstance(stored, dict) and isinstance(value, dict):
        try:
            return cv.time_period_dict(stored) == cv.time_period_dict(value)
        except vol.Invalid:
            pass

    return bool(stored == value)


def _unchanged(
    current: Mapping[str, Any], changes: Mapping[str, Any], clear: Collection[str]
) -> bool:
    """Return whether the helper already has these settings.

    A setting cleared in the dialog is stored as nothing, or not at all.
    """
    return all(
        _same(current.get(key), value) for key, value in changes.items()
    ) and all(current.get(key) is None for key in clear)


def _after(
    current: Mapping[str, Any], changes: Mapping[str, Any], clear: Collection[str]
) -> dict[str, Any]:
    """Return the settings the helper has once the change is saved."""
    return {
        key: value for key, value in {**current, **changes}.items() if key not in clear
    }


def _why(stopped: FlowStopped) -> str:
    """Return what the options flow said was wrong, as plainly as it said it."""
    if (refused := stopped.refused) is not None:
        if schema_errors := getattr(refused, "schema_errors", None):
            return ", ".join(f"{key}: {value}" for key, value in schema_errors.items())
        return str(refused)

    if errors := stopped.result.get("errors"):
        return ", ".join(f"{key}: {value}" for key, value in errors.items())

    if stopped.missing:
        return f"it asks for {', '.join(stopped.missing)}"

    return stopped.detail or str(stopped.reason)


class AbstractSpookHelperOptionsService(AbstractSpookAdminService):
    """Change settings of the helpers of one integration, as their dialog does.

    Every entity is looked up and checked before the first helper changes.
    Then each helper goes through its own options flow, one after the
    other, so a helper the flow refuses stops the rest, and the ones before
    it keep their change. The action returns once the helpers it changed
    are reloaded. A helper that already has the settings is left alone,
    without a reload.

    An admin action: it changes how something is set up.
    """

    #: The fields of the action, by name, besides the entities.
    fields: ClassVar[Mapping[str, HelperOption]]
    #: What the options flow can say is wrong, and Spook's error for each,
    #: made for the entity ID the helper was named by.
    flow_errors: ClassVar[Mapping[str, Callable[[str], HomeAssistantError]]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Build the schema from the fields: entities, and what to change."""
        super().__init_subclass__(**kwargs)
        if "schema" in cls.__dict__:
            return

        cls.schema = {
            vol.Required(CONF_ENTITY_ID): cv.entity_ids,
            **{
                vol.Optional(name): (
                    vol.Any(None, option.validator)
                    if option.clearable
                    else option.validator
                )
                for name, option in cls.fields.items()
            },
        }

    def _settings(self, data: Mapping[str, Any]) -> dict[str, Any]:
        """Return the settings the call changes, by key, with None to clear one."""
        return {
            option.key: data[name]
            for name, option in self.fields.items()
            if name in data
        }

    async def async_handle_service(self, call: ServiceCall) -> None:
        """Handle the service call."""
        given = self._settings(call.data)
        if not given:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="helper_options_nothing_to_change",
                translation_placeholders={"fields": ", ".join(self.fields)},
            )

        changes = {key: value for key, value in given.items() if value is not None}
        clear = {key for key, value in given.items() if value is None}

        # Worked out in full before the first flow starts: an entity that
        # is no helper of this integration stops all of it, not half of it.
        helpers = self._async_helpers(call.data[CONF_ENTITY_ID])
        for change in helpers:
            self._check_given(
                change.entity_id, self._current(change.entry.options), given
            )

        planned = [
            change
            for change in helpers
            if not _unchanged(self._current(change.entry.options), changes, clear)
        ]
        for change in planned:
            current = self._current(change.entry.options)
            self._check(change.entity_id, _after(current, changes, clear))

        for change in planned:
            # Again on what it has now: while the one before reloaded,
            # another call may have changed this one.
            current = self._current(change.entry.options)
            self._check(change.entity_id, _after(current, changes, clear))
            await self._async_change(change, changes, clear)

    @callback
    def _async_helpers(self, entity_ids: list[str]) -> list[_Change]:
        """Return the integration entry of each helper, once each."""
        entity_registry = er.async_get(self.hass)

        helpers: dict[str, _Change] = {}
        for entity_id in entity_ids:
            registry_entry = entity_registry.async_get(entity_id)
            if registry_entry is None:
                raise self._unregistered(entity_id)

            if registry_entry.platform != self.domain:
                raise self._not_a_helper(entity_id)

            if registry_entry.config_entry_id is None or (
                (
                    entry := self.hass.config_entries.async_get_entry(
                        registry_entry.config_entry_id
                    )
                )
                is None
            ):
                raise self._from_yaml(entity_id)

            helpers.setdefault(entry.entry_id, _Change(entity_id, entry))

        return list(helpers.values())

    def _current(self, options: Mapping[str, Any]) -> Mapping[str, Any]:
        """Return the settings a helper has, by the fields of its dialog.

        The way most helpers store them. One that stores them in another
        shape than its dialog shows them returns them as the dialog does.
        """
        return options

    def _check_given(
        self, entity_id: str, current: Mapping[str, Any], given: Mapping[str, Any]
    ) -> None:
        """Raise when a helper has no place for what the call gives.

        For every helper named, before anything changes, even one that has
        the settings already: a field it does not have is a mistake either
        way. Nothing by default: every helper of most integrations has every
        setting.
        """

    def _check(self, entity_id: str, settings: Mapping[str, Any]) -> None:
        """Raise when a helper cannot work with the settings it would get.

        For what the options dialog lets through anyway. Nothing by default:
        the dialog checks the rest.
        """

    def _unregistered(self, entity_id: str) -> HomeAssistantError:
        """Return the error for an entity the entity registry does not know.

        A helper from YAML without a unique ID is not in the registry. Its
        integration still knows it.
        """
        if any(
            entity_id in platform.entities
            for platform in async_get_platforms(self.hass, self.domain)
        ):
            return self._from_yaml(entity_id)

        if self.hass.states.get(entity_id) is None:
            return entity_not_found(entity_id)

        return self._not_a_helper(entity_id)

    def _not_a_helper(self, entity_id: str) -> ServiceValidationError:
        """Return the error for an entity of another integration."""
        return ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="helper_options_not_a_helper",
            translation_placeholders={
                "entity_id": entity_id,
                "integration": self.domain,
            },
        )

    def _from_yaml(self, entity_id: str) -> ServiceValidationError:
        """Return the error for a helper whose settings are in YAML."""
        return ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="helper_options_from_yaml",
            translation_placeholders={"entity_id": entity_id},
        )

    async def _async_change(
        self, change: _Change, changes: Mapping[str, Any], clear: Collection[str]
    ) -> None:
        """Change one helper with its options flow, the rest of it kept."""
        manager = self.hass.config_entries.options
        result = await manager.async_init(change.entry.entry_id)

        # The walk closes a flow that does not finish, so a refused helper
        # leaves no options flow open behind it.
        outcome = await async_walk(
            manager, result, changes, [], keep_current=True, clear=clear
        )
        if isinstance(outcome, FlowStopped):
            raise self._refused(change.entity_id, outcome)

        # Home Assistant reloads the helper in a task of its own. That task
        # starts at once and holds the setup lock until the helper is set up
        # again, so taking the lock waits for it: the next step of an
        # automation sees the new helper, not the old one going away.
        async with change.entry.setup_lock:
            pass

    def _refused(self, entity_id: str, stopped: FlowStopped) -> HomeAssistantError:
        """Return the error for a helper its options flow did not change."""
        for flow_error in (stopped.result.get("errors") or {}).values():
            if (own_error := self.flow_errors.get(flow_error)) is not None:
                return own_error(entity_id)

        # Helpers like statistics refuse settings another helper of theirs
        # has already, the way a second one of the same is refused.
        if (
            stopped.reason is StopReason.ABORTED
            and stopped.detail == "already_configured"
        ):
            return ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="helper_options_same_as_another",
                translation_placeholders={"entity_id": entity_id},
            )

        # Failing halfway is not something the caller can fix by asking
        # differently.
        error = (
            HomeAssistantError
            if stopped.reason is StopReason.FAILED
            else ServiceValidationError
        )
        return error(
            translation_domain=DOMAIN,
            translation_key="helper_options_refused",
            translation_placeholders={"entity_id": entity_id, "error": _why(stopped)},
        )
