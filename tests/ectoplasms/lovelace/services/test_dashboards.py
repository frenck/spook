"""Tests for the lovelace.create_dashboard and lovelace.delete_dashboard actions.

A dashboard comes and goes the way the dashboards page makes and deletes
one, so these read the result back from what the dashboards page reads:
Home Assistant's dashboards, the panels of the sidebar, and its storage.
"""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components import frontend
from homeassistant.components.frontend import DATA_PANELS
from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.core import Context
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
import pytest

from custom_components.spook.dashboards.writing import dashboards_collection
from tests.ectoplasms.lovelace.tools.house import (
    HALLWAY,
    KITCHEN,
    MAP,
    async_saved,
    hallway,
    kitchen,
)
from tests.tool_helpers import async_call_tool

if TYPE_CHECKING:
    from pytest_homeassistant.common import MockUser

    from homeassistant.core import HomeAssistant, ServiceResponse

pytestmark = pytest.mark.usefixtures("house")

GUEST = "dashboard-guest"
WELCOME = {"title": "Welcome", "views": [{"title": "Hello", "cards": []}]}


async def _create(hass: HomeAssistant, **data: Any) -> ServiceResponse:
    """Make a dashboard, through the action."""
    return await hass.services.async_call(
        "lovelace", "create_dashboard", data, blocking=True, return_response=True
    )


async def _delete(hass: HomeAssistant, **data: Any) -> ServiceResponse:
    """Delete dashboards, through the action."""
    return await hass.services.async_call(
        "lovelace", "delete_dashboard", data, blocking=True, return_response=True
    )


def _dashboards(hass: HomeAssistant) -> set[str | None]:
    """Return the URL paths of the dashboards Home Assistant has now."""
    return set(hass.data["lovelace"].dashboards)


