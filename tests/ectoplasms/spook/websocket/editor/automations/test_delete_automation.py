"""Remove only the revision selected in the editor."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest

from homeassistant.config import async_hass_config_yaml
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.spook.writing import config_writing
from custom_components.spook.writing.managed_editor import SCRIPTS

from tests.ectoplasms.spook.websocket.editor.requests import CHECK, ask, refusal

if TYPE_CHECKING:
    from pathlib import Path

    from pytest_homeassistant.typing import WebSocketGenerator

    from homeassistant.core import HomeAssistant

pytestmark = pytest.mark.usefixtures("skip_dependency_setup")


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Use overlapping keys across domains and an unrelated item in each file."""
    (tmp_path / "configuration.yaml").write_text("""
automation: !include automations.yaml
script: !include scripts.yaml
""")
    (tmp_path / "automations.yaml").write_text("""
- {id: hall, alias: Hall, triggers: [], actions: []}
- {id: kitchen, alias: Kitchen, triggers: [], actions: []}
""")
    (tmp_path / "scripts.yaml").write_text("""
hall: {alias: Hall, sequence: []}
kitchen: {alias: Kitchen, sequence: []}
""")
    return str(tmp_path)


@pytest.mark.usefixtures("editor_home")
@pytest.mark.parametrize("domain", ["automation", "script"])
async def test_delete(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    domain: str,
) -> None:
    """Check permissions, conflicts, failed writes and removal from the running home."""
    client = await hass_ws_client(hass)

    delete = {"type": f"spook/editor/delete_{domain}", "key": "hall", "revision": "old"}
    other = await hass_ws_client(hass, hass_read_only_access_token)
    assert await refusal(other, delete) == "unauthorized"
    assert await refusal(client, delete) == "negotiation_required"
    checked = await ask(client, CHECK)
    assert f"{domain}.delete" in checked["result"]["capabilities"]
    entity_id = f"{domain}.hall"
    opened = await ask(
        client, {"type": f"spook/editor/open_{domain}", "entity_id": entity_id}
    )
    assert await refusal(client, delete) == "conflict"
    delete["revision"] = opened["result"]["revision"]
    with patch.object(config_writing, "async_write", side_effect=OSError):
        assert await refusal(client, delete) == "storage_error"
    assert hass.states.get(entity_id)
    assert (await ask(client, delete))["result"] == {
        "deleted": True,
        "loaded": True,
        "load_error": None,
    }
    await hass.async_block_till_done()
    assert er.async_get(hass).async_get(entity_id) is None
    assert hass.states.get(entity_id) is None
    if domain == "script":
        assert not hass.services.has_service("script", "hall")
    assert await refusal(client, delete) == "conflict"
    await _assert_remaining(hass, entity_id)


async def _assert_remaining(hass: HomeAssistant, entity_id: str) -> None:
    """Only the selected document should have disappeared."""
    for kind in ("script", "automation"):
        current = await config_writing.async_current(hass, config_writing.kind_of(kind))
        for key in ("hall", "kitchen"):
            name = f"{kind}.{key}"
            assert bool(
                config_writing.stored(hass, config_writing.kind_of(kind), current, key)
            ) == (name != entity_id)
            assert bool(hass.states.get(name)) == (name != entity_id)


async def test_delete_while_registry_changes(hass: HomeAssistant) -> None:
    """An old entity ID can be reused before the executor returns."""
    config = await async_hass_config_yaml(hass)
    assert await async_setup_component(hass, "script", config)
    item = await SCRIPTS.async_open(hass, "script.hall")
    registry = er.async_get(hass)
    write = config_writing.async_write

    async def write_and_rename(*args: Any) -> None:
        await write(*args)
        registry.async_update_entity("script.hall", new_entity_id="script.entry")
        registry.async_update_entity("script.kitchen", new_entity_id="script.hall")

    with patch.object(config_writing, "async_write", write_and_rename):
        with pytest.raises(Unauthorized):
            await SCRIPTS.async_delete(
                hass,
                item.key,
                item.revision,
                check_access=Mock(side_effect=Unauthorized),
            )
        result = await SCRIPTS.async_delete(
            hass, item.key, item.revision, check_access=Mock()
        )
    assert result.deleted
    assert not result.loaded
    assert result.load_error
    assert registry.async_get_entity_id("script", "script", "kitchen") == "script.hall"
