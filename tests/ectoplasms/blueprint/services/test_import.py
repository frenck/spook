"""Tests for the blueprint.import action."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING
from unittest.mock import AsyncMock, patch

from homeassistant.components.blueprint.importer import ImportedBlueprint
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
import pytest

from custom_components.spook.ectoplasms.blueprint.services.importer import (
    SpookService,
)

from ..conftest import MOTION_LIGHT, SOURCE, imported_from

# Importing Spook puts it in `sys.modules`, which is what lets Home Assistant's
# loader resolve the integration.
import custom_components.spook  # noqa: F401  # pylint: disable=unused-import

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_FETCH = (
    "custom_components.spook.ectoplasms.blueprint.services.importer."
    "fetch_blueprint_from_url"
)


def _blueprint_folder(hass: HomeAssistant) -> Path:
    """Return the folder Home Assistant keeps automation blueprints in."""
    return Path(hass.config.path("blueprints", "automation"))


def _files_in(folder: Path) -> list[str]:
    """Return the names of the files in a folder."""
    return sorted(file.name for file in folder.iterdir())


def _read(file: Path) -> str:
    """Return what a file holds."""
    return file.read_text(encoding="utf-8")


def _write(file: Path, text: str) -> None:
    """Write a file, and the folder it is in, the way a person adds one."""
    file.parent.mkdir(parents=True)
    file.write_text(text, encoding="utf-8")


async def _set_up(hass: HomeAssistant) -> None:
    """Set up automations, so their blueprints are there, and the action."""
    assert await async_setup_component(hass, "automation", {"automation": []})
    await hass.async_block_till_done()
    SpookService(hass).async_register()


def _as_home_assistant_suggests(name: str) -> ImportedBlueprint:
    """Return an import the way Home Assistant hands one back: without `.yaml`."""
    imported = imported_from(MOTION_LIGHT)
    return ImportedBlueprint(name, imported.raw_data, imported.blueprint)


async def test_it_saves_a_file_home_assistant_reads(hass: HomeAssistant) -> None:
    """Test the blueprint lands in a `.yaml` file, and Home Assistant finds it.

    Saved under the name Home Assistant suggests, which has no `.yaml`, the
    file was written and the blueprint never showed up: Home Assistant only
    reads `.yaml` files.
    """
    await _set_up(hass)
    imported = _as_home_assistant_suggests("home-assistant/motion_light")

    with patch(_FETCH, AsyncMock(return_value=imported)):
        response = await hass.services.async_call(
            "blueprint",
            "import",
            {"url": SOURCE},
            blocking=True,
            return_response=True,
        )

    assert response == {
        "domain": "automation",
        "path": "home-assistant/motion_light.yaml",
        "file": "blueprints/automation/home-assistant/motion_light.yaml",
        "name": "Spooky motion light",
        "source_url": SOURCE,
    }
    folder = _blueprint_folder(hass) / "home-assistant"
    assert _files_in(folder) == ["motion_light.yaml"]

    # Read from disk the way Home Assistant lists them, not from its cache.
    blueprints = hass.data["blueprint"]["automation"]
    await blueprints.async_reset_cache()
    listed = await blueprints.async_get_blueprints()
    assert listed["home-assistant/motion_light.yaml"].name == "Spooky motion light"


async def test_it_answers_only_when_asked(hass: HomeAssistant) -> None:
    """Test an automation can call it without wanting the answer."""
    await _set_up(hass)

    with patch(_FETCH, AsyncMock(return_value=imported_from(MOTION_LIGHT))):
        await hass.services.async_call(
            "blueprint", "import", {"url": SOURCE}, blocking=True
        )

    assert _files_in(_blueprint_folder(hass) / "spook") == ["blueprint.yaml"]


async def test_it_says_why_when_home_assistant_imports_nothing(
    hass: HomeAssistant,
) -> None:
    """Test a URL without a blueprint is an error that says why, not a success."""
    await _set_up(hass)
    why = "No valid blueprint found in the topic."

    with (
        patch(_FETCH, AsyncMock(side_effect=HomeAssistantError(why))),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await hass.services.async_call(
            "blueprint", "import", {"url": SOURCE}, blocking=True
        )

    assert raised.value.translation_key == "blueprint_not_imported"
    assert raised.value.translation_placeholders == {"error": why}


async def test_it_refuses_to_save_over_one(hass: HomeAssistant) -> None:
    """Test an import with the name of a blueprint there already saves nothing."""
    await _set_up(hass)
    imported = _as_home_assistant_suggests("spook/motion_light")
    file = _blueprint_folder(hass) / "spook" / "motion_light.yaml"
    _write(file, "Mine.")

    with (
        patch(_FETCH, AsyncMock(return_value=imported)),
        pytest.raises(HomeAssistantError) as raised,
    ):
        await hass.services.async_call(
            "blueprint", "import", {"url": SOURCE}, blocking=True
        )

    assert raised.value.translation_key == "blueprint_file_exists"
    assert _read(file) == "Mine."
