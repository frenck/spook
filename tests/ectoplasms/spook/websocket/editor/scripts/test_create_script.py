"""Script creation conflicts."""

from __future__ import annotations

from typing import TYPE_CHECKING
from unittest.mock import patch

import pytest

from custom_components.spook.writing import config_writing

from tests.ectoplasms.spook.websocket.editor.requests import CREATE_SCRIPT, refusal

if TYPE_CHECKING:
    from pytest_homeassistant.typing import MockHAClientWebSocket


@pytest.mark.parametrize("alias", ["Hall", "Handmade", "turn_on"])
async def test_create_conflict(client: MockHAClientWebSocket, alias: str) -> None:
    """Do not shadow another script, a package or a built-in service."""
    command = {**CREATE_SCRIPT, "config": {"alias": alias, "sequence": []}}
    with patch.object(config_writing, "async_write") as write:
        assert await refusal(client, command) == "conflict"
    write.assert_not_called()
