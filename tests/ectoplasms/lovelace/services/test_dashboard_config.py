"""Tests for the lovelace.get_config and lovelace.save_config actions.

Read back through Home Assistant's own `lovelace/config`, the way every
open dashboard reads its configuration.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

from homeassistant.const import EVENT_LOVELACE_UPDATED
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from pytest_homeassistant.common import async_capture_events
import pytest

from tests.ectoplasms.lovelace.tools.house import (
    HALLWAY,
    KITCHEN,
    MAP,
    async_saved,
    hallway,
    kitchen,
)

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser
    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant, ServiceResponse

pytestmark = pytest.mark.usefixtures("house")

CHRISTMAS = {
    "title": "Christmas",
    "views": [{"title": "Tree", "cards": [{"type": "tile", "entity": "light.hall"}]}],
}


async def _get(hass: HomeAssistant, **data: Any) -> ServiceResponse:
    """Return the configuration of a dashboard, through the action."""
    return await hass.services.async_call(
        "lovelace", "get_config", data, blocking=True, return_response=True
    )


async def _save(hass: HomeAssistant, **data: Any) -> ServiceResponse:
    """Save the configuration of a dashboard, through the action."""
    return await hass.services.async_call(
        "lovelace", "save_config", data, blocking=True, return_response=True
    )


async def _read_by_the_frontend(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, url_path: str
) -> dict[str, Any]:
    """Return the configuration Home Assistant hands an open dashboard."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "lovelace/config", "url_path": url_path})
    response = await client.receive_json()
    assert response["success"], response
    return response["result"]


async def test_get_a_stored_dashboard(hass: HomeAssistant) -> None:
    """Test a dashboard made in the UI comes whole, as it is stored."""
    response = await _get(hass, url_path=KITCHEN)

    assert response == {"url_path": KITCHEN, "mode": "storage", "config": kitchen()}


async def test_get_hands_out_a_copy(hass: HomeAssistant) -> None:
    """Test changing what was handed out leaves the dashboard as it is."""
    response = await _get(hass, url_path=KITCHEN)
    assert response is not None
    response["config"]["views"].clear()

    assert await async_saved(hass) == kitchen()


async def test_get_a_yaml_dashboard(hass: HomeAssistant) -> None:
    """Test a dashboard read from YAML comes the way Home Assistant reads the file."""
    response = await _get(hass, url_path="dashboard-yaml")

    assert response == {
        "url_path": "dashboard-yaml",
        "mode": "yaml",
        "config": {"views": [{"title": "From a file", "cards": []}]},
    }


async def test_get_a_yaml_dashboard_without_its_file(hass: HomeAssistant) -> None:
    """Test a YAML dashboard whose file is gone names the file."""
    await hass.async_add_executor_job(
        Path(hass.config.path("dashboard_yaml.yaml")).unlink
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass, url_path="dashboard-yaml")

    assert raised.value.translation_key == "lovelace_yaml_file_not_found"
    assert "dashboard_yaml.yaml" in str(raised.value)


