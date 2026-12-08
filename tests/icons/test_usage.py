"""Tests for where an icon is used: the Icons tab, and the tool for agents.

Read with the walks of the unknown icon repairs, so the page and the repairs
agree. Kept until something that changes the answer happens.
"""

# pylint: disable=protected-access,wrong-import-order
from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any
from unittest.mock import MagicMock

from custom_components.spook.ectoplasms.homeassistant.tools import find_icon_usages
from custom_components.spook.ectoplasms.spook.websocket import icons_usages
from custom_components.spook.icons.usage import (
    async_get_icon_usage,
    async_icons_in_use,
    drawn_as,
    icons_in_views,
)
from custom_components.spook.icons.local_icons import async_setup_local_icons
import pytest

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import area_registry as ar, entity_registry as er
from homeassistant.helpers.llm import LLMContext
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from collections.abc import AsyncIterator
    from pathlib import Path

    from homeassistant.core import HomeAssistant

_BOAT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 20h20l-3-6H5z"/></svg>'

# A boat renamed from ship: the old name is in its file, and still draws it.
_RENAMED_BOAT = _BOAT.replace(
    "<path", "<metadata><aliases>ship</aliases></metadata><path"
)


# The ID of a websocket message, as the frontend numbers them.
_MESSAGE_ID = 7


def _dashboard(views: list[dict[str, Any]], **settings: Any) -> SimpleNamespace:
    """Return a dashboard with these views, never saved."""
    config = {"views": views}

    async def async_load(*, force: bool) -> dict[str, Any]:
        del force
        return config

    return SimpleNamespace(
        url_path="lovelace", config={"title": "Home", **settings}, async_load=async_load
    )


