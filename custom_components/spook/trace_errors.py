"""Spook - Your homie. The error of a run, fit to hand to an assistant.

Home Assistant quotes the template that failed in a run's error, and the
value it choked on, like "float got invalid input 'abc' when rendering
template '{{ states.x | float }}'". Either can hold what the template read:
a token, a code, a location. Secrets in a URL or a header are caught by
what cleans diagnostics; a plain word like this is not, so it goes.
"""

from __future__ import annotations

import re
from typing import Final

from .house_diagnostics import without_secrets

# Long enough for what went wrong, short enough not to fill an answer.
_MESSAGE_LENGTH: Final = 300

_TEMPLATE_SOURCE: Final = re.compile(r"\{\{.*?\}\}|\{%.*?%\}|\{#.*?#\}", re.DOTALL)
_INPUT_VALUE: Final = re.compile(
    r"(?P<lead>got invalid input |could not convert string to \w+: "
    r"|invalid literal for \w+\(\) with base \d+: )(?P<quote>['\"]).*?(?P=quote)"
    r"(?=[\s,.;)]|$)",
    re.DOTALL,
)


def safe_error_message(message: str) -> str:
    """Return an error message, without what a template read, and short."""
    message = _TEMPLATE_SOURCE.sub("<template>", message)
    message = _INPUT_VALUE.sub(r"\g<lead><value>", message)
    return str(without_secrets(message))[:_MESSAGE_LENGTH]
