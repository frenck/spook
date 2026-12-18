"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.person import (
    DOMAIN as PERSON_DOMAIN,
    PersonEntityStateAttribute,
)
from homeassistant.const import CONF_OPTIONS
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.condition import Condition
from homeassistant.util import dt as dt_util

from ....system.sessions import (
    async_keep_users_at_hand,
    is_session,
    last_use,
    users_at_hand,
)

if TYPE_CHECKING:
    from datetime import timedelta
    from typing import Unpack

    from homeassistant.auth.models import RefreshToken
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.condition import ConditionCheckParams, ConditionConfig
    from homeassistant.helpers.typing import ConfigType

CONF_PERSON = "person"
CONF_WITHIN = "within"

_OPTIONS_SCHEMA = vol.Schema(
    {
        vol.Optional(CONF_PERSON): cv.entities_domain(PERSON_DOMAIN),
        vol.Optional(CONF_WITHIN): cv.positive_time_period,
    }
)

_CONDITION_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_OPTIONS, default=dict): _OPTIONS_SCHEMA,
    }
)


class SpookCondition(Condition):
    """Spook condition that passes when somebody is signed in.

    Signed in means a session in a browser or an app: what the Signed in
    page of Spook's panel lists, and a user's profile page. A long-lived
    access token is a key handed to something, not somebody signed in, so
    it does not count.

    When a session was last used is when it last asked Home Assistant for a
    new access token. A browser or an app asks when it connects, or when it
    needs one after its last ran out, half an hour after it was handed out.
    So somebody who opened Home Assistant in the last half hour was "used
    within the last hour", and a shorter window can miss them. It is not on
    a schedule: a dashboard that only sits open can go hours without asking.

    It answers whether, never from where. Any user can have a condition
    checked over the websocket, and a condition cannot tell who asks. So it
    tells no more than a person entity already does.
    """

    condition = "is_signed_in"
    # Asks about the house, not the run it is in, so it can be watched.
    needs_run_context = False

    _person_entity_ids: list[str] | None
    _within: timedelta | None

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config.

        And have the users at hand from here on, since a check cannot wait
        for them. Setting up does the same, for a condition built from a
        config that skipped this.
        """
        await async_keep_users_at_hand(hass)
        return _CONDITION_SCHEMA(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        # Through the schema again: a condition can be built from a config
        # that never went through validation. Validated options come out
        # the same, anything else fails as it would have in validation.
        options: dict[str, Any] = _OPTIONS_SCHEMA(config.options or {})

        # An empty list is no filter, the same as leaving it out: anybody.
        self._person_entity_ids = options.get(CONF_PERSON) or None
        self._within = options.get(CONF_WITHIN)

    async def _async_setup(self) -> None:
        """Have the users at hand before the first check."""
        await async_keep_users_at_hand(self._hass)

    def _user_ids(self) -> set[str]:
        """Return the user accounts the configured people are linked to.

        Read per check, as `triggered_by_user` does: which account a person
        is linked to can change without reloading anything.
        """
        user_ids = set()
        for entity_id in self._person_entity_ids or ():
            if (state := self._hass.states.get(entity_id)) is None:
                continue
            if user_id := state.attributes.get(PersonEntityStateAttribute.USER_ID):
                user_ids.add(user_id)
        return user_ids

    def _counts(self, token: RefreshToken) -> bool:
        """Return whether a token is a session that answers the question."""
        if not is_session(token):
            return False

        if self._within is None:
            return True

        last_used_at, _ = last_use(token)
        return (
            last_used_at is not None and dt_util.utcnow() - last_used_at <= self._within
        )

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Return True when one of the users has a session that counts."""
        user_ids = self._user_ids() if self._person_entity_ids is not None else None

        return any(
            self._counts(token)
            for user in users_at_hand(self._hass)
            if user_ids is None or user.id in user_ids
            for token in list(user.refresh_tokens.values())
        )