def _with_dashboard(hass: HomeAssistant, dashboard: SimpleNamespace) -> None:
    """Hand Home Assistant this one dashboard."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={"lovelace": dashboard})


@pytest.fixture(name="folder")
async def fixture_folder(hass: HomeAssistant, tmp_path: Path) -> AsyncIterator[Path]:
    """Give the configuration a renamed boat in `spook/icons/`."""
    hass.config.config_dir = str(tmp_path)
    folder = tmp_path / "spook" / "icons"

    def _write() -> None:
        folder.mkdir(parents=True)
        (folder / "boat.svg").write_text(_RENAMED_BOAT, encoding="utf-8")

    await hass.async_add_executor_job(_write)
    unload = await async_setup_local_icons(hass)
    yield folder
    unload()
    async_get_icon_usage(hass).async_stop()


@pytest.mark.parametrize(
    ("written", "drawn"),
    [
        ("mdi:lamp", "mdi:lamp"),
        ("mdi:lamp:old", "mdi:lamp"),
        (" my:boat ", "my:boat"),
        ("lamp", None),
        ("mdi:", None),
        ("{{ 'mdi:lamp' }}", None),
        ("[[[ return 'mdi:lamp' ]]]", None),
        (None, None),
        (3, None),
    ],
)
def test_an_icon_is_read_the_way_the_frontend_reads_it(
    written: Any, drawn: str | None
) -> None:
    """The prefix and the name, without what follows. A template is not known."""
    assert drawn_as(written) == drawn


def test_icons_in_views_keep_every_view() -> None:
    """Each icon with every view that shows it, the tab of a view too."""
    config = {
        "views": [
            {"icon": "mdi:sofa", "cards": [{"type": "tile", "icon": "mdi:lamp"}]},
            "not a view",
            {"path": "garden", "cards": [{"type": "tile", "icon": "mdi:lamp"}]},
        ]
    }

    assert icons_in_views(config) == {"mdi:lamp": [0, 2], "mdi:sofa": [0]}
    assert not icons_in_views({"views": "nope"})
    assert not icons_in_views(None)


@pytest.mark.usefixtures("folder")
async def test_every_place_is_found_with_a_link(hass: HomeAssistant) -> None:
    """Settings, dashboards and automations, each with where to change it."""
    area = ar.async_get(hass).async_create("Kitchen", icon="mdi:lamp")
    er.async_get(hass).async_get_or_create(
        "light", "demo", "1", suggested_object_id="ceiling"
    )
    er.async_get(hass).async_update_entity("light.ceiling", icon="my:boat")
    _with_dashboard(
        hass,
        _dashboard(
            [
                {
                    "title": "Garden",
                    "path": "garden",
                    "cards": [{"type": "tile", "icon": "my:ship"}],
                }
            ]
        ),
    )
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "id": "sail",
                "alias": "Sail away",
                "triggers": [],
                "actions": [
                    {
                        "action": "input_boolean.toggle",
                        "data": {"icon": "my:boat"},
                    }
                ],
            }
        },
    )

    answer = await async_icons_in_use(hass)

    assert answer["not_read"] == []
    assert answer["icons"]["mdi:lamp"] == [
        {
            "kind": "area",
            "id": area.id,
            "name": "Kitchen",
            "edit_url": f"/config/areas/area/{area.id}",
        }
    ]
    boat = answer["icons"]["my:boat"]
    assert {
        "kind": "entity",
        "id": "light.ceiling",
        "name": "light.ceiling",
        "edit_url": (
            "/config/entities?more-info-entity-id=light.ceiling&more-info-view=settings"
        ),
    } in boat
    # The old name draws the boat, so it is a use of the boat.
    assert {
        "kind": "dashboard",
        "id": "lovelace",
        "name": "Home",
        "edit_url": "/lovelace/garden?edit=1",
        "where": "Garden",
        "as": "my:ship",
    } in boat
    assert "my:ship" not in answer["icons"]


@pytest.mark.usefixtures("folder")
async def test_an_icon_only_an_action_takes_counts(hass: HomeAssistant) -> None:
    """A field with an icon selector hands one over, a field called icon not."""
    assert await async_setup_component(hass, "group", {})
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "wave": {
                    "alias": "Wave",
                    "icon": "mdi:hand-wave",
                    "sequence": [
                        {
                            "action": "group.set",
                            "data": {"object_id": "crew", "icon": "my:boat"},
                        }
                    ],
                }
            }
        },
    )

    answer = await async_icons_in_use(hass)

    script = {
        "kind": "script",
        "id": "script.wave",
        "name": "Wave",
        "edit_url": "/config/script/edit/wave",
    }
    assert answer["icons"]["mdi:hand-wave"] == [script]
    assert answer["icons"]["my:boat"] == [script]


@pytest.mark.usefixtures("folder")
async def test_the_answer_is_kept_until_something_changes(
    hass: HomeAssistant,
) -> None:
    """Asked again, nothing is read again. A changed area is read again."""
    registry = ar.async_get(hass)
    area = registry.async_create("Kitchen", icon="mdi:lamp")

    reader = async_get_icon_usage(hass)
    first = await reader.async_usages()
    assert await reader.async_usages() is first

    registry.async_update(area.id, icon="mdi:stove")
    await hass.async_block_till_done()

    again = await reader.async_usages()
    assert again is not first
    assert "mdi:stove" in again.icons
    assert "mdi:lamp" not in again.icons


@pytest.mark.usefixtures("folder")
async def test_a_dashboard_that_cannot_be_read_is_said(hass: HomeAssistant) -> None:
    """Not read is not unused: the answer names the dashboard."""

    async def async_load(*, force: bool) -> dict[str, Any]:
        del force
        msg = "broken"
        raise HomeAssistantError(msg)

    hass.data["lovelace"] = SimpleNamespace(
        dashboards={
            "broken": SimpleNamespace(
                url_path="broken", config={"title": "Broken"}, async_load=async_load
            )
        }
    )

    answer = await async_icons_in_use(hass)
    assert answer["not_read"] == ["broken"]


@pytest.mark.usefixtures("folder")
async def test_the_command_answers_with_the_icons(hass: HomeAssistant) -> None:
    """`spook/icons/usages` hands over what was found."""
    ar.async_get(hass).async_create("Kitchen", icon="mdi:lamp")

    connection = MagicMock()
    await icons_usages.SpookWebSocketCommand().async_handle(hass, connection, {"id": 7})

    result = connection.send_result.call_args.args
    assert result[0] == _MESSAGE_ID
    assert result[1]["icons"]["mdi:lamp"][0]["kind"] == "area"
    assert icons_usages.SpookWebSocketCommand.admin_only


@pytest.mark.usefixtures("folder")
async def test_the_tool_answers_for_the_icons_asked(hass: HomeAssistant) -> None:
    """Every icon asked, also one nothing uses. A name without a prefix is refused."""
    ar.async_get(hass).async_create("Kitchen", icon="mdi:lamp")
    tool = find_icon_usages.SpookTool()
    context = LLMContext(
        platform="test",
        context=None,
        language="en",
        assistant=None,
        device_id=None,
    )

    result = await tool._async_run(  # noqa: SLF001
        hass, {"icons": ["mdi:lamp", "my:boat", "mdi:lamp"]}, context
    )
    assert set(result.data["icons"]) == {"mdi:lamp", "my:boat"}
    assert result.data["icons"]["my:boat"] == []
    assert result.data["icons"]["mdi:lamp"][0]["name"] == "Kitchen"

    refused = await tool._async_run(  # noqa: SLF001
        hass, {"icons": ["lamp"]}, context
    )
    assert "full name" in refused.data["error"]
