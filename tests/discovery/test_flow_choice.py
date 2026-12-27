"""Tests for a device more than one integration from the Marketplace fits.

The Sofabaton X2 hub: Sofabaton Hub and Sofabaton X both take its
announcement. One card, a choice in it, and the pick decides what is
installed.
"""

# pylint: disable=redefined-outer-name
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry

from homeassistant import loader
from homeassistant.components.zeroconf.const import (
    DATA_DISCOVERY as ZEROCONF_DISCOVERY,
)
from homeassistant.config_entries import SOURCE_IGNORE
from homeassistant.data_entry_flow import FlowResultType

import custom_components
from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import DATA_DISCOVERY

from tests.documentation_helpers import REFERRAL

from .conftest import fake_install
from .helpers import fixtures, zeroconf_info

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.components.marketplace.repositories.base import Repository
    from homeassistant.core import HomeAssistant

    from tests.ectoplasms.marketplace.conftest import AddRepository

    from .conftest import Discovery

HUB = zeroconf_info(fixtures("sofabaton_hub", "matches")[0])
HUB_UNIQUE_ID = "zeroconf:x2-hub.local."

SOFABATON_HUB = "yomonpet/ha-sofabaton-hub"
SOFABATON_X = "m3tac0de/home-assistant-sofabaton-x1s"


@pytest.fixture
def repositories(add_repository: AddRepository) -> dict[str, Repository]:
    """Return both integrations, in the Marketplace's default catalog."""
    return {
        "sofabaton_hub": add_repository(
            SOFABATON_HUB,
            domain="sofabaton_hub",
            description="Control your Sofabaton X2 over MQTT.",
            last_version="v1.0.7",
            stargazers_count=31,
        ),
        "sofabaton_x1s": add_repository(
            SOFABATON_X,
            domain="sofabaton_x1s",
            description="Local control of Sofabaton X1, X1S and X2 hubs.",
            last_version="0.7.2",
            stargazers_count=76,
        ),
    }


