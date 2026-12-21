"""Creation and revision-guarded edits of storage dashboards."""

from __future__ import annotations

from hashlib import sha256
import json
import math
import re
from typing import TYPE_CHECKING, Any

from homeassistant.components.lovelace import DOMAIN as LOVELACE_DOMAIN
from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)

from ..writing.config_writing import ConfigConflictError, ConfigStorageError
from ..writing.managed_editor import (
    DeleteResult,
    Document,
    InvalidDraftError,
    NotEditableError,
    SaveResult,
)
from .lifecycle import (
    async_create_dashboard,
    async_delete_dashboard_item,
    check_config,
    deletable_dashboard,
)
from .tools import async_load, dashboards
from .writing import writing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import Context, HomeAssistant
    from homeassistant.helpers.collection import DictStorageCollection


def _storage(hass: HomeAssistant, path: str) -> LovelaceStorage:
    """Never read a YAML dashboard, where secrets have been expanded."""
    lovelace = hass.data.get(LOVELACE_DOMAIN)
    dashboard = lovelace.dashboards.get(path) if lovelace else None
    if not isinstance(dashboard, LovelaceStorage) or not dashboard.config:
        raise NotEditableError(path)
    return dashboard


def _check_numbers(value: Any) -> None:
    """Reject integers that would silently change in a JavaScript client."""
    if isinstance(value, dict):
        for child in value.values():
            _check_numbers(child)
    elif isinstance(value, list):
        for child in value:
            _check_numbers(child)
    elif isinstance(value, float) and not math.isfinite(value):
        message = "Dashboard numbers must be finite."
        raise InvalidDraftError(message)
    elif isinstance(value, int) and abs(value) >= 2**53:
        message = "A dashboard integer exceeds the safe range for the editor."
        raise InvalidDraftError(message)


def _revision(
    dashboard: LovelaceStorage,
    config: dict[str, Any],
    *,
    metadata: dict[str, Any] | None = None,
) -> str:
    """URL paths can be reused. Bind the edit to the stored dashboard too."""
    _check_numbers(config)
    try:
        data = json.dumps(
            [
                dashboard.url_path,
                dashboard.config if metadata is None else metadata,
                config,
            ],
            sort_keys=True,
            allow_nan=False,
        )
    except (TypeError, ValueError) as err:
        message = "The dashboard cannot be represented as JSON."
        raise InvalidDraftError(message) from err
    return sha256(data.encode()).hexdigest()


