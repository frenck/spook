"""Let a home prove to an editor that it is the home the editor signed in to.

On a local network, plain HTTP does not say who answers. Another device can have
the address of the home, or its name on another network. So before an editor
sends its sign-in there, it asks for a proof that only a home that already knows
that sign-in can give. Neither side sends the sign-in itself for that.

This is the one thing of Spook for an editor that works without signing in.
Whoever does not hold a sign-in of an administrator always gets the same empty
answer, also when Spook is not set up.

What it does not stop is a device that passes everything on to the real home.
The proof and the sign-in are two connections as well, so a device that takes
the name or the address of the home in between gets the sign-in too. Only HTTPS
stops both.

Nobody is turned away for asking too often. That would let a stranger use up the
questions of the owner, and it saves nothing: with fifty sign-ins, the look at
all of them takes less than a tenth of the request around it.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
from hashlib import sha256
import hmac
import re
from typing import TYPE_CHECKING, Any, Final

from aiohttp import ClientError, web

from homeassistant.components.http import KEY_HASS
from homeassistant.components.http.auth_util import async_user_not_allowed_do_auth
from homeassistant.core import callback
from homeassistant.helpers.http import HomeAssistantView
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.json import json_loads

from ....frontend.browser_session import is_editor_sign_in

if TYPE_CHECKING:
    from homeassistant.auth.models import RefreshToken
    from homeassistant.core import CALLBACK_TYPE, HomeAssistant

# The two never look the same, so one can never be sent back as the other.
QUESTION: Final = "spook editor proof: question"
ANSWER: Final = "spook editor proof: answer"

# A nonce, a proof and an address fit in this with room to spare.
MAX_BODY: Final = 1024
READ_SECONDS: Final = 5

# Only questions that were right are remembered, so a stranger cannot push
# them out.
REMEMBERED: Final = 256

_HEX = re.compile(r"[0-9a-f]{64}")


@dataclass(slots=True)
class _Desk:
    """What was answered lately."""

    answered: OrderedDict[str, None] = field(default_factory=OrderedDict)

    def first_time(self, nonce: str) -> bool:
        """Answer a question once. Asking the same again is somebody else."""
        if nonce in self.answered:
            return False
        self.answered[nonce] = None
        if len(self.answered) > REMEMBERED:
            self.answered.popitem(last=False)
        return True


_DESK: Final[HassKey[_Desk]] = HassKey("spook.editor_proof")
_REGISTERED: Final[HassKey[bool]] = HassKey("spook.editor_proof.registered")


def sign(token: str, label: str, nonce: str, address: str) -> str:
    """Prove to hold the sign-in, for this question at this address only."""
    message = f"{label}\n{nonce}\n{address}"
    return hmac.digest(token.encode(), message.encode(), sha256).hex()


async def _read(request: web.Request) -> dict[str, str] | None:
    """Return a question of the right shape, and never read more than that."""
    if (request.content_length or 0) > MAX_BODY:
        return None
    body = bytearray()
    try:
        async with asyncio.timeout(READ_SECONDS):
            async for chunk in request.content.iter_any():
                body += chunk
                if len(body) > MAX_BODY:
                    return None
        question: Any = json_loads(bytes(body))
    except (
        ClientError,
        OSError,
        TimeoutError,
        ValueError,
        web.RequestPayloadError,
    ):
        return None

    if (
        not isinstance(question, dict)
        or question.keys() != {"nonce", "address", "proof"}
        or not all(isinstance(value, str) for value in question.values())
    ):
        return None

    # The address is one line of what is signed, so it stays one.
    fits = (
        _HEX.fullmatch(question["nonce"])
        and _HEX.fullmatch(question["proof"])
        and question["address"].isprintable()
    )
    return question if fits else None


async def _asker(
    hass: HomeAssistant, request: web.Request, question: dict[str, str]
) -> RefreshToken | None:
    """Return the sign-in that asks, after a look at every one of them."""
    found = None
    for user in await hass.auth.async_get_users():
        for token in user.refresh_tokens.values():
            if not is_editor_sign_in(token):
                continue
            expected = sign(
                token.token, QUESTION, question["nonce"], question["address"]
            )
            if hmac.compare_digest(expected, question["proof"]):
                found = token
    if found and async_user_not_allowed_do_auth(hass, found.user, request):
        return None
    return found


class ProofView(HomeAssistantView):
    """Answer an editor that already holds a sign-in, and nobody else."""

    url = "/api/spook/editor/proof"
    name = "api:spook:editor:proof"
    requires_auth = False

    @staticmethod
    def _nothing() -> web.Response:
        """Return what everybody gets who does not fit, whatever the reason."""
        return web.Response(status=404, headers={"Cache-Control": "no-store"})

    async def get(self, _: web.Request) -> web.Response:
        """There is nothing to see here."""
        return self._nothing()

    head = put = patch = delete = get

    async def post(self, request: web.Request) -> web.Response:
        """Sign the question, when it comes from a sign-in of this home."""
        hass = request.app[KEY_HASS]
        if (desk := hass.data.get(_DESK)) is None:
            return self._nothing()
        if (question := await _read(request)) is None:
            return self._nothing()

        token = await _asker(hass, request, question)
        if token is None or not desk.first_time(question["nonce"]):
            return self._nothing()
        return self.json(
            {
                "proof": sign(
                    token.token, ANSWER, question["nonce"], question["address"]
                )
            },
            headers={"Cache-Control": "no-store"},
        )


@callback
def async_setup_editor_proof(hass: HomeAssistant) -> CALLBACK_TYPE:
    """Answer editors for as long as Spook is loaded."""
    # A view cannot be taken away again. Without a desk it says nothing.
    if hass.http is not None and not hass.data.get(_REGISTERED):
        hass.http.register_view(ProofView())
        hass.data[_REGISTERED] = True
    hass.data[_DESK] = _Desk()

    @callback
    def unload() -> None:
        hass.data.pop(_DESK, None)

    return unload
