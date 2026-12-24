"""Tell one version of a dashboard from another."""

from __future__ import annotations

from hashlib import sha256
import json
import math
from typing import TYPE_CHECKING, Any

from ..writing.revisions import InvalidDraftError

if TYPE_CHECKING:
    from ..ectoplasms.lovelace.dashboards import Dashboard


def check_numbers(value: Any) -> None:
    """Reject integers that would silently change in a JavaScript client."""
    if isinstance(value, dict):
        for child in value.values():
            check_numbers(child)
    elif isinstance(value, list):
        for child in value:
            check_numbers(child)
    elif isinstance(value, float) and not math.isfinite(value):
        message = "Dashboard numbers must be finite."
        raise InvalidDraftError(message)
    elif isinstance(value, int) and abs(value) >= 2**53:
        message = "A dashboard integer exceeds the safe range for the editor."
        raise InvalidDraftError(message)


def dashboard_revision(
    dashboard: Dashboard,
    config: dict[str, Any],
    *,
    metadata: dict[str, Any] | None = None,
) -> str:
    """URL paths can be reused. Bind the edit to the stored dashboard too."""
    check_numbers(config)
    try:
        data = json.dumps(
            [
                dashboard.url_path,
                dashboard.config if metadata is None else metadata,
                config,
            ],
            sort_keys=True,
            allow_nan=False,
        )
    except (TypeError, ValueError) as err:
        message = "The dashboard cannot be represented as JSON."
        raise InvalidDraftError(message) from err
    return sha256(data.encode()).hexdigest()
