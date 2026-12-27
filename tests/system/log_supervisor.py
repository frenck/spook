"""A Supervisor that has logs, for the tests that read them."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Self

from aiohasupervisor.models import AddonState

from homeassistant.components import hassio

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterable

    from aiohasupervisor.models import LogsOptions
    import pytest

    from homeassistant.core import HomeAssistant


class LogSupervisor:
    """Answer with the end of a log, like the client of the Supervisor does."""

    def __init__(self) -> None:
        """Start with a few apps, in the order the Supervisor happens to have."""
        self.apps = [
            SimpleNamespace(slug="b_zigbee", name="Zigbee", state=AddonState.STARTED),
            SimpleNamespace(slug="a_broken", name="broken", state=AddonState.ERROR),
            SimpleNamespace(slug="c_off", name="Off", state=AddonState.STOPPED),
            SimpleNamespace(slug="d_new", name="New", state=AddonState.STARTUP),
        ]
        self.lines: Iterable[str] = ("one", "two")
        # What goes wrong: with everything, or with the log only.
        self.down: Exception | None = None
        self.refused: Exception | None = None
        self.read: list[str] = []
        self.options: LogsOptions | None = None
        self.closed = 0

    @classmethod
    def of(cls, hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> Self:
        """Give this home a Supervisor."""
        supervisor = cls()

        async def installed() -> list[SimpleNamespace]:
            if supervisor.down:
                raise supervisor.down
            return supervisor.apps

        def log(source: str) -> SimpleNamespace:
            async def logs(options: LogsOptions) -> AsyncIterator[str]:
                return supervisor.answer(source, options)

            return SimpleNamespace(logs=logs)

        async def plugin(source: str, options: LogsOptions) -> AsyncIterator[str]:
            return supervisor.answer(f"plugin {source}", options)

        async def app(slug: str, options: LogsOptions) -> AsyncIterator[str]:
            return supervisor.answer(f"app {slug}", options)

        client = SimpleNamespace(
            addons=SimpleNamespace(list=installed, addon_logs=app),
            homeassistant=log("core"),
            host=log("host"),
            plugins=SimpleNamespace(logs=plugin),
            supervisor=log("supervisor"),
        )
        monkeypatch.setattr(hassio, "get_supervisor_client", lambda _hass: client)
        hass.config.components.add("hassio")
        return supervisor

    def answer(self, source: str, options: LogsOptions) -> AsyncIterator[str]:
        """Note what is read, and send it line by line."""
        self.read.append(source)
        self.options = options
        if self.refused:
            raise self.refused
        return self._send()

    async def _send(self) -> AsyncIterator[str]:
        try:
            for line in self.lines:
                yield line
        finally:
            self.closed += 1
