"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import TYPE_CHECKING

import aiohttp
import probatio
import voluptuous as vol

from homeassistant.components.blueprint import DOMAIN
from homeassistant.components.blueprint.errors import FileAlreadyExists
from homeassistant.components.blueprint.importer import fetch_blueprint_from_url
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from ....const import DOMAIN as SPOOK_DOMAIN
from ....services import AbstractSpookAdminService

if TYPE_CHECKING:
    from homeassistant.components.blueprint.importer import ImportedBlueprint
    from homeassistant.components.blueprint.models import DomainBlueprints
    from homeassistant.core import ServiceCall, ServiceResponse


def _file_name(imported: ImportedBlueprint) -> str:
    """Return the path in the blueprint folder to save an imported blueprint as.

    Home Assistant suggests one without its `.yaml`, and only reads files
    that end in it: saved as suggested, the file is written, and no
    blueprint ever shows up. The editor adds it too before it saves.
    """
    path = imported.suggested_filename
    return path if path.endswith(".yaml") else f"{path}.yaml"


class SpookService(AbstractSpookAdminService):
    """Blueprint integration service to import an Blueprint from an URL."""

    domain = DOMAIN
    service = "import"
    schema = {vol.Required("url"): cv.url}
    supports_response = SupportsResponse.OPTIONAL

    async def _async_fetch(self, url: str) -> ImportedBlueprint:
        """Return the blueprint at this URL, or raise why it could not be read."""
        try:
            async with asyncio.timeout(10):
                return await fetch_blueprint_from_url(self.hass, url)
        except (TimeoutError, aiohttp.ClientError) as err:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_fetch_failed",
            ) from err
        # Not a URL Home Assistant imports from, nothing in it that is a
        # blueprint, or YAML that does not read: Home Assistant says which.
        # A web page that is no YAML at all trips an assert of its importer.
        except (HomeAssistantError, probatio.Invalid, AssertionError) as err:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_not_imported",
                translation_placeholders={"error": str(err)},
            ) from err

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Fetch the blueprint, save it, and answer with where it went."""
        imported = await self._async_fetch(call.data["url"])
        domain = imported.blueprint.domain

        domain_blueprints: dict[str, DomainBlueprints] = self.hass.data.get(DOMAIN, {})
        if domain not in domain_blueprints:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_domain_not_supported",
                translation_placeholders={"domain": str(domain)},
            )
        blueprints = domain_blueprints[domain]

        imported.blueprint.update_metadata(source_url=call.data["url"])
        path = _file_name(imported)

        try:
            await blueprints.async_add_blueprint(imported.blueprint, path)
        except FileAlreadyExists as err:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_file_exists",
            ) from err
        except OSError as err:
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_write_failed",
            ) from err

        # Looked for where Home Assistant looks for blueprints, so a success
        # is never again a file nobody reads.
        file = Path(blueprints.blueprint_folder, path)
        if not await self.hass.async_add_executor_job(file.is_file):
            raise HomeAssistantError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="blueprint_not_imported",
                translation_placeholders={"error": f"{file} is not there"},
            )

        return {
            "domain": domain,
            "path": path,
            "file": f"blueprints/{domain}/{path}",
            "name": imported.blueprint.name,
            "source_url": call.data["url"],
        }
