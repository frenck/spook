"""Shared helpers for the empty areas, empty floors and unused labels tests.

What uses an area, a floor or a label beyond the registries, automations
and scripts: template helpers, template entities from YAML, and dashboards.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


def add_template_helper(hass: HomeAssistant, options: dict[str, Any]) -> None:
    """Add a template helper, as made in the UI, with these options."""
    MockConfigEntry(domain="template", title="Helper", options=options).add_to_hass(
        hass
    )


def template_helper_sensor(template: str) -> dict[str, Any]:
    """Return the options of a template sensor helper rendering this."""
    return {"template_type": "sensor", "name": "Helper", "state": template}


def _acting_on(
    target: dict[str, str], variables: dict[str, str] | None
) -> list[dict[str, Any]]:
    """Return the steps acting on this target, with these variables set first."""
    steps: list[dict[str, Any]] = [{"action": "light.turn_on", "target": target}]
    if variables:
        steps.insert(0, {"variables": variables})
    return steps


def template_helper_switch(
    target: dict[str, str], variables: dict[str, str] | None = None
) -> dict[str, Any]:
    """Return the options of a template switch helper acting on this target."""
    return {
        "template_type": "switch",
        "name": "Helper",
        "turn_on": _acting_on(target, variables),
        "turn_off": [],
    }


async def async_set_up_yaml_template(
    hass: HomeAssistant, *sections: dict[str, Any]
) -> None:
    """Set up template entities the way `template:` in YAML does."""
    assert await async_setup_component(hass, "template", {"template": list(sections)})
    await hass.async_block_till_done()


def yaml_template_sensor(template: str) -> dict[str, Any]:
    """Return a `template:` section with a sensor rendering this."""
    return {"sensor": {"name": "Counted", "state": template}}


def yaml_template_switch(
    target: dict[str, str], variables: dict[str, str] | None = None
) -> dict[str, Any]:
    """Return a `template:` section with a switch acting on this target."""
    return {
        "switch": {
            "name": "Lights",
            "state": "{{ true }}",
            "turn_on": _acting_on(target, variables),
            "turn_off": [],
        }
    }


class _Dashboard:  # pylint: disable=too-few-public-methods
    """A stored dashboard, as far as Spook reads one."""

    def __init__(self, config: dict[str, Any]) -> None:
        """Hold the dashboard's configuration."""
        self.url_path = "lovelace"
        self.config = {"title": "Home"}
        self._config = config

    async def async_load(self, **_: bool) -> dict[str, Any]:
        """Return the configuration, forced or not."""
        return self._config


class _UnreadableDashboard(_Dashboard):  # pylint: disable=too-few-public-methods
    """A dashboard that will not load, like one in broken YAML."""

    def __init__(self, error: HomeAssistantError) -> None:
        """Hold what loading it raises."""
        super().__init__({})
        self._error = error

    async def async_load(self, **_: bool) -> dict[str, Any]:
        """Fail to load."""
        raise self._error


def set_dashboard(hass: HomeAssistant, config: dict[str, Any]) -> None:
    """Make this the one dashboard there is."""
    hass.data["lovelace"] = SimpleNamespace(dashboards={"lovelace": _Dashboard(config)})


def set_unreadable_dashboard(
    hass: HomeAssistant, error: HomeAssistantError | None = None
) -> None:
    """Make the one dashboard there is one that cannot be read.

    Without an error, it will not load at all. `ConfigNotFound` is one with
    nothing stored, which is no dashboard that went unread.
    """
    dashboard = _UnreadableDashboard(error or HomeAssistantError("Broken YAML"))
    hass.data["lovelace"] = SimpleNamespace(dashboards={"lovelace": dashboard})


def on_a_view(*cards: dict[str, Any]) -> dict[str, Any]:
    """Return a dashboard with these cards on its only view."""
    return {"views": [{"path": "home", "cards": list(cards)}]}


def tapped_to(target: dict[str, str]) -> dict[str, Any]:
    """Return a button that performs an action on this target when tapped."""
    return {
        "type": "button",
        "tap_action": {
            "action": "perform-action",
            "perform_action": "light.turn_on",
            "target": target,
        },
    }


def entities_section(target: dict[str, str]) -> dict[str, Any]:
    """Return a dashboard with a section the entities strategy fills from this."""
    return {
        "views": [
            {
                "type": "sections",
                "sections": [{"strategy": {"type": "entities", "target": target}}],
            }
        ]
    }


def shown_where(target: dict[str, str]) -> dict[str, Any]:
    """Return a card only shown when someone is in a zone of this target."""
    return {
        "type": "markdown",
        "content": "Welcome home",
        "visibility": [{"condition": "location", "target": target}],
    }


def areas_strategy(**options: Any) -> dict[str, Any]:
    """Return a dashboard run by the areas strategy, with these options."""
    return {"strategy": {"type": "areas", **options}}


def rendered(hass: HomeAssistant, template: str) -> Any:
    """Return what Home Assistant renders a template to."""
    return Template(template, hass).async_render()