@pytest.fixture
def install_sofabaton_x(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Any:
    """Return what puts a Sofabaton X stand-in into `custom_components`.

    Only its manifest, the part Home Assistant's discovery reads.
    """
    folder = tmp_path / "custom_components"
    monkeypatch.setattr(
        custom_components, "__path__", [*custom_components.__path__, str(folder)]
    )

    def _install() -> None:
        integration = folder / "sofabaton_x1s"
        integration.mkdir(parents=True)
        (integration / "__init__.py").write_text('"""Stand-in."""\n')
        (integration / "manifest.json").write_text(
            json.dumps(
                {
                    "domain": "sofabaton_x1s",
                    "name": "Sofabaton X",
                    "codeowners": [],
                    "config_flow": True,
                    "documentation": f"https://github.com/{SOFABATON_X}",
                    "iot_class": "local_push",
                    "requirements": [],
                    "version": "0.7.2",
                    "zeroconf": [
                        {"type": "_x1hub._udp.local."},
                        {"type": "_sofabaton_hub._udp.local."},
                    ],
                }
            )
        )
        loader.async_clear_custom_components_cache(hass)

    return _install


async def _open(hass: HomeAssistant, discovery: Discovery) -> dict[str, Any]:
    """Announce the hub, and return its one card as the dialog opens it."""
    await discovery.announce(HUB)
    (card,) = discovery.flows()
    return await hass.config_entries.flow.async_configure(card["flow_id"])


def _options(result: dict[str, Any]) -> dict[str, str]:
    """Return the menu of a choice: its steps and their labels, in order."""
    assert result["type"] is FlowResultType.MENU
    return result["menu_options"]


async def _pick(hass: HomeAssistant, flow_id: str, domain: str) -> dict[str, Any]:
    """Pick one integration from the menu of the choice."""
    return await hass.config_entries.flow.async_configure(
        flow_id, {"next_step_id": f"pick_{domain}"}
    )


async def test_two_integrations_give_one_card_with_a_choice(
    hass: HomeAssistant,
    discovery: Discovery,
    repositories: dict[str, Repository],
) -> None:
    """One card for the hub, the choice first, by name."""
    _ = repositories
    await discovery.announce(HUB)

    (card,) = discovery.flows()
    assert card["context"]["unique_id"] == HUB_UNIQUE_ID
    assert card["context"]["title_placeholders"] == {
        "device": "Sofabaton X2 hub",
        "name": "Sofabaton Hub, Sofabaton X",
    }

    result = await hass.config_entries.flow.async_configure(card["flow_id"])

    assert result["step_id"] == "choose"
    assert list(_options(result).items()) == [
        ("pick_sofabaton_hub", "Sofabaton Hub"),
        ("pick_sofabaton_x1s", "Sofabaton X"),
    ]
    assert result["description_placeholders"]["candidates"] == (
        f"- **[Sofabaton Hub](https://github.com/yomonpet/ha-sofabaton-hub{REFERRAL})**"
        " · yomonpet · v1.0.7 · ★ 31\n"
        "  Control your Sofabaton X2 over MQTT.\n"
        f"- **[Sofabaton X](https://github.com/m3tac0de/home-assistant-sofabaton-x1s{REFERRAL})**"
        " · m3tac0de · 0.7.2 · ★ 76\n"
        "  Local control of Sofabaton X1, X1S and X2 hubs."
    )


async def test_without_the_marketplace_the_choice_has_names_and_links(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Nothing to say about them but who made them, and where they live."""
    result = await _open(hass, discovery)

    assert result["step_id"] == "choose"
    assert result["description_placeholders"]["candidates"] == (
        f"- **[Sofabaton Hub](https://github.com/yomonpet/ha-sofabaton-hub{REFERRAL})**"
        " · yomonpet\n"
        f"- **[Sofabaton X](https://github.com/m3tac0de/home-assistant-sofabaton-x1s{REFERRAL})**"
        " · m3tac0de"
    )


async def test_the_pick_decides_what_is_installed(
    hass: HomeAssistant,
    discovery: Discovery,
    repositories: dict[str, Repository],
) -> None:
    """Picked Sofabaton X: that one is explained, and that one is downloaded."""
    downloaded: list[str] = []
    for domain, repository in repositories.items():
        fake_install(
            repository,
            lambda domain=domain: downloaded.append(domain),
            error=None,
            restart=True,
        )
    result = await _open(hass, discovery)

    result = await _pick(hass, result["flow_id"], "sofabaton_x1s")
    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "Sofabaton X"
    assert result["description_placeholders"]["repository_url"] == (
        f"https://github.com/{SOFABATON_X}{REFERRAL}"
    )

    flow_id = result["flow_id"]
    result = await hass.config_entries.flow.async_configure(flow_id, {})
    if result["type"] is FlowResultType.SHOW_PROGRESS:
        await hass.async_block_till_done()
        result = await hass.config_entries.flow.async_configure(flow_id)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "restart_required"
    assert downloaded == ["sofabaton_x1s"]


async def test_opened_again_the_choice_comes_first_again(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """A pick is not a decision until Install: closed and opened, it asks again."""
    result = await _open(hass, discovery)
    result = await _pick(hass, result["flow_id"], "sofabaton_hub")
    assert result["step_id"] == "explain"

    result = await hass.config_entries.flow.async_configure(result["flow_id"])

    assert result["step_id"] == "choose"


async def test_ignoring_the_card_ignores_the_device(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Ignore is about the hub, not about one of the integrations."""
    await discovery.announce(HUB)
    (card,) = discovery.flows()

    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={
            "source": SOURCE_IGNORE,
            "discovery_key": card["context"]["discovery_key"],
        },
        data={"unique_id": HUB_UNIQUE_ID, "title": "Sofabaton X2 hub"},
    )
    await hass.async_block_till_done()
    await discovery.announce(HUB)

    assert discovery.flows() == []


@pytest.mark.parametrize("domain", ["sofabaton_hub", "sofabaton_x1s"])
async def test_one_with_a_config_entry_keeps_spook_quiet_about_the_other(
    hass: HomeAssistant, discovery: Discovery, domain: str
) -> None:
    """Somebody picked one already: the hub is not a discovery for the other.

    Whichever of the two the listener reports first.
    """
    MockConfigEntry(domain=domain, unique_id="fc:01:2c:39:d3:90").add_to_hass(hass)

    await discovery.announce(HUB)

    assert discovery.flows() == []


async def test_one_installed_since_the_start_is_the_only_one_offered(
    hass: HomeAssistant,
    discovery: Discovery,
    install_sofabaton_x: Any,
) -> None:
    """Installed, not known to Home Assistant's discovery yet: that one, no choice."""
    install_sofabaton_x()

    result = await _open(hass, discovery)

    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "Sofabaton X"


async def test_a_home_assistant_integration_keeps_spook_out(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Home Assistant's own card for the hub is the answer: no second card."""
    zeroconf_types = hass.data[ZEROCONF_DISCOVERY].zeroconf_types
    zeroconf_types["_sofabaton_hub._udp.local."] = [{"domain": "sofabaton"}]

    await discovery.announce(HUB)

    assert discovery.flows() == []


async def test_the_one_that_refused_the_hub_is_not_offered_again(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Sofabaton X turned the hub away: the card offers the one left."""
    hass.data[DATA_DISCOVERY].refused.add(("sofabaton_x1s", HUB_UNIQUE_ID))

    result = await _open(hass, discovery)

    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "Sofabaton Hub"


async def test_a_pick_that_no_longer_fits_goes_on_with_the_one_left(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Picked one the hub stopped fitting while the choice was open."""
    result = await _open(hass, discovery)
    hass.data[DATA_DISCOVERY].refused.add(("sofabaton_x1s", HUB_UNIQUE_ID))

    result = await _pick(hass, result["flow_id"], "sofabaton_x1s")

    assert result["step_id"] == "explain"
    assert result["description_placeholders"]["name"] == "Sofabaton Hub"


async def test_nothing_left_to_pick_ends_the_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Both turned the hub away while the choice was open."""
    result = await _open(hass, discovery)
    hass.data[DATA_DISCOVERY].refused.add(("sofabaton_x1s", HUB_UNIQUE_ID))
    hass.data[DATA_DISCOVERY].refused.add(("sofabaton_hub", HUB_UNIQUE_ID))

    result = await _pick(hass, result["flow_id"], "sofabaton_x1s")

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "not_needed"
