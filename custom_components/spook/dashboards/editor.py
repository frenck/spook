"""Creation and revision-guarded edits of storage dashboards."""

from __future__ import annotations

from hashlib import sha256
import json
import math
from typing import TYPE_CHECKING, Any

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)

from ..writing.config_writing import ConfigConflictError, ConfigStorageError
from ..writing.managed_editor import (
    Document,
    InvalidDraftError,
    NotEditableError,
    SaveResult,
)
from .lifecycle import async_create_dashboard, check_config
from .tools import async_load, dashboards
from .writing import writing

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.core import Context, HomeAssistant


def _storage(hass: HomeAssistant, path: str) -> LovelaceStorage:
    """Never read a YAML dashboard, where secrets have been expanded."""
    dashboard = (dashboards(hass) or {}).get(path)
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


def _revision(dashboard: LovelaceStorage, config: dict[str, Any]) -> str:
    """URL paths can be reused. Bind the edit to the stored dashboard too."""
    _check_numbers(config)
    identity = (dashboard.config or {}).get("id")
    try:
        data = json.dumps(
            [dashboard.url_path, identity, config], sort_keys=True, allow_nan=False
        )
    except (TypeError, ValueError) as err:
        message = "The dashboard cannot be represented as JSON."
        raise InvalidDraftError(message) from err
    return sha256(data.encode()).hexdigest()


class DashboardEditor:
    """Edit a whole dashboard through Home Assistant's raw configuration API."""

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