async def test_get_a_dashboard_never_saved(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test one Home Assistant makes up is refused, the way Home Assistant does.

    The Overview of the house was never saved. Home Assistant's own command
    answers it has no configuration, and the frontend makes one up.
    """
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "lovelace/config"})
    response = await client.receive_json()
    assert response["error"]["code"] == "config_not_found"

    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass)

    assert raised.value.translation_key == "lovelace_dashboard_not_saved"
    assert "takes control" in str(raised.value)


async def test_get_a_dashboard_that_is_not_there(hass: HomeAssistant) -> None:
    """Test a URL path no dashboard has is refused, by name."""
    with pytest.raises(ServiceValidationError) as raised:
        await _get(hass, url_path="dashboard-nope")

    assert raised.value.translation_key == "lovelace_dashboard_not_found"
    assert "dashboard-nope" in str(raised.value)


async def test_save_replaces_and_hands_back_what_it_replaced(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the new configuration is what dashboards get, and the old comes back."""
    updated = async_capture_events(hass, EVENT_LOVELACE_UPDATED)

    response = await _save(hass, url_path=KITCHEN, config=CHRISTMAS)

    assert response == {"url_path": KITCHEN, "config": kitchen()}
    assert await _read_by_the_frontend(hass, hass_ws_client, KITCHEN) == CHRISTMAS
    # What every open dashboard listens for, to load it again.
    assert [event.data for event in updated] == [{"url_path": KITCHEN}]

    # And what came back puts it back.
    await _save(hass, url_path=KITCHEN, config=response["config"])
    assert await async_saved(hass) == kitchen()


async def test_save_into_the_default_dashboard(hass: HomeAssistant) -> None:
    """Test the Overview, never saved, gets one, and nothing was replaced."""
    response = await _save(hass, config=CHRISTMAS)

    assert response == {"url_path": "lovelace", "config": None}
    assert (await _get(hass))["config"] == CHRISTMAS


async def test_save_puts_back_a_dashboard_never_saved(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Test the null that came back puts back the one Home Assistant makes up.

    The same as Home Assistant's own `lovelace/config/delete`: nothing
    stored, and every open dashboard hears of it.
    """
    replaced = await _save(hass, config=CHRISTMAS)
    updated = async_capture_events(hass, EVENT_LOVELACE_UPDATED)

    response = await _save(hass, config=replaced["config"])

    assert response == {"url_path": "lovelace", "config": CHRISTMAS}
    assert [event.data for event in updated] == [{"url_path": None}]
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "lovelace/config"})
    assert (await client.receive_json())["error"]["code"] == "config_not_found"


async def test_save_takes_control_of_a_strategy(hass: HomeAssistant) -> None:
    """Test a dashboard drawn by a strategy gets views of its own."""
    response = await _save(hass, url_path=MAP, config=CHRISTMAS)

    assert response == {"url_path": MAP, "config": {"strategy": {"type": "map"}}}
    assert await async_saved(hass, MAP) == CHRISTMAS


async def test_save_without_a_response(hass: HomeAssistant) -> None:
    """Test an automation that does not ask for the old one saves all the same."""
    await hass.services.async_call(
        "lovelace",
        "save_config",
        {"url_path": HALLWAY, "config": CHRISTMAS},
        blocking=True,
    )

    assert await async_saved(hass, HALLWAY) == CHRISTMAS


async def test_save_refuses_a_yaml_dashboard(hass: HomeAssistant) -> None:
    """Test a dashboard read from YAML is left alone, its file untouched."""
    updated = async_capture_events(hass, EVENT_LOVELACE_UPDATED)

    with pytest.raises(ServiceValidationError) as raised:
        await _save(hass, url_path="dashboard-yaml", config=CHRISTMAS)

    assert raised.value.translation_key == "lovelace_dashboard_in_yaml"
    assert "dashboard_yaml.yaml" in str(raised.value)
    assert (await _get(hass, url_path="dashboard-yaml"))["config"]["views"][0][
        "title"
    ] == "From a file"
    assert not updated


@pytest.mark.parametrize(
    ("config", "key"),
    [
        ({"title": "No views"}, "lovelace_config_not_a_dashboard"),
        ({"strategy": "map"}, "lovelace_config_strategy_without_type"),
        ({"strategy": {}}, "lovelace_config_strategy_without_type"),
        ({"strategy": {"type": " "}}, "lovelace_config_strategy_without_type"),
        (
            {"views": [], "strategy": "map"},
            "lovelace_config_strategy_without_type",
        ),
        (
            {"views": [{"title": "Home"}], "strategy": {"type": "map"}},
            "lovelace_config_views_beside_strategy",
        ),
        (
            {"views": "Home", "strategy": {"type": "map"}},
            "lovelace_config_views_not_a_list",
        ),
        ({"views": {"title": "Home"}}, "lovelace_config_views_not_a_list"),
        ({"views": ["Home"]}, "lovelace_config_views_not_a_list"),
    ],
)
async def test_save_refuses_what_no_dashboard_opens_with(
    hass: HomeAssistant, config: dict[str, Any], key: str
) -> None:
    """Test a configuration without views is refused, and nothing changes."""
    updated = async_capture_events(hass, EVENT_LOVELACE_UPDATED)

    with pytest.raises(ServiceValidationError) as raised:
        await _save(hass, url_path=KITCHEN, config=config)

    assert raised.value.translation_key == key
    assert await async_saved(hass) == kitchen()
    assert not updated


async def test_save_takes_a_strategy_without_views(hass: HomeAssistant) -> None:
    """Test a dashboard that a strategy draws has no views of its own to give."""
    await _save(hass, url_path=HALLWAY, config={"strategy": {"type": "areas"}})
    assert await async_saved(hass, HALLWAY) == {"strategy": {"type": "areas"}}

    # No views next to it is nothing to lose.
    config = {"views": [], "strategy": {"type": "map"}}
    await _save(hass, url_path=HALLWAY, config=config)
    assert await async_saved(hass, HALLWAY) == config


async def test_save_keeps_a_copy_of_its_own(hass: HomeAssistant) -> None:
    """Test changing what was handed in afterwards leaves the dashboard alone."""
    config = hallway()
    await _save(hass, url_path=KITCHEN, config=config)
    config["views"].clear()

    assert await async_saved(hass) == hallway()


async def test_get_and_save_are_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser, hass_admin_user: MockUser
) -> None:
    """Test somebody who is no administrator reads and changes nothing.

    An automation, with no user, and an administrator do.
    """
    for service, data in (
        ("get_config", {"url_path": KITCHEN}),
        ("save_config", {"url_path": KITCHEN, "config": CHRISTMAS}),
    ):
        with pytest.raises(Unauthorized):
            await hass.services.async_call(
                "lovelace",
                service,
                data,
                blocking=True,
                return_response=True,
                context=Context(user_id=hass_read_only_user.id),
            )
    assert await async_saved(hass) == kitchen()

    for context in (Context(), Context(user_id=hass_admin_user.id)):
        await hass.services.async_call(
            "lovelace",
            "save_config",
            {"url_path": KITCHEN, "config": CHRISTMAS},
            blocking=True,
            return_response=True,
            context=context,
        )
    assert await async_saved(hass) == CHRISTMAS