def _stored(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Return the dashboards the dashboards page lists, as stored."""
    return list(dashboards_collection(hass).async_items())


async def test_create_a_dashboard_with_its_configuration(
    hass: HomeAssistant,
) -> None:
    """Test it is made like the dashboards page makes one, holding its config."""
    response = await _create(
        hass,
        url_path=GUEST,
        title="Guest",
        icon="mdi:account-star",
        show_in_sidebar=False,
        require_admin=True,
        config=WELCOME,
    )

    assert response == {
        "url_path": GUEST,
        "title": "Guest",
        "icon": "mdi:account-star",
        "show_in_sidebar": False,
        "require_admin": True,
        "config": WELCOME,
        "created": True,
    }
    dashboard = hass.data["lovelace"].dashboards[GUEST]
    assert dashboard.mode == "storage"
    assert dashboard.config["title"] == "Guest"
    assert GUEST in hass.data[DATA_PANELS]
    assert hass.data[DATA_PANELS][GUEST].sidebar_icon == "mdi:account-star"
    assert await async_saved(hass, GUEST) == WELCOME


async def test_create_a_dashboard_without_a_configuration(
    hass: HomeAssistant,
) -> None:
    """Test it opens with what Home Assistant makes up, like a fresh one does."""
    # Empty is no icon, like on the dashboards page.
    response = await _create(hass, url_path=GUEST, title="Guest", icon="")

    assert response == {
        "url_path": GUEST,
        "title": "Guest",
        "show_in_sidebar": True,
        "require_admin": False,
        "config": None,
        "created": True,
    }
    with pytest.raises(ServiceValidationError) as raised:
        await hass.services.async_call(
            "lovelace",
            "get_config",
            {"url_path": GUEST},
            blocking=True,
            return_response=True,
        )
    assert raised.value.translation_key == "lovelace_dashboard_not_saved"


@pytest.mark.parametrize(
    ("data", "key"),
    [
        ({"url_path": "Guest Room"}, "lovelace_url_path_not_a_slug"),
        ({"url_path": "guest.room"}, "lovelace_url_path_not_a_slug"),
        ({"url_path": "guest"}, "lovelace_url_path_without_hyphen"),
        ({"url_path": "guest-"}, "lovelace_url_path_without_hyphen"),
        ({"url_path": "dashboard-yaml"}, "lovelace_url_path_taken"),
        ({"url_path": "developer-tools"}, "lovelace_url_path_taken"),
        ({"title": "  "}, "lovelace_dashboard_without_title"),
        ({"icon": "account-star"}, "lovelace_invalid_icon"),
        ({"config": {"title": "No views"}}, "lovelace_config_not_a_dashboard"),
        ({"config": {"views": "Home"}}, "lovelace_config_views_not_a_list"),
    ],
)
async def test_create_refuses_before_anything_is_made(
    hass: HomeAssistant, data: dict[str, Any], key: str
) -> None:
    """Test the rules of the dashboards page, and nothing is made by a refusal.

    The URL path takes letters, digits, underscores and hyphens, with a
    hyphen in between, and none a dashboard or a page of Home Assistant has.
    """
    frontend.async_register_built_in_panel(hass, "developer-tools", require_admin=True)
    dashboards, stored = _dashboards(hass), _stored(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _create(hass, **{"url_path": GUEST, "title": "Guest", **data})

    assert raised.value.translation_key == key
    assert _dashboards(hass) == dashboards
    assert _stored(hass) == stored


@pytest.mark.parametrize("url_path", ["Kitchen-Tablet", "guest_room-x", "a-b-c_9"])
async def test_create_takes_what_the_dashboards_page_takes(
    hass: HomeAssistant, url_path: str
) -> None:
    """Test capitals and underscores are fine, and the dashboard is used by them.

    Read, saved and deleted by the URL path exactly as it was made.
    """
    await _create(hass, url_path=url_path, title="Tablet")
    await hass.services.async_call(
        "lovelace",
        "save_config",
        {"url_path": url_path, "config": WELCOME},
        blocking=True,
    )

    read = await hass.services.async_call(
        "lovelace",
        "get_config",
        {"url_path": url_path},
        blocking=True,
        return_response=True,
    )
    assert read == {"url_path": url_path, "mode": "storage", "config": WELCOME}

    response = await _delete(hass, url_path=url_path)
    assert response["dashboards"][0]["url_path"] == url_path
    assert url_path not in _dashboards(hass)


async def test_two_dashboards_that_differ_only_in_capitals(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test each is used by its URL path exactly as written, never the other.

    A read in other capitals is refused when it could be either. A change
    is refused in other capitals, naming the one that is there.
    """
    await _create(hass, url_path="Kitchen-Tablet", title="Big", config=WELCOME)
    await _create(hass, url_path="kitchen-tablet", title="Small")

    read = await hass.services.async_call(
        "lovelace",
        "get_config",
        {"url_path": "Kitchen-Tablet"},
        blocking=True,
        return_response=True,
    )
    assert read["config"] == WELCOME

    for service, data, key in (
        ("get_config", {"url_path": "KITCHEN-TABLET"}, "lovelace_dashboard_ambiguous"),
        (
            "save_config",
            {"url_path": "KITCHEN-TABLET", "config": WELCOME},
            "lovelace_dashboard_not_exact",
        ),
        (
            "delete_dashboard",
            {"url_path": "KITCHEN-TABLET"},
            "lovelace_dashboard_not_exact",
        ),
    ):
        with pytest.raises(ServiceValidationError) as raised:
            await hass.services.async_call(
                "lovelace", service, data, blocking=True, return_response=True
            )
        assert raised.value.translation_key == key
        assert "Kitchen-Tablet, kitchen-tablet" in str(raised.value)

    tool = await async_call_tool(
        hass, "spook__delete_dashboard", hass_admin_user, dashboard="KITCHEN-TABLET"
    )
    assert tool.error
    assert "other capitals" in tool.data["error"]

    response = await _delete(hass, url_path="kitchen-tablet")
    assert [dashboard["title"] for dashboard in response["dashboards"]] == ["Small"]
    assert "Kitchen-Tablet" in _dashboards(hass)
    assert await async_saved(hass, "Kitchen-Tablet") == WELCOME


async def test_one_dashboard_in_other_capitals(hass: HomeAssistant) -> None:
    """Test a read finds the one there is; a change wants it exactly as written."""
    await _create(hass, url_path="Kitchen-Tablet", title="Big", config=WELCOME)

    read = await hass.services.async_call(
        "lovelace",
        "get_config",
        {"url_path": "kitchen-tablet"},
        blocking=True,
        return_response=True,
    )
    assert read["url_path"] == "Kitchen-Tablet"

    with pytest.raises(ServiceValidationError) as raised:
        await hass.services.async_call(
            "lovelace",
            "save_config",
            {"url_path": "kitchen-tablet", "config": {"views": []}},
            blocking=True,
        )
    assert raised.value.translation_key == "lovelace_dashboard_not_exact"
    assert await async_saved(hass, "Kitchen-Tablet") == WELCOME


async def test_create_is_idempotent(hass: HomeAssistant) -> None:
    """Test one the dashboards page has already is no change, and says so."""
    stored = _stored(hass)

    response = await _create(
        hass, url_path=KITCHEN, title="Something else", config=WELCOME
    )

    assert response == {
        "url_path": KITCHEN,
        "title": "Kitchen",
        "show_in_sidebar": True,
        "require_admin": False,
        "config": kitchen(),
        "created": False,
    }
    assert _stored(hass) == stored
    assert await async_saved(hass) == kitchen()


async def test_create_hands_out_a_copy_of_one_there(hass: HomeAssistant) -> None:
    """Test changing what came back for one there already leaves it alone."""
    response = await _create(hass, url_path=KITCHEN, title="Kitchen")
    assert response is not None
    response["config"]["views"].clear()

    assert await async_saved(hass) == kitchen()


async def test_create_refuses_a_dashboard_without_a_panel(hass: HomeAssistant) -> None:
    """Test a URL path a dashboard has is taken, also when it has no panel.

    Home Assistant leaves a new dashboard unset up when one has its URL
    path, and saving into it would save into the other one.
    """
    frontend.async_remove_panel(hass, "dashboard-yaml")

    with pytest.raises(ServiceValidationError) as raised:
        await _create(hass, url_path="dashboard-yaml", title="Guest", config=WELCOME)

    assert raised.value.translation_key == "lovelace_url_path_taken"
    assert all(item["url_path"] != "dashboard-yaml" for item in _stored(hass))


async def test_delete_hands_back_what_makes_it_again(hass: HomeAssistant) -> None:
    """Test a deleted dashboard is gone, and what comes back makes it again."""
    response = await _delete(hass, url_path=KITCHEN)

    assert response == {
        "dashboards": [
            {
                "url_path": KITCHEN,
                "title": "Kitchen",
                "show_in_sidebar": True,
                "require_admin": False,
                "config": kitchen(),
            }
        ],
        "not_found": [],
    }
    assert KITCHEN not in _dashboards(hass)
    assert KITCHEN not in hass.data[DATA_PANELS]
    assert all(item["url_path"] != KITCHEN for item in _stored(hass))

    await _create(hass, **response["dashboards"][0])
    assert await async_saved(hass) == kitchen()


async def test_delete_many_at_once(hass: HomeAssistant) -> None:
    """Test a list goes in one call, each named once, however often given."""
    response = await _delete(hass, url_path=[KITCHEN, HALLWAY, f"/{KITCHEN}/"])

    assert [dashboard["url_path"] for dashboard in response["dashboards"]] == [
        KITCHEN,
        HALLWAY,
    ]
    assert response["dashboards"][1]["config"] == hallway()
    assert not {KITCHEN, HALLWAY} & _dashboards(hass)


async def test_delete_a_dashboard_never_saved(hass: HomeAssistant) -> None:
    """Test one Home Assistant made up goes too, with no configuration to give."""
    await _create(hass, url_path=GUEST, title="Guest")

    response = await _delete(hass, url_path=GUEST)

    assert response["dashboards"][0]["config"] is None
    assert GUEST not in _dashboards(hass)


async def test_delete_the_map_onboarding_made(hass: HomeAssistant) -> None:
    """Test the Map Home Assistant made itself goes, and comes back the same.

    The dashboards page has a delete for it too. Made again from what
    deleting it handed back, without a hyphen, the way Home Assistant made it.
    """
    await dashboards_collection(hass).async_create_item(
        {
            "allow_single_word": True,
            "icon": "mdi:map",
            "title": "Map",
            "url_path": "map",
        }
    )
    await (
        hass.data["lovelace"]
        .dashboards["map"]
        .async_save({"strategy": {"type": "map"}})
    )
    stored = next(item for item in _stored(hass) if item["url_path"] == "map")

    response = await _delete(hass, url_path="map")

    assert response["dashboards"][0]["config"] == {"strategy": {"type": "map"}}
    assert "map" not in _dashboards(hass)

    made = await _create(hass, **response["dashboards"][0])

    assert made["created"] is True
    assert "map" in hass.data[DATA_PANELS]
    again = next(item for item in _stored(hass) if item["url_path"] == "map")
    assert {key: value for key, value in again.items() if key != "id"} == {
        key: value for key, value in stored.items() if key != "id"
    }
    assert await async_saved(hass, "map") == {"strategy": {"type": "map"}}


async def test_create_takes_no_other_url_path_without_a_hyphen(
    hass: HomeAssistant,
) -> None:
    """Test only the Map goes without a hyphen, not any other single word."""
    with pytest.raises(ServiceValidationError) as raised:
        await _create(hass, url_path="maps", title="Maps")

    assert raised.value.translation_key == "lovelace_url_path_without_hyphen"


@pytest.mark.parametrize(
    ("url_paths", "key"),
    [
        ([KITCHEN, "dashboard-yaml"], "lovelace_dashboard_in_yaml"),
        ([KITCHEN, "lovelace"], "lovelace_default_dashboard_kept"),
        ([KITCHEN, ""], "lovelace_default_dashboard_kept"),
    ],
)
async def test_delete_is_all_or_nothing(
    hass: HomeAssistant, url_paths: list[str], key: str
) -> None:
    """Test one that stays keeps every other one there too."""
    dashboards, stored = _dashboards(hass), _stored(hass)

    with pytest.raises(ServiceValidationError) as raised:
        await _delete(hass, url_path=url_paths)

    assert raised.value.translation_key == key
    assert _dashboards(hass) == dashboards
    assert _stored(hass) == stored
    assert await async_saved(hass) == kitchen()


async def test_delete_hands_back_a_save_made_while_another_went(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test what comes back is what each dashboard held as it went.

    The hallway is saved in the dashboard editor while the kitchen is being
    deleted. What comes back for the hallway is that save, not what it held
    before.
    """
    collection = dashboards_collection(hass)
    delete = collection.async_delete_item
    saved_meanwhile = {"views": [{"title": "Saved meanwhile", "cards": []}]}

    async def _delete_and_save_the_hallway(item_id: str) -> None:
        await delete(item_id)
        if item_id == "kitchen":
            await hass.data["lovelace"].dashboards[HALLWAY].async_save(saved_meanwhile)

    monkeypatch.setattr(collection, "async_delete_item", _delete_and_save_the_hallway)

    response = await _delete(hass, url_path=[KITCHEN, HALLWAY])

    assert [dashboard["config"] for dashboard in response["dashboards"]] == [
        kitchen(),
        saved_meanwhile,
    ]


async def test_delete_names_one_deleted_meanwhile_as_not_found(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a dashboard the dashboards page deletes during the batch is not found.

    The hallway goes on the dashboards page while the kitchen is being
    deleted. The batch goes on, and names it.
    """
    collection = dashboards_collection(hass)
    delete = collection.async_delete_item

    async def _delete_and_the_hallway_too(item_id: str) -> None:
        await delete(item_id)
        if item_id == "kitchen":
            await delete("hallway")

    monkeypatch.setattr(collection, "async_delete_item", _delete_and_the_hallway_too)

    response = await _delete(hass, url_path=[KITCHEN, HALLWAY])

    assert [dashboard["url_path"] for dashboard in response["dashboards"]] == [KITCHEN]
    assert response["not_found"] == [HALLWAY]
    assert not {KITCHEN, HALLWAY} & _dashboards(hass)


async def test_delete_puts_back_what_went_when_a_later_one_fails(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test all of them, or none, also when Home Assistant fails halfway.

    The kitchen goes, the hallway fails to. The kitchen comes back, with its
    settings and its configuration, and nothing is lost.
    """
    collection = dashboards_collection(hass)
    delete = collection.async_delete_item
    settings = next(item for item in _stored(hass) if item["url_path"] == KITCHEN)

    async def _fail_the_hallway(item_id: str) -> None:
        if item_id == "hallway":
            msg = "disk full"
            raise HomeAssistantError(msg)
        await delete(item_id)

    monkeypatch.setattr(collection, "async_delete_item", _fail_the_hallway)

    with pytest.raises(HomeAssistantError) as raised:
        await _delete(hass, url_path=[KITCHEN, HALLWAY])

    assert raised.value.translation_key == "lovelace_dashboards_not_deleted"
    assert {KITCHEN, HALLWAY} <= _dashboards(hass)
    assert KITCHEN in hass.data[DATA_PANELS]
    # Home Assistant gives it a new ID of its own to store it under.
    again = next(item for item in _stored(hass) if item["url_path"] == KITCHEN)
    assert {key: value for key, value in again.items() if key != "id"} == {
        key: value for key, value in settings.items() if key != "id"
    }
    assert await async_saved(hass) == kitchen()
    assert await async_saved(hass, HALLWAY) == hallway()


async def test_delete_puts_back_one_gone_before_its_delete_failed(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a delete that fails after Home Assistant took it out is put back too.

    Home Assistant takes the hallway out of the collection, the sidebar
    and its dashboards, and then fails to remove its file.
    """
    collection = dashboards_collection(hass)
    delete = collection.async_delete_item

    async def _gone_then_fail(item_id: str) -> None:
        await delete(item_id)
        if item_id == "hallway":
            msg = "read-only file system"
            raise PermissionError(msg)

    monkeypatch.setattr(collection, "async_delete_item", _gone_then_fail)

    with pytest.raises(HomeAssistantError) as raised:
        await _delete(hass, url_path=[KITCHEN, HALLWAY])

    assert raised.value.translation_key == "lovelace_dashboards_not_deleted"
    assert {KITCHEN, HALLWAY} <= _dashboards(hass)
    assert {KITCHEN, HALLWAY} <= set(hass.data[DATA_PANELS])
    assert await async_saved(hass) == kitchen()
    assert await async_saved(hass, HALLWAY) == hallway()


async def test_delete_names_one_it_could_not_put_back(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a put back that fails stops none of the others, and is named."""
    collection = dashboards_collection(hass)
    delete = collection.async_delete_item
    create = collection.async_create_item

    async def _fail_the_map(item_id: str) -> None:
        if item_id == "map":
            msg = "disk full"
            raise HomeAssistantError(msg)
        await delete(item_id)

    async def _not_the_kitchen(data: dict[str, Any]) -> dict[str, Any]:
        if data["url_path"] == KITCHEN:
            msg = "disk full"
            raise HomeAssistantError(msg)
        return await create(data)

    monkeypatch.setattr(collection, "async_delete_item", _fail_the_map)
    monkeypatch.setattr(collection, "async_create_item", _not_the_kitchen)

    with pytest.raises(HomeAssistantError) as raised:
        await _delete(hass, url_path=[KITCHEN, HALLWAY, MAP])

    assert raised.value.translation_key == "lovelace_dashboards_not_put_back"
    assert KITCHEN in str(raised.value)
    assert HALLWAY not in str(raised.value)
    assert {HALLWAY, MAP} <= _dashboards(hass)
    assert await async_saved(hass, HALLWAY) == hallway()


async def test_create_takes_back_a_dashboard_whose_config_was_not_saved(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test a dashboard is not left half made, so trying again makes it whole."""
    stored = _stored(hass)
    save = LovelaceStorage.async_save

    async def _fail(*_args: Any) -> None:
        msg = "disk full"
        raise HomeAssistantError(msg)

    monkeypatch.setattr(LovelaceStorage, "async_save", _fail)
    with pytest.raises(HomeAssistantError) as raised:
        await _create(hass, url_path=GUEST, title="Guest", config=WELCOME)

    assert raised.value.translation_key == "lovelace_dashboard_config_not_saved"
    assert GUEST not in _dashboards(hass)
    assert GUEST not in hass.data[DATA_PANELS]
    assert _stored(hass) == stored

    monkeypatch.setattr(LovelaceStorage, "async_save", save)
    response = await _create(hass, url_path=GUEST, title="Guest", config=WELCOME)

    assert response["created"] is True
    assert await async_saved(hass, GUEST) == WELCOME


async def test_delete_is_idempotent(hass: HomeAssistant) -> None:
    """Test one that is not there is no change, and is named as not found."""
    first = await _delete(hass, url_path=[KITCHEN, "dashboard-nope"])
    again = await _delete(hass, url_path=[KITCHEN, "dashboard-nope"])

    assert [dashboard["url_path"] for dashboard in first["dashboards"]] == [KITCHEN]
    assert first["not_found"] == ["dashboard-nope"]
    assert again == {"dashboards": [], "not_found": [KITCHEN, "dashboard-nope"]}
    assert KITCHEN not in _dashboards(hass)


async def test_delete_refuses_the_default_dashboard_made_in_the_ui(
    hass: HomeAssistant,
) -> None:
    """Test the Overview stays, also once it is a dashboard of the dashboards page.

    Home Assistant moves the old default dashboard into one called
    `lovelace`, made through the same collection as any other, before it
    registers the panel of the old one.
    """
    frontend.async_remove_panel(hass, "lovelace")
    await dashboards_collection(hass).async_create_item(
        {"allow_single_word": True, "title": "Overview", "url_path": "lovelace"}
    )

    with pytest.raises(ServiceValidationError) as raised:
        await _delete(hass, url_path="lovelace")

    assert raised.value.translation_key == "lovelace_default_dashboard_kept"
    assert "lovelace" in _dashboards(hass)


async def test_create_and_delete_are_for_administrators(
    hass: HomeAssistant, hass_read_only_user: MockUser, hass_admin_user: MockUser
) -> None:
    """Test somebody who is no administrator makes and deletes nothing.

    An automation, with no user, and an administrator do.
    """
    user = Context(user_id=hass_read_only_user.id)
    for service, data in (
        ("create_dashboard", {"url_path": GUEST, "title": "Guest"}),
        ("delete_dashboard", {"url_path": KITCHEN}),
    ):
        with pytest.raises(Unauthorized):
            await hass.services.async_call(
                "lovelace", service, data, blocking=True, context=user
            )
    assert GUEST not in _dashboards(hass)
    assert KITCHEN in _dashboards(hass)

    for context, url_path in (
        (Context(), GUEST),
        (Context(user_id=hass_admin_user.id), "dashboard-visitor"),
    ):
        await hass.services.async_call(
            "lovelace",
            "create_dashboard",
            {"url_path": url_path, "title": "Guest"},
            blocking=True,
            context=context,
        )
        await hass.services.async_call(
            "lovelace",
            "delete_dashboard",
            {"url_path": url_path},
            blocking=True,
            context=context,
        )
    assert not {GUEST, "dashboard-visitor"} & _dashboards(hass)


async def test_the_tools_refuse_what_the_actions_refuse(
    hass: HomeAssistant, hass_admin_user: MockUser
) -> None:
    """Test the assistant tools hold a dashboard to the same rules, in the same words."""
    for tool, args, service, data in (
        (
            "spook__create_dashboard",
            {"title": "Guest", "url_path": "guest"},
            "create_dashboard",
            {"title": "Guest", "url_path": "guest"},
        ),
        (
            "spook__delete_dashboard",
            {"dashboard": "dashboard-yaml"},
            "delete_dashboard",
            {"url_path": "dashboard-yaml"},
        ),
    ):
        result = await async_call_tool(hass, tool, hass_admin_user, **args)
        with pytest.raises(ServiceValidationError) as raised:
            await hass.services.async_call("lovelace", service, data, blocking=True)

        assert result.error
        assert result.data["error"].startswith(str(raised.value))
