"""Tests for spook__add_resource and spook__delete_resource."""

# pylint: disable=wrong-import-order,redefined-outer-name
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from custom_components.spook.ectoplasms.lovelace.tools import delete_resource
from custom_components.spook.resource_usage import file_name_of, named_alike
import pytest

from tests.tool_helpers import async_call_tool

from .house import KITCHEN, async_set_up_house

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant

_ADD = "spook__add_resource"
_DELETE = "spook__delete_resource"

_CLOCK = "/local/clock-card.js?v=1"
_BUTTON = "/hacsfiles/button-card/button-card.js"


@pytest.fixture
async def house(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    """Set up the house with its dashboards and resources, loaded."""
    await async_set_up_house(hass, hass_storage)
    # Stored resources load the first time somebody asks for them.
    await hass.data["lovelace"].resources.async_get_info()


def _urls(hass: HomeAssistant) -> list[tuple[str, str]]:
    """Return the resources Home Assistant holds now, as URL and type."""
    return [
        (item["url"], item["type"])
        for item in hass.data["lovelace"].resources.async_items()
    ]


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("url", "kind"),
    [
        ("/local/garden-card.js", "module"),
        ("https://example.com/theme.css", "css"),
    ],
)
async def test_add_a_resource(
    hass: HomeAssistant, hass_admin_user: MockUser, url: str, kind: str
) -> None:
    """Test a URL is added the way the Resources page adds one."""
    result = await async_call_tool(hass, _ADD, hass_admin_user, url=url, type=kind)

    assert not result.error, result.data
    assert result.data["action"] == "added"
    assert _urls(hass)[-1] == (url, kind)


@pytest.mark.usefixtures("house")
@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("data:text/javascript,alert(1)", "never added"),
        ("javascript:alert(1)", "never added"),
        ("card.js", "never added"),
        ("ftp://example.com/card.js", "never added"),
        ("/local/my card.js", "spaces"),
        ("", "needs a URL"),
        (_CLOCK, "is a resource already"),
        ("/local/clock-card.js?v=2", "load it twice"),
        ("/local/clock-card.js#v2", "load it twice"),
        ("/local/community/button-card/button-card.js", "load it twice"),
    ],
)
async def test_add_resource_refusals(
    hass: HomeAssistant, hass_admin_user: MockUser, url: str, message: str
) -> None:
    """Test code, no URL at all, and a file listed already are refused."""
    before = _urls(hass)

    result = await async_call_tool(hass, _ADD, hass_admin_user, url=url)

    assert result.error
    assert message in result.data["error"]
    assert _urls(hass) == before


@pytest.mark.usefixtures("house")
async def test_delete_a_resource(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a resource no dashboard uses a card of goes."""
    result = await async_call_tool(hass, _DELETE, hass_admin_user, url=_BUTTON)

    assert not result.error, result.data
    assert result.data["deleted"] == 1
    assert "cards_named_like_it" not in result.data
    assert _urls(hass) == [(_CLOCK, "module")]


@pytest.mark.usefixtures("house")
async def test_delete_a_resource_in_use(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a resource a dashboard uses a card of stays, until the person says so."""
    refused = await async_call_tool(hass, _DELETE, hass_admin_user, url=_CLOCK)

    assert refused.error
    assert "delete_anyway" in refused.data["error"]
    assert refused.data["cards_named_like_it"] == {"custom:clock-card": [KITCHEN]}
    assert (_CLOCK, "module") in _urls(hass)

    deleted = await async_call_tool(
        hass, _DELETE, hass_admin_user, url=_CLOCK, delete_anyway=True
    )

    assert not deleted.error, deleted.data
    assert deleted.data["cards_named_like_it"] == {"custom:clock-card": [KITCHEN]}
    assert "stop showing" in deleted.data["note"]
    assert _urls(hass) == [(_BUTTON, "module")]


@pytest.mark.usefixtures("house")
async def test_delete_resource_refused_when_it_changed_meanwhile(
    hass: HomeAssistant, hass_admin_user: MockUser, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test an ID given another URL while Spook looked for cards is not deleted."""
    resources = hass.data["lovelace"].resources
    looking = delete_resource.async_custom_types_in_use

    async def _looking_while_it_changes(*args: Any) -> dict[str, set[str]]:
        """Look for the cards, while the Resources page changes the URL."""
        await resources.async_update_item("button", {"url": "/local/other.js"})
        return await looking(*args)

    monkeypatch.setattr(
        delete_resource, "async_custom_types_in_use", _looking_while_it_changes
    )

    result = await async_call_tool(hass, _DELETE, hass_admin_user, url=_BUTTON)

    assert result.error
    assert "changed while Spook looked" in result.data["error"]
    assert ("/local/other.js", "module") in _urls(hass)


@pytest.mark.parametrize(
    "url",
    ["/local/clock-card.js", "/local/clock-card.js?v=2", "/local/clock-card.js#v2"],
)
def test_a_card_is_named_like_its_file(url: str) -> None:
    """Test the query string and the fragment are no part of the file's name."""
    assert file_name_of(url) == "clock-card"
    assert named_alike(file_name_of(url), "clock-card")


@pytest.mark.usefixtures("house")
async def test_delete_a_resource_that_is_not_there(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test a URL nobody listed is refused, with where to look."""
    result = await async_call_tool(hass, _DELETE, hass_admin_user, url="/local/nope.js")

    assert result.error
    assert "spook__list_resources" in result.data["error"]


async def test_resources_in_yaml_are_left_alone(
    hass: HomeAssistant, hass_storage: dict[str, Any], hass_admin_user: MockUser
) -> None:
    """Test resources set in YAML are refused, by both, with where they are."""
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

    added = await async_call_tool(hass, _ADD, hass_admin_user, url="/local/new.js")
    deleted = await async_call_tool(hass, _DELETE, hass_admin_user, url=_CLOCK)

    for result in (added, deleted):
        assert result.error
        assert "configuration.yaml" in result.data["error"]
    assert _urls(hass) == [(_CLOCK, "module")]


@pytest.mark.usefixtures("house")
async def test_resource_tools_refuse_who_is_not_an_administrator(
    hass: HomeAssistant, hass_read_only_user: MockUser
) -> None:
    """Test a user who is no administrator, or no user at all, changes nothing."""
    before = _urls(hass)

    for user in (hass_read_only_user, None):
        added = await async_call_tool(hass, _ADD, user, url="/local/new.js")
        deleted = await async_call_tool(hass, _DELETE, user, url=_BUTTON)
        assert added.error
        assert deleted.error

    assert _urls(hass) == before
