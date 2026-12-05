"""Fixtures for the tests of Spook's dashboard actions.

The same house as the dashboard tools: Home Assistant's own Lovelace, with
stored dashboards, one from YAML, and a few resources. The YAML dashboard
reads a real file, in a folder of the test.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.ectoplasms.lovelace.services import (
    add_resource,
    create_dashboard,
    delete_dashboard,
    get_config,
    remove_resource,
    save_config,
)
import pytest

from tests.ectoplasms.lovelace.tools.house import async_set_up_house

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

#: What the YAML dashboard of the house holds, in its file.
YAML_DASHBOARD = "views:\n  - title: From a file\n    cards: []\n"

_ACTIONS = (
    add_resource,
    create_dashboard,
    delete_dashboard,
    get_config,
    remove_resource,
    save_config,
)


def register_actions(hass: HomeAssistant) -> None:
    """Register every dashboard action, the way setting Spook up does."""
    for module in _ACTIONS:
        assert module.SpookService(hass).async_register()


@pytest.fixture
async def house(
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    tmp_path: Path,
    spook_translations: None,
) -> None:
    """Set up the house, with its YAML dashboard in a file, and the actions."""
    _ = spook_translations
    hass.config.config_dir = str(tmp_path)
    (tmp_path / "dashboard_yaml.yaml").write_text(YAML_DASHBOARD, encoding="utf-8")

    await async_set_up_house(hass, hass_storage)
    # Stored resources load the first time somebody asks for them.
    await hass.data["lovelace"].resources.async_get_info()
    register_actions(hass)
