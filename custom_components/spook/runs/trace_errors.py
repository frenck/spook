"""Spook - Your homie. The error of a run, fit to hand to an assistant.

Home Assistant quotes the template that failed in a run's error, and the
value it choked on, like "float got invalid input 'abc' when rendering
template '{{ states.x | float }}'". Either can hold what the template read:
a token, a code, a location. Secrets in a URL or a header are caught by
what cleans diagnostics; a plain word like this is not, so it goes.
"""

from __future__ import annotations

import re
from typing import Any, Final

from ..house.integration_diagnostics import without_secrets

# Long enough for what went wrong, short enough not to fill an answer.
_MESSAGE_LENGTH: Final = 300

# Home Assistant's own words when a template function gets a value it has
# no use for. Neither the value nor the template is escaped, so a quote or
# a "}}" in them says nothing about where they end. The words that follow
# each one do: the value runs up to " when rendering template '", the
# template up to "' but no default was specified".
_NO_DEFAULT: Final = re.compile(
    r"got invalid input '.*' when (?P<action>rendering or compiling|rendering"
    r"|compiling) template '.*' but no default was specified",
    re.DOTALL,
)
# The same words, cut short or worded otherwise: the rest of the message
# goes, rather than guess where the value ends.
_NO_DEFAULT_UNSURE: Final = re.compile(r"got invalid input '.*", re.DOTALL)

# Template source anywhere else, from its first opening to its last closing
# mark: a closing mark inside a string in it is no end. Without a closing
# mark, the rest of the message goes.
_TEMPLATE_SOURCE: Final = re.compile(r"\{[{%#](?:.*[}%#]\}|.*)", re.DOTALL)

# What Python says of a value it cannot convert. It quotes the value the
# way Python writes a string, with a quote inside it escaped.
_PYTHON_VALUE: Final = re.compile(
    r"(?P<lead>could not convert string to \w+: "
    r"|invalid literal for \w+\(\) with base \d+: )"
    r"(?:'(?:[^'\\]|\\.)*(?:'|$)|\"(?:[^\"\\]|\\.)*(?:\"|$))",
    re.DOTALL,
)


# Home Assistant's own conversions say it shorter, like "could not convert
# str to datetime: 'hunter2'", and do not escape the value. Nothing after
# it marks its end, so the rest of the message goes with it.
_CONVERSION_VALUE: Final = re.compile(
    r"(?P<lead>could not convert str to \w+: ).*", re.DOTALL
)

# A field that holds a credential, written as JSON or as Python writes a
# dictionary, like {"authToken": "abc"}. Its value goes, its name stays.
_CREDENTIAL_FIELD: Final = re.compile(
    r"(?P<lead>(?P<quote>['\"])[^'\"]*(?:token|password|passwd|secret|api_?key"
    r"|auth\w*)(?P=quote)\s*:\s*)(?P<value>'(?:[^'\\]|\\.)*'"
    r"|\"(?:[^\"\\]|\\.)*\"|[^\s,}]+)",
    re.IGNORECASE,
)


# A numeric state condition quotes the state it could not read as a number,
# unescaped too. The words after it mark where it ends.
_NUMERIC_STATE: Final = re.compile(
    r"(?P<lead>state |value )'.*'(?P<tail> cannot be processed as a number"
    r"| is non-numeric and treated as False)",
    re.DOTALL,
)


# What Jinja says of a key it could not find, like "'dict object' has no
# attribute 'hunter2'". The key can be a value the template read, and it
# is not escaped: no words after it are sure to be its end, not even the
# ones Home Assistant adds. So the rest of the message goes with it.
_MISSING_KEY: Final = re.compile(
    r"(?P<lead>has no (?:attribute|element) ).*", re.DOTALL
)


def safe_error_message(message: str) -> str:
    """Return an error message, without what a template read, and short."""
    message = _NO_DEFAULT.sub(
        "got invalid input <value> when \\g<action> template <template> "
        "but no default was specified",
        message,
    )
    message = _NO_DEFAULT_UNSURE.sub("got invalid input <value>", message)
    # A state can hold the words of a missing key, so the state goes first:
    # cut at those words, the start of the state would stay.
    message = _NUMERIC_STATE.sub(r"\g<lead><value>\g<tail>", message)
    message = _MISSING_KEY.sub(r"\g<lead><name>", message)
    message = _TEMPLATE_SOURCE.sub("<template>", message)
    message = _PYTHON_VALUE.sub(r"\g<lead><value>", message)
    message = _CONVERSION_VALUE.sub(r"\g<lead><value>", message)
    message = _CREDENTIAL_FIELD.sub(r"\g<lead><secret>", message)
    return str(without_secrets(message))[:_MESSAGE_LENGTH]


def aborting_error(steps: dict[str, list[dict[str, Any]]]) -> tuple[str, str] | None:
    """Return where an aborted run failed, and the error as it was given.

    Home Assistant ends a run as aborted for two reasons: a step that ended
    it with an error, like a stop, and a condition step in the actions that
    did not hold. A step with an error keeps it, a condition clears it. None
    means there is no error, so a condition ended the run.
    """
    ran = [
        (str(element.get("timestamp")), order, path, element)
        for order, (path, elements) in enumerate(steps.items())
        for element in elements
    ]
    if not ran:
        return None

    # The step that ended the run is the last one to run. An earlier step
    # can keep an error of its own, with continue_on_error, that did not.
    _, _, path, last = max(ran, key=lambda step: (step[0], step[1]))
    if step_error := last.get("error"):
        return path, str(step_error)

    # In parallel, the branch that stopped with an error is not always the
    # last to run: Home Assistant waits for the others first. The error is
    # then on the step around them, so the steps around the last one count.
    around = [
        (other, str(element["error"]))
        for _, _, other, element in ran
        if element.get("error") and path.startswith(f"{other}/")
    ]
    return max(around, key=lambda step: len(step[0]), default=None)
