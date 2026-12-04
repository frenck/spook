"""Tests for the lovelace.add_resource and lovelace.remove_resource actions.

Read back from what the Resources page lists: Home Assistant's own stored
resources.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
import pytest

from tests.ectoplasms.lovelace.tools.house import async_set_up_house

from tests.tool_helpers import async_call_tool

from .conftest import register_actions

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_CLOCK = "/local/clock-card.js?v=1"
_BUTTON = "/hacsfiles/button-card/button-card.js"
_GARDEN = "/local/garden-card.js"
_THEME = "https://example.com/theme.css"


def _listed(hass: HomeAssistant) -> list[tuple[str, str]]:
    """Return the resources Home Assistant holds now, as URL and type."""
    return [
        (item["url"], item["type"])
        for item in hass.data["lovelace"].resources.async_items()
    ]


async def _add(hass: HomeAssistant, **data: Any) -> None:
    """Add resources, through the action."""
    await hass.services.async_call("lovelace", "add_resource", data, blocking=True)


async def _remove(hass: HomeAssistant, **data: Any) -> None:
    """Remove resources, through the action."""
    await hass.services.async_call("lovelace", "remove_resource", data, blocking=True)


@pytest.mark.usefixtures("house")
async def test_add_resources(hass: HomeAssistant) -> None:
    """Test files are added the way the Resources page adds them, a module by default."""
    await _add(hass, url=_GARDEN)
    await _add(hass, url=[_THEME, "/local/print.css"], resource_type="css")

    assert _listed(hass) == [
        (_CLOCK, "module"),
        (_BUTTON, "module"),
        (_GARDEN, "module"),
        (_THEME, "css"),
        ("/local/print.css", "css"),
    ]


@pytest.mark.usefixtures("house")
async def test_add_is_idempotent(hass: HomeAssistant) -> None:
    """Test a file listed already is no change, asked once or twice."""
    await _add(hass, url=[_GARDEN, _GARDEN])
    stored = list(hass.data["lovelace"].resources.async_items())

    await _add(hass, url=[_GARDEN, _CLOCK])

    assert list(hass.data["lovelace"].resources.async_items()) == stored


@pytest.mark.usefixtures("house")
async def test_add_gives_a_listed_file_the_type_asked_for(
    hass: HomeAssistant,
) -> None:
    """Test a file listed under another type keeps its place, with the new type."""
    await _add(hass, url=_CLOCK, resource_type="js")

    assert _listed(hass) == [(_CLOCK, "js"), (_BUTTON, "module")]


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("urls", "key"),
    [
        ([_GARDEN, "data:text/javascript,alert(1)"], "lovelace_resource_not_a_url"),
        ([_GARDEN, "javascript:alert(1)"], "lovelace_resource_not_a_url"),
        ([_GARDEN, "card.js"], "lovelace_resource_not_a_url"),
        ([_GARDEN, "/local/my card.js"], "lovelace_resource_not_a_url"),
        ([_GARDEN, "/local/clock-card.js?v=2"], "lovelace_resource_listed_twice"),
        (
            [_GARDEN, "/local/community/button-card/button-card.js"],
            "lovelace_resource_listed_twice",
        ),
        ([_GARDEN, f"{_GARDEN}?v=2"], "lovelace_resource_listed_twice"),
    ],
)
async def test_add_refuses_before_anything_is_added(
    hass: HomeAssistant, urls: list[str], key: str
) -> None:
    """Test code, and a file listed under another URL, are refused, all of them.

    The browser would load the same file twice.
    """
    before = _listed(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _add(hass, url=urls)

    assert raised.value.translation_key == key
    assert _listed(hass) == before


@pytest.mark.usefixtures("house")
async def test_add_leaves_a_repeat_that_was_there_already(
    hass: HomeAssistant,
) -> None:
    """Test a file listed twice before is no reason to refuse it again.

    Only a repeat the call itself would make is refused. The one there
    already is the duplicate resources repair's to report.
    """
    await hass.data["lovelace"].resources.async_create_item(
        {"res_type": "module", "url": "/local/clock-card.js?v=2"}
    )
    before = _listed(hass)

    await _add(hass, url=["/local/clock-card.js?v=2", _CLOCK])
    assert _listed(hass) == before

    with pytest.raises(ServiceValidationError) as raised:
        await _add(hass, url="/local/clock-card.js?v=3")
    assert raised.value.translation_key == "lovelace_resource_listed_twice"
    assert _listed(hass) == before


@pytest.mark.usefixtures("house")
async def test_two_adds_at_once_list_the_file_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test two calls at once do not both pass the check, and list one file twice.

    Adding hands the event loop a turn before the resource is stored, the
    way loading the resources from disk would.
    """
    resources = hass.data["lovelace"].resources
    create = resources.async_create_item

    async def _create_after_a_turn(data: dict[str, Any]) -> dict[str, Any]:
        await asyncio.sleep(0)
        return await create(data)

    monkeypatch.setattr(resources, "async_create_item", _create_after_a_turn)

    results = await asyncio.gather(
        _add(hass, url=f"{_GARDEN}?v=1"),
        _add(hass, url=f"{_GARDEN}?v=2"),
        return_exceptions=True,
    )

    garden = [url for url, _kind in _listed(hass) if url.startswith(_GARDEN)]
    assert garden == [f"{_GARDEN}?v=1"]
    assert isinstance(results[1], ServiceValidationError)
    assert results[1].translation_key == "lovelace_resource_listed_twice"


