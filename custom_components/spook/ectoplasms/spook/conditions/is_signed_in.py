"""Spook - Your homie."""

from __future__ import annotations

from ipaddress import (
    IPv4Address,
    IPv4Network,
    IPv6Address,
    IPv6Network,
    ip_address,
    ip_network,
)
from typing import TYPE_CHECKING, Any

import voluptuous as vol

from homeassistant.components.person import (
    ATTR_USER_ID,
    DOMAIN as PERSON_DOMAIN,
)
from homeassistant.const import CONF_OPTIONS
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.condition import Condition
from homeassistant.util import dt as dt_util

from ....sessions import (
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
CONF_NETWORK = "network"


def _network(value: Any) -> str:
    """Validate a network, like 192.168.1.0/24, or a single address."""
    try:
        return str(ip_network(cv.string(value), strict=False))
    except ValueError as err:
        msg = f"Not a network or an address: {value}"
        raise vol.Invalid(msg) from err


_CONDITION_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_OPTIONS, default=dict): {
            vol.Optional(CONF_PERSON): cv.entities_domain(PERSON_DOMAIN),
            vol.Optional(CONF_WITHIN): cv.positive_time_period,
            vol.Optional(CONF_NETWORK): vol.All(cv.ensure_list, [_network]),
        },
    }
)


def _is_in(address: str | None, networks: list[IPv4Network | IPv6Network]) -> bool:
    """Return whether an address falls inside one of the networks.

    An IPv4 address can reach Home Assistant dressed up as IPv6, like
    `::ffff:192.168.1.23`. That is one address with two spellings, and a
    network can be written in either. So both spellings are tried: the
    address matches when either one is in a network.
    """
    if address is None:
        return False

    try:
        parsed = ip_address(address)
    except ValueError:
        return False

    spellings: list[IPv4Address | IPv6Address] = [parsed]
    if isinstance(parsed, IPv6Address) and parsed.ipv4_mapped is not None:
        spellings.append(parsed.ipv4_mapped)
    elif isinstance(parsed, IPv4Address):
        spellings.append(IPv6Address(f"::ffff:{parsed}"))

    return any(spelling in network for spelling in spellings for network in networks)


class SpookCondition(Condition):
    """Spook condition that passes when somebody is signed in.

    Signed in means a session in a browser or an app: what the Signed in
    page of Spook's panel lists, and a user's profile page. A long-lived
    access token is a key handed to something, not somebody signed in, so
    it does not count.

    When a session was last used is when it last asked Home Assistant for a
    new access token, which a browser or an app that is open does about
    every half hour. So "used within the last hour" holds for somebody who
    has Home Assistant open, and a shorter window can miss them.
    """

    condition = "is_signed_in"
    # Asks about the house, not the run it is in, so it can be watched.
    needs_run_context = False

    _person_entity_ids: list[str] | None
    _within: timedelta | None
    _networks: list[IPv4Network | IPv6Network] | None

    @classmethod
    async def async_validate_config(
        cls,
        hass: HomeAssistant,
        config: ConfigType,
    ) -> ConfigType:
        """Validate the condition config.

        And have the users at hand from here on, since a check cannot wait
        for them. Home Assistant validates a condition before it builds one.
        """
        await async_keep_users_at_hand(hass)
        return _CONDITION_SCHEMA(config)  # type: ignore[no-any-return]

    def __init__(self, hass: HomeAssistant, config: ConditionConfig) -> None:
        """Initialize the condition."""
        super().__init__(hass, config)
        options: dict[str, Any] = config.options or {}

        person = options.get(CONF_PERSON)
        if isinstance(person, str):
            # Config validation turns a single entity ID into a list, and a
            # condition can be built from a config that never went through it.
            person = [person]
        # An empty list is no filter, the same as leaving it out: anybody.
        self._person_entity_ids = list(person) if person else None

        self._within = options.get(CONF_WITHIN)

        network = options.get(CONF_NETWORK)
        if isinstance(network, str):
            network = [network]
        # Through the validator again, for the same unvalidated config: a typo
        # then fails as it would in validation, instead of as a bare ValueError.
        self._networks = (
            [ip_network(_network(value)) for value in network] if network else None
        )

    def _user_ids(self) -> set[str]:
        """Return the user accounts the configured people are linked to.

        Read per check, as `triggered_by_user` does: which account a person
        is linked to can change without reloading anything.
        """
        user_ids = set()
        for entity_id in self._person_entity_ids or ():
            if (state := self._hass.states.get(entity_id)) is None:
                continue
            if user_id := state.attributes.get(ATTR_USER_ID):
                user_ids.add(user_id)
        return user_ids

    def _counts(self, token: RefreshToken) -> bool:
        """Return whether a token is a session that answers the question."""
        if not is_session(token):
            return False

        last_used_at, last_used_ip = last_use(token)

        if self._within is not None and (
            last_used_at is None or dt_util.utcnow() - last_used_at > self._within
        ):
            return False

        return self._networks is None or _is_in(last_used_ip, self._networks)

    def _async_check(self, **kwargs: Unpack[ConditionCheckParams]) -> bool:  # noqa: ARG002
        """Return True when one of the users has a session that counts."""
        user_ids = self._user_ids() if self._person_entity_ids is not None else None

        return any(
            self._counts(token)
            for user in users_at_hand(self._hass)
            if user_ids is None or user.id in user_ids
            for token in list(user.refresh_tokens.values())
        )
