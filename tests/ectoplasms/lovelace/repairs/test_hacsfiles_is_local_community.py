"""Tests for the premise that `/hacsfiles/` and `/local/community/` are one file."""

from __future__ import annotations

from http import HTTPStatus
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.components.http import StaticPathConfig
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from pytest_homeassistant.typing import ClientSessionGenerator

    from homeassistant.core import HomeAssistant

_CARD = "customElements.define('some-card', class {});\n"


def _install_card(card: Path) -> None:
    """Put a card where HACS puts it, in `www/community/<repository>/`."""
    card.parent.mkdir(parents=True)
    card.write_text(_CARD)


async def test_hacsfiles_and_local_community_serve_the_same_file(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    tmp_path: Path,
) -> None:
    """The premise of treating the two as one resource.

    Home Assistant's frontend serves `<config>/www` as `/local`, and HACS
    registers `/hacsfiles` for `<config>/www/community` in
    `async_setup_frontend_endpoint_plugin`. If that ever stops being one file
    under two names, merging them in the duplicate resources repair would
    report two different cards as one, and its fix would clear a real one.
    """
    card = Path(hass.config.path("www", "community", "some-card", "some-card.js"))
    await hass.async_add_executor_job(_install_card, card)

    # The real frontend, so `/local` is registered the way Home Assistant
    # does it. Its own files are not installed for the tests, so it gets an
    # empty development checkout instead.
    (tmp_path / "hass_frontend").mkdir()
    assert await async_setup_component(
        hass, "frontend", {"frontend": {"development_repo": str(tmp_path)}}
    )

    # What HACS registers for itself.
    await hass.http.async_register_static_paths(
        [
            StaticPathConfig(
                "/hacsfiles", hass.config.path("www/community"), cache_headers=False
            )
        ]
    )

    client = await hass_client()
    through_hacs = await client.get("/hacsfiles/some-card/some-card.js?hacstag=1")
    through_local = await client.get("/local/community/some-card/some-card.js?v=3")

    assert through_hacs.status == HTTPStatus.OK
    assert through_local.status == HTTPStatus.OK
    assert await through_hacs.text() == await through_local.text()
    assert await through_hacs.text() == _CARD