class DashboardEditor:
    """Edit a whole dashboard through Home Assistant's raw configuration API."""

    @staticmethod
    def paths(hass: HomeAssistant) -> list[str]:
        """Snapshot paths that can address a file before awaiting dashboard loads."""
        return [
            path
            for path in dashboards(hass) or {}
            if path and re.fullmatch(r"[a-z0-9_-]+", path)
        ]

    @staticmethod
    async def async_open(hass: HomeAssistant, url_path: str) -> Document:
        """Read only explicitly saved dashboard configurations."""
        dashboard = _storage(hass, url_path)
        try:
            config = await async_load(dashboard)
        except (HomeAssistantError, OSError) as err:
            raise ConfigStorageError(str(err)) from err
        if config is None:
            raise NotEditableError(url_path)
        if dashboard is not _storage(hass, url_path):
            raise ConfigConflictError
        return Document(url_path, config, _revision(dashboard, config))

    async def async_create(
        self,
        hass: HomeAssistant,
        url_path: str,
        title: str,
        config: dict[str, Any],
        *,
        check_access: Callable[[], None],
    ) -> Document:
        """Create a private dashboard without replacing an existing one."""
        _check_numbers(config)
        settings = {
            "url_path": url_path,
            "title": title,
            "require_admin": True,
            "show_in_sidebar": False,
        }
        try:
            result = await async_create_dashboard(
                hass, settings, config, check_access=check_access
            )
        except Unauthorized:
            raise
        except ServiceValidationError as err:
            if err.translation_key == "lovelace_url_path_taken":
                raise ConfigConflictError from err
            raise InvalidDraftError(str(err)) from err
        except (HomeAssistantError, OSError) as err:
            raise ConfigStorageError(str(err)) from err
        if not result["created"]:
            raise ConfigConflictError
        return await self.async_open(hass, result["url_path"])

    async def _checked_item(
        self, hass: HomeAssistant, key: str, revision: str
    ) -> tuple[Document, DictStorageCollection, str]:
        """Resolve the same named dashboard in Lovelace and its storage collection."""
        current = await self.async_open(hass, key)
        if current.revision != revision:
            raise ConfigConflictError
        try:
            dashboard, collection, item_id = deletable_dashboard(hass, key)
        except ServiceValidationError as err:
            raise NotEditableError(key) from err
        if collection.data[item_id] != dashboard.config:
            raise ConfigConflictError
        return current, collection, item_id

    async def async_rename(
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        title: str,
        *,
        check_access: Callable[[], None],
    ) -> Document:
        """Change only the dashboard title, preserving links and the raw configuration."""
        if not title.strip():
            message = "A dashboard needs a title."
            raise InvalidDraftError(message)
        return await self._async_update_metadata(
            hass, key, revision, {"title": title.strip()}, check_access=check_access
        )

    async def async_change_icon(
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        icon: str | None,
        *,
        check_access: Callable[[], None],
    ) -> Document:
        """Set a dashboard icon or restore the default with None."""
        return await self._async_update_metadata(
            hass, key, revision, {"icon": icon}, check_access=check_access
        )

    async def _async_update_metadata(
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        changes: dict[str, str | None],
        *,
        check_access: Callable[[], None],
    ) -> Document:
        """Confirm the same storage item, metadata and raw dashboard after the edit."""
        async with writing(hass):
            current, collection, item_id = await self._checked_item(hass, key, revision)
            expected = {**collection.data[item_id], **changes}
            # Lovelace removes the icon key when resetting to its default.
            if expected.get("icon") is None:
                expected.pop("icon", None)
            # Snapshot before yielding. Python equality treats true and 1 as equal.
            expected_revision = _revision(
                _storage(hass, key), current.config, metadata=expected
            )
            check_access()
            try:
                await collection.async_update_item(item_id, changes)
            except (HomeAssistantError, OSError) as err:
                raise ConfigStorageError(str(err)) from err
            latest = await self.async_open(hass, key)
            if (
                latest.revision != expected_revision
                or collection.data.get(item_id) != expected
            ):
                raise ConfigConflictError
            return latest

    async def async_delete(
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        *,
        check_access: Callable[[], None],
    ) -> DeleteResult:
        """Delete a named storage dashboard only if its revision still matches."""
        async with writing(hass):
            current, collection, item_id = await self._checked_item(hass, key, revision)
            check_access()
            try:
                await async_delete_dashboard_item(
                    hass, collection, item_id, current.config
                )
            except (HomeAssistantError, OSError) as err:
                raise ConfigStorageError(str(err)) from err
            return DeleteResult()

    async def async_save(  # noqa: PLR0913  # pylint: disable=too-many-arguments
        self,
        hass: HomeAssistant,
        key: str,
        revision: str,
        config: dict[str, Any],
        context: Context,
        *,
        check_access: Callable[[], None],
    ) -> SaveResult:
        """Share the dashboard tools' lock and preserve opaque custom cards."""
        del context
        try:
            check_config(config)
        except ServiceValidationError as err:
            raise InvalidDraftError(str(err)) from err

        async with writing(hass):
            current = await self.async_open(hass, key)
            if revision != current.revision:
                raise ConfigConflictError
            dashboard = _storage(hass, key)
            updated = _revision(dashboard, config)
            check_access()
            try:
                await dashboard.async_save(config)
            except (HomeAssistantError, OSError) as err:
                raise ConfigStorageError(str(err)) from err
            try:
                latest = await self.async_open(hass, key)
            except (
                ConfigStorageError,
                ConfigConflictError,
                InvalidDraftError,
                NotEditableError,
            ) as err:
                return SaveResult(updated, loaded=False, load_error=str(err))
            if latest.revision != updated:
                return SaveResult(
                    updated,
                    loaded=False,
                    load_error="The dashboard changed during save.",
                )
            return SaveResult(updated, loaded=True, load_error=None)


DASHBOARDS = DashboardEditor()
