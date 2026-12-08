"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.script import DOMAIN, BaseScriptEntity

from ....runs.trace_runs import AbstractGetTracesService


class SpookService(AbstractGetTracesService[BaseScriptEntity]):
    """Script service that summarizes its last runs.

    Home Assistant keeps a trace of the last runs of every script, and
    shows them in the trace view. This hands a summary of them to an
    automation or script: when, how it ended, where.
    """

    domain = DOMAIN
    with_trigger = False