@pytest.mark.usefixtures("house")
async def test_the_tool_and_the_action_at_once_list_the_file_once(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch, hass_admin_user: MockUser
) -> None:
    """Test the assistant tool holds the same lock as the action."""
    resources = hass.data["lovelace"].resources
    create = resources.async_create_item

    async def _create_after_a_turn(data: dict[str, Any]) -> dict[str, Any]:
        await asyncio.sleep(0)
        return await create(data)

    monkeypatch.setattr(resources, "async_create_item", _create_after_a_turn)

    tool, action = await asyncio.gather(
        async_call_tool(
            hass, "spook__add_resource", hass_admin_user, url=f"{_GARDEN}?v=1"
        ),
        _add(hass, url=f"{_GARDEN}?v=2"),
        return_exceptions=True,
    )

    garden = [url for url, _kind in _listed(hass) if url.startswith(_GARDEN)]
    assert garden == [f"{_GARDEN}?v=1"]
    assert not tool.error
    assert isinstance(action, ServiceValidationError)


@pytest.mark.usefixtures("house")
async def test_remove_resources(hass: HomeAssistant) -> None:
    """Test every listing of a URL goes, and one not listed is no change."""
    await hass.data["lovelace"].resources.async_create_item(
        {"res_type": "js", "url": _CLOCK}
    )

    await _remove(hass, url=[_CLOCK, "/local/nope.js"])
    assert _listed(hass) == [(_BUTTON, "module")]

    await _remove(hass, url=_CLOCK)
    assert _listed(hass) == [(_BUTTON, "module")]


async def test_resources_in_yaml_are_left_alone(
    hass: HomeAssistant, hass_storage: dict[str, Any], spook_translations: None
) -> None:
    """Test resources set in YAML are refused, by both, saying where they are."""
    _ = spook_translations
    await async_set_up_house(
        hass,
        hass_storage,
        {
            "lovelace": {
                "resource_mode": "yaml",
                "resources": [{"url": _CLOCK, "type": "module"}],
            }
        },
    )
    register_actions(hass)

    for call in (_add(hass, url=_GARDEN), _remove(hass, url=_CLOCK)):
        with pytest.raises(ServiceValidationError) as raised:
            await call
        assert raised.value.translation_key == "lovelace_resources_in_yaml"
        assert "configuration.yaml" in str(raised.value)

    assert _listed(hass) == [(_CLOCK, "module")]


@pytest.mark.usefixtures("house")
async def test_resources_are_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser, hass_admin_user: MockUser
) -> None:
    """Test somebody who is no administrator adds and removes nothing.

    An automation, with no user, and an administrator do.
    """
    before = _listed(hass)
    user = Context(user_id=hass_read_only_user.id)
    for service in ("add_resource", "remove_resource"):
        with pytest.raises(Unauthorized):
            await hass.services.async_call(
                "lovelace", service, {"url": _CLOCK}, blocking=True, context=user
            )
    assert _listed(hass) == before

    for context in (Context(), Context(user_id=hass_admin_user.id)):
        await hass.services.async_call(
            "lovelace", "add_resource", {"url": _GARDEN}, blocking=True, context=context
        )
        assert (_GARDEN, "module") in _listed(hass)
        await hass.services.async_call(
            "lovelace",
            "remove_resource",
            {"url": _GARDEN},
            blocking=True,
            context=context,
        )
        assert _listed(hass) == before
