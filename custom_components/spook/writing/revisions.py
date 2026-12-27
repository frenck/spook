"""Tell one version of an automation, script or scene from another."""

from __future__ import annotations

from hashlib import sha256
import json
from typing import TYPE_CHECKING, Any

from homeassistant.components.script import DOMAIN as SCRIPT_DOMAIN

if TYPE_CHECKING:
    from collections.abc import Iterator


class InvalidDraftError(Exception):
    """Home Assistant cannot accept the proposed configuration."""


def _variable_orders(value: Any, *, ordered: bool = False) -> Iterator[list[str]]:
    """Validate editor numbers and capture observable mapping order in variables."""
    if isinstance(value, int) and abs(value) >= 2**53:
        message = "An integer exceeds the safe range for the editor."
        raise InvalidDraftError(message)
    if isinstance(value, list):
        for item in value:
            yield from _variable_orders(item, ordered=ordered)
    elif isinstance(value, dict):
        if any(not isinstance(key, str) for key in value):
            # JSON turns 1 and true into text. Saving would change them silently.
            message = "A key that is a number, true or false needs quotes first."
            raise InvalidDraftError(message)
        if ordered and len(value) > 1:
            yield list(value)
        for key in sorted(value):
            yield from _variable_orders(
                value[key], ordered=ordered or key in {"variables", "trigger_variables"}
            )


def config_revision(domain: str, key: str, item: dict[str, Any]) -> str:
    """Bind the revision to the stored ID and content, independent of layout."""
    try:
        content = json.dumps(
            [key, item] if domain == SCRIPT_DOMAIN else item,
            sort_keys=True,
            allow_nan=False,
        )
        # A template can refer to an earlier variable in the same mapping.
        if orders := list(_variable_orders(item)):
            content += json.dumps(orders)
    except (TypeError, ValueError) as err:
        message = "The configuration cannot be represented as JSON."
        raise InvalidDraftError(message) from err
    return sha256(content.encode()).hexdigest()
