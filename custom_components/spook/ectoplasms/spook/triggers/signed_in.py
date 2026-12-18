"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.person import (
    DOMAIN as PERSON_DOMAIN,
    PersonEntityStateAttribute,
)
from homeassistant.components.websocket_api.const import SIGNAL_WEBSOCKET_CONNECTED
from homeassistant.const import CONF_OPTIONS
from homeassistant.core import Context
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.trigger import Trigger
from homeassistant.util import dt as dt_util

from ....llm_tools.people import person_of_user
from ....system.sessions import is_session, last_use

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken, User
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant
    from homeassistant.helpers.trigger import (
        TriggerActionRunner,
        TriggerConfig,
        TriggerNotTriggeredReporter,
    )
    from homeassistant.helpers.typing import ConfigType

CONF_PERSON = "person"

_TRIGGER_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_OPTIONS, default=dict): {
            vol.Optional(CONF_PERSON): cv.entities_domain(PERSON_DOMAIN),
        },
    }
)


class SpookTrigger(Trigger):
    """Spook trigger that fires when somebody signs in.

    Home Assistant fires no event when somebody signs in. What it does say
    is when a browser or an app connects, which every one of them does right
    after signing in, to show the house. So each time one connects, this
    looks for sessions that were not there when it started listening. A new
    session is somebody who signed in. A browser that comes back, or one
    that gets a fresh access token, still has the session it had, so
    neither counts.

    Nothing runs on a timer. A house where nobody connects costs nothing,
    and one connecting costs a look at who has which session.
    """

    trigger = "signed_in"

    _person_entity_ids: list[str] | None

    def __init__(self, hass: HomeAssistant, config: TriggerConfig) -> None:
        """Initialize the trigger."""
        super().__init__(hass, config)
        options: dict[str, Any] = config.options or {}
        person = options.get(CONF_PERSON)
        if isinstance(person, str):
            # Config validation turns a single entity ID into a list, and a
            # trigger can be built from a config that never went through it.
            person = [person]
        # An empty list is no filter, the same as leaving it out: anybody.
        self._person_entity_ids = list(person) if person else None

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,  # noqa: ARG003
        config: ConfigType,
    ) -> ConfigType:
        """Validate the trigger config."""
        return _TRIGGER_SCHEMA(config)  # type: ignore[no-any-return]

    def _user_ids(self) -> set[str] | None:
        """Return the users the configured people are linked to, None for anybody.

        Read when somebody signs in, as `triggered_by_user` does: which
        account a person is linked to can change without reloading.
        """
        if self._person_entity_ids is None:
            return None

        user_ids = set()
        for entity_id in self._person_entity_ids:
            if (state := self._hass.states.get(entity_id)) is None:
                continue
            if user_id := state.attributes.get(PersonEntityStateAttribute.USER_ID):
                user_ids.add(user_id)
        return user_ids

    def _describe(self, user: User, token: RefreshToken) -> dict[str, Any]:
        """Return what the automation gets to know about the sign-in."""
        _, last_used_ip = last_use(token)
        return {
            "user_id": user.id,
            "name": user.name,
            "person": (
                person.entity_id
                if (person := person_of_user(self._hass, user.id))
                else None
            ),
            "session_id": token.id,
            "client_id": token.client_id,
            "address": last_used_ip,
            "signed_in_at": token.created_at.isoformat(),
        }

    async def async_attach_runner(
        self,
        run_action: TriggerActionRunner,
        did_not_trigger: TriggerNotTriggeredReporter | None = None,  # noqa: ARG002
    ) -> CALLBACK_TYPE:
        """Attach the trigger to an action runner."""
        # Sessions made before this started are no news: after a restart,
        # every session there is would otherwise be reported again.
        listening_since = dt_util.utcnow()
        reported: set[str] = set()

        async def _async_look() -> None:
            """Report every session that is new since the last look."""
            present: set[str] = set()
            wanted = self._user_ids()

            for user in await self._hass.auth.async_get_users():
                if user.system_generated:
                    continue

                for token in list(user.refresh_tokens.values()):
                    if not is_session(token):
                        continue

                    present.add(token.id)
                    if token.created_at < listening_since or token.id in reported:
                        continue

                    reported.add(token.id)
                    if wanted is not None and user.id not in wanted:
                        continue

                    run_action(
                        self._describe(user, token),
                        f"{user.name} signed in",
                        Context(user_id=user.id),
                    )

            # Only what is still there needs remembering. A session signed
            # out does not come back with the same ID.
            reported.intersection_update(present)

        return async_dispatcher_connect(
            self._hass, SIGNAL_WEBSOCKET_CONNECTED, _async_look
        )
