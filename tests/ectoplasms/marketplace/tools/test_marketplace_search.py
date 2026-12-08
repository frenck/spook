"""Tests for the spook__marketplace_search tool."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.marketplace.const import DOMAIN as MARKETPLACE_DOMAIN
from homeassistant.components.marketplace.enums import RepositoryCategory
from homeassistant.helpers import translation

from custom_components.spook.llm_tools.base import MAX_LIMIT
import probatio
import pytest
from tests.ectoplasms.marketplace.conftest import offered

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.components.marketplace.base import MarketplaceManager
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository, CallTool

_NAME = "spook__marketplace_search"

_MARKETPLACE_TOOLS = {
    "spook__marketplace_add_repository",
    "spook__marketplace_info",
    "spook__marketplace_install",
    "spook__marketplace_installed",
    "spook__marketplace_search",
    "spook__marketplace_set_version",
    "spook__marketplace_uninstall",
    "spook__marketplace_warnings",
}


def test_no_marketplace_no_tools(hass: HomeAssistant) -> None:
    """Test no Marketplace tool is handed out without the Marketplace."""
    assert not offered(hass) & _MARKETPLACE_TOOLS


@pytest.mark.usefixtures("marketplace")
def test_marketplace_offers_its_tools(hass: HomeAssistant) -> None:
    """Test every Marketplace tool is handed out once it is set up."""
    assert offered(hass) >= _MARKETPLACE_TOOLS


async def test_set_up_but_not_loaded_is_an_answer(
    hass: HomeAssistant, hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test a Marketplace without a loaded entry is told, not raised."""
    # The Marketplace says so in its own words, from its translations. Loaded
    # here, the test does not hang on another one having loaded them first.
    await translation.async_load_integrations(hass, {MARKETPLACE_DOMAIN})
    hass.config.components.add(MARKETPLACE_DOMAIN)

    result = await call(_NAME, hass_admin_user, queries=["zigbee"])

    assert result.error
    assert "Marketplace is not loaded" in result.data["error"]
    assert "Devices & services" in result.data["error"]


async def test_search(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the best match comes first, as a compact row."""
    add_repository(
        "zigbee2mqtt/hassio-zigbee2mqtt",
        description=(
            "Zigbee devices without a vendor bridge, over MQTT. It runs next "
            "to Home Assistant."
        ),
        domain="zigbee2mqtt",
        topics=["zigbee", "mqtt"],
        stargazers_count=3000,
    )
    add_repository(
        "someone/zigbee-map-card",
        RepositoryCategory.PLUGIN,
        topics=["zigbee"],
        stargazers_count=150,
        installed=True,
        installed_version="0.9.0",
    )
    add_repository("someone/weather-card", RepositoryCategory.PLUGIN)

    result = await call(_NAME, hass_admin_user, queries=["zigb"])

    assert not result.error
    assert result.data["total"] == 2  # noqa: PLR2004
    assert result.data["repositories"] == [
        {
            "repository": "zigbee2mqtt/hassio-zigbee2mqtt",
            "name": "Hassio Zigbee2Mqtt",
            "category": "integration",
            "installed": False,
            "installed_version": None,
            "available_version": "1.0.0",
            "description": "Zigbee devices without a vendor bridge, over MQTT.",
            "stars": 3000,
        },
        {
            "repository": "someone/zigbee-map-card",
            "name": "Zigbee Map Card",
            "category": "plugin",
            "installed": True,
            "installed_version": "0.9.0",
            "available_version": "1.0.0",
            "description": "The someone/zigbee-map-card repository.",
            "stars": 150,
        },
    ]


async def test_search_filters(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the category and installed filters."""
    add_repository("someone/zigbee-integration")
    add_repository("someone/zigbee-card", RepositoryCategory.PLUGIN, installed=True)

    result = await call(_NAME, hass_admin_user, queries=["zigbee"], category="plugin")
    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/zigbee-card"
    ]

    result = await call(_NAME, hass_admin_user, queries=["zigbee"], installed=False)
    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/zigbee-integration"
    ]


async def test_search_leaves_out_what_the_panel_does_not_list(
    marketplace: MarketplaceManager,
    hass_admin_user: MockUser,
    add_repository: AddRepository,
    call: CallTool,
) -> None:
    """Test what is hidden, not fetched yet, or of a category that is off.

    The Marketplace's panel lists the categories that are turned on, and only
    repositories it fetched the details of. A hidden one is left out unless
    it is installed.
    """
    add_repository("someone/zigbee-hidden", hide=True)
    add_repository("someone/zigbee-hidden-installed", hide=True, installed=True)
    add_repository("someone/zigbee-unfetched", last_fetched=None)
    add_repository("someone/zigbee-theme", RepositoryCategory.THEME)
    marketplace.common.categories.discard(RepositoryCategory.THEME)

    result = await call(_NAME, hass_admin_user, queries=["zigbee"])

    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/zigbee-hidden-installed"
    ]


async def test_search_limit(
    hass_admin_user: MockUser, add_repository: AddRepository, call: CallTool
) -> None:
    """Test the limit caps the rows, and the total still counts them all."""
    for number in range(5):
        add_repository(f"someone/card-{number}", stargazers_count=number)

    result = await call(_NAME, hass_admin_user, queries=["card"], limit=2)

    assert result.data["total"] == 5  # noqa: PLR2004
    assert [row["repository"] for row in result.data["repositories"]] == [
        "someone/card-4",
        "someone/card-3",
    ]

    with pytest.raises(probatio.Invalid):
        await call(_NAME, hass_admin_user, queries=["card"], limit=MAX_LIMIT + 1)


@pytest.mark.usefixtures("marketplace")
async def test_search_without_results(
    hass_admin_user: MockUser, call: CallTool
) -> None:
    """Test nothing found says so, and what to try instead."""
    result = await call(_NAME, hass_admin_user, queries=["flux capacitor"])

    assert not result.error
    assert result.data["total"] == 0
    assert result.data["repositories"] == []
    assert "fewer words" in result.data["hint"]
    assert "spook__marketplace_add_repository" in result.data["next"]


@pytest.mark.usefixtures("marketplace")
async def test_search_without_words(hass_admin_user: MockUser, call: CallTool) -> None:
    """Test phrasings without a single word are refused."""
    result = await call(_NAME, hass_admin_user, queries=[" - ", "/"])

    assert result.error
    assert "no words" in result.data["error"]


@pytest.mark.usefixtures("marketplace")
async def test_search_is_for_administrators(
    hass_read_only_user: MockUser, call: CallTool
) -> None:
    """Test a user who is not an administrator gets nothing."""
    result = await call(_NAME, hass_read_only_user, queries=["zigbee"])

    assert result.error
    assert "administrators" in result.data["error"]
