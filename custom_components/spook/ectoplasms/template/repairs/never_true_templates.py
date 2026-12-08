"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.template.const import (
    CONF_ADDITIONAL_OPTIONS,
    CONF_ATTRIBUTES,
)
from homeassistant.const import (
    CONF_ACTIONS,
    CONF_CONDITIONS,
    CONF_TRIGGERS,
    EVENT_COMPONENT_LOADED,
)

from ....const import LOGGER
from ....references.extraction import blueprint_config_to_judge
from ....templates.never_true import never_true_templates
from ..configuration import EVENT_TEMPLATE_RELOADED, own_configuration
from . import AbstractSpookTemplateRepair

if TYPE_CHECKING:
    from collections.abc import Mapping


def _own_actions(config: Mapping[str, Any]) -> list[Any]:
    """Return the steps of the actions a template entity has of its own.

    Like a switch's `turn_on`. A helper made in the UI keeps some of them,
    like the away mode actions of a water heater, in a section of their own,
    which Home Assistant merges back in when it sets the helper up.
    """
    own = own_configuration(config)
    if isinstance(additional := own.pop(CONF_ADDITIONAL_OPTIONS, None), dict):
        own |= additional

    steps: list[Any] = []
    for key, value in own.items():
        # The names of its attributes are the user's: one called
        # `condition` is something the entity shows.
        if key == CONF_ATTRIBUTES:
            continue

        if isinstance(value, list):
            steps.extend(value)
        # The UI stores an action of a single step as it is, without a list
        # around it. Home Assistant makes it a list when it sets it up.
        elif isinstance(value, dict):
            steps.append(value)
    return steps


def _as_automation(config: Mapping[str, Any]) -> dict[str, Any]:
    """Return what of a template entity has to pass, shaped like an automation.

    The triggers, conditions and actions of a trigger based section, and the
    actions of the entity's own as more actions. Its state, availability,
    icon and the like render to a value: nothing there has to pass.
    """
    return {
        CONF_TRIGGERS: config.get(CONF_TRIGGERS),
        CONF_CONDITIONS: config.get(CONF_CONDITIONS),
        CONF_ACTIONS: [*(config.get(CONF_ACTIONS) or []), *_own_actions(config)],
    }


class SpookRepair(AbstractSpookTemplateRepair):
    """Spook repair finds templates in template entities that can never pass.

    A template condition passes only on `true`, a template trigger only on
    something that reads as true. One written so that it can never render
    that, like text in quotes or without any `{{ }}`, loads fine and never
    passes, and Home Assistant says nothing: the entity never updates, or
    its action stops halfway. Read the way the automation repair reads an
    automation. Only the template's own text is read, so looking again after
    a reload is enough.
    """

    repair = "template_never_true_templates"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_TEMPLATE_RELOADED,
    }

    def _async_never_true_in(
        self, config: Mapping[str, Any], *, made_from_blueprint: bool
    ) -> set[str]:
        """Return the templates in a template's configuration that can never pass."""
        # What a blueprint switches off with a template never runs, and
        # whoever uses the blueprint cannot change it anyway. Judged without
        # the attributes: one called `enabled` is something the entity shows,
        # not a switch.
        return never_true_templates(
            self.hass,
            "automation",
            blueprint_config_to_judge(
                _as_automation(config), made_from_blueprint=made_from_blueprint
            ),
        )

    async def async_inspect(self) -> None:
        """Trigger an inspection."""
        LOGGER.debug("Spook is inspecting: %s", self.repair)

        await self._async_report_each(self._async_never_true_in, listed_as="templates")
