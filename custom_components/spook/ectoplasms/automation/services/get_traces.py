"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.automation import DOMAIN, BaseAutomationEntity

from ....runs.trace_runs import AbstractGetTracesService


class SpookService(AbstractGetTracesService[BaseAutomationEntity]):
    """Automation service that summarizes its last runs.

    Home Assistant keeps a trace of the last runs of an automation with an
    ID, and shows them in the trace view. This hands a summary of them to
    an automation or script: when, by what trigger, how it ended, where.
    """

    domain = DOMAIN
    with_trigger = True
