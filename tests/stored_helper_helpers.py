"""Setting up UI helpers, changing them, and reading back what was stored.

Shared by the tests of the actions that change a helper as it is stored:
`<domain>.update`, `input_select.add_options` and `input_select.remove_options`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.auth.const import GROUP_ID_USER
from homeassistant.const import ATTR_ENTITY_ID, EVENT_HOMEASSISTANT_FINAL_WRITE
from homeassistant.core import Context
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from types import ModuleType

    from homeassistant.core import HomeAssistant


async def async_set_up(  # noqa: PLR0913  # pylint: disable=too-many-arguments
    hass: HomeAssistant,
    hass_storage: dict[str, Any],
    domain: str,
    items: list[dict[str, Any]],
    from_yaml: dict[str, Any],
    *actions: ModuleType,
    minor_version: int = 1,
) -> None:
    """Set up helpers made in the UI and in YAML, and Spook's actions on them."""
    hass_storage[domain] = {
        "key": domain,
        "version": 1,
        "minor_version": minor_version,
        "data": {"items": items},
    }
    assert await async_setup_component(hass, domain, {domain: from_yaml})
    await hass.async_block_till_done()

    for action in actions:
        assert action.SpookService(hass).async_register()


async def async_change(
    hass: HomeAssistant,
    domain: str,
    service: str,
    entity_id: str | list[str],
    context: Context | None = None,
    **data: Any,
) -> None:
    """Perform an action on helpers, the way an automation does."""
    await hass.services.async_call(
        domain,
        service,
        {ATTR_ENTITY_ID: entity_id, **data},
        blocking=True,
        context=context,
    )
    await hass.async_block_till_done()


async def async_stored(
    hass: HomeAssistant, hass_storage: dict[str, Any], domain: str
) -> dict[str, dict[str, Any]]:
    """Have the pending save go out, and return the helpers stored, by ID.

    What is on disk is what Home Assistant sets the helpers up from after a
    restart.
    """
    hass.bus.async_fire(EVENT_HOMEASSISTANT_FINAL_WRITE)
    await hass.async_block_till_done()
    return {item["id"]: item for item in hass_storage[domain]["data"]["items"]}


async def async_not_an_admin(hass: HomeAssistant) -> Context:
    """Return the context of somebody allowed to use helpers, not change them."""
    user = await hass.auth.async_create_user(
        "Allowed to use it", group_ids=[GROUP_ID_USER]
    )
    assert not user.is_admin
    return Context(user_id=user.id)
