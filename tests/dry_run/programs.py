"""Automations and scripts nobody would write, to hold a dry run against.

What people write rarely has a loop in a script in a loop, where something
goes wrong halfway. These do. The same seed always gives the same one.
"""

from __future__ import annotations

from random import Random
from typing import Any, Final

# How deep steps go into other steps.
_DEEPEST: Final = 3
_NAMES: Final = ("a", "b", "c")
# Nothing in the house listens to what somebody is told.
_CALL: Final = "notify.says"
_FLAG: Final = "input_boolean.flag"
_LEVEL: Final = "input_number.level"
_DOOR: Final = "lock.front"


def program(
    seed: int,
) -> tuple[str, dict[str, Any], dict[str, dict[str, Any]]]:
    """Return an automation or a script, and the scripts it can call."""
    return _Writes(Random(seed)).program()  # noqa: S311


# pylint: disable-next=too-few-public-methods
class _Writes:
    """Writes one program, one choice after the other."""

    def __init__(self, random: Random) -> None:
        """Start with nothing written."""
        self._random = random
        self._calls = 0
        #: The scripts that what is written now can call.
        self._scripts: list[str] = []
        #: And the ones it can start without waiting. Never itself: with
        #: nobody waiting, that would go on forever.
        self._starts: list[str] = []
        self._loops = 0

    def program(self) -> tuple[str, dict[str, Any], dict[str, dict[str, Any]]]:
        """Write all of it."""
        names = [f"part_{number}" for number in range(self._random.randint(0, 3))]
        scripts = {}
        for index, name in enumerate(names):
            # Now and then one that calls itself, or whatever called it.
            round_in_circles = self._random.random() < 0.1  # noqa: PLR2004
            self._starts = names[index + 1 :]
            self._scripts = names if round_in_circles else self._starts
            mode = self._random.choice(["single", "queued", "restart", "parallel"])
            scripts[name] = {"mode": mode}
            if mode in ("queued", "parallel"):
                scripts[name]["max"] = 2
            if self._random.random() < 0.5:  # noqa: PLR2004
                scripts[name]["variables"] = {
                    self._random.choice(_NAMES): self._value(),
                    "own": self._value(),
                }
            scripts[name]["sequence"] = self._steps(1)

        self._scripts = self._starts = names
        steps = [{"variables": {"a": 1, "b": 2}}, *self._steps(0)]
        if self._random.random() < 0.5:  # noqa: PLR2004
            return "script", {"sequence": steps}, scripts
        never = [{"trigger": "event", "event_type": "never"}]
        return "automation", {"triggers": never, "actions": steps}, scripts

    def _steps(self, depth: int) -> list[dict[str, Any]]:
        """Write a sequence."""
        return [self._step(depth) for _ in range(self._random.randint(1, 4))]

    def _step(self, depth: int) -> dict[str, Any]:
        """Write one step, a plain one when it is deep enough."""
        plain = {
            self._call: 6,
            self._changes: 3,
            self._variables: 3,
            self._condition: 1,
            self._waits: 1,
            self._stop: 1,
        }
        around = {self._if: 2, self._choose: 1, self._repeat: 5, self._sequence: 1}
        kinds = plain if depth >= _DEEPEST else plain | around
        if self._scripts:
            kinds[self._script] = 5
        if self._starts:
            kinds[self._starts_a_script] = 3
        write = self._random.choices([*kinds], [*kinds.values()])[0]
        step = write(depth)
        if self._random.random() < 0.1:  # noqa: PLR2004
            step["continue_on_error"] = True
        return step

    def _value(self) -> str:
        """Write a template that is a number most of the time."""
        choices = [
            "{{ 1 }}",
            "{{ a | default(0) + 1 }}",
            "{{ b | default(5) }}",
            "{{ c | default('none') }}",
            "{{ own | default(3) }}",
            "{{ answer.a | default(9) }}",
            "{{ answer | default('no answer') }}",
            f"{{{{ states('{_LEVEL}') }}}}",
            f"{{{{ is_state('{_FLAG}', 'on') }}}}",
            "{{ [1, 2] }}",
            "{{ context.id is defined }}",
            "{{ repeat is defined }}",
        ]
        if self._loops:
            choices += [
                "{{ repeat.index }}",
                "{{ repeat.first }}",
                "{{ repeat.last | default('no last') }}",
                "{{ repeat.item | default('no item') }}",
                "{{ repeat }}",
            ] * 2
        if self._random.random() < 0.02:  # noqa: PLR2004
            return "{{ nowhere.near }}"
        return self._random.choice(choices)

    def _holds(self) -> dict[str, Any]:
        """Write a condition."""
        written = self._random.choice(
            [
                "{{ a | default(0) | int(0) > 1 }}",
                "{{ b | default(0) | int(0) > 1 }}",
                f"{{{{ is_state('{_FLAG}', 'on') }}}}",
                f"{{{{ states('{_LEVEL}') | float > 22 }}}}",
                "{{ true }}",
                "{{ false }}",
                *(["{{ repeat.index > 1 }}", "{{ repeat.first }}"] * self._loops),
            ]
        )
        if self._random.random() < 0.03:  # noqa: PLR2004
            written = "{{ nowhere.near }}"
        return {"condition": "template", "value_template": written}

    def _call(self, _depth: int) -> dict[str, Any]:
        self._calls += 1
        return {"action": _CALL, "data": {"number": self._calls, "is": self._value()}}

    def _changes(self, _depth: int) -> dict[str, Any]:
        action, entity_id = self._random.choice(
            [
                ("input_boolean.turn_on", _FLAG),
                ("input_boolean.turn_off", _FLAG),
                ("input_boolean.toggle", _FLAG),
                ("input_number.increment", _LEVEL),
                ("lock.unlock", _DOOR),
                ("lock.lock", _DOOR),
            ]
        )
        return {"action": action, "target": {"entity_id": entity_id}}

    def _variables(self, _depth: int) -> dict[str, Any]:
        return {"variables": {self._random.choice(_NAMES): self._value()}}

    def _condition(self, _depth: int) -> dict[str, Any]:
        return self._holds()

    def _waits(self, _depth: int) -> dict[str, Any]:
        return self._random.choice(
            [
                {"delay": 0},
                {"delay": 3},
                {"wait_template": self._holds()["value_template"], "timeout": 5},
            ]
        )

    def _stop(self, _depth: int) -> dict[str, Any]:
        return self._random.choice(
            [
                {"stop": "Done"},
                {"stop": "Done", "response_variable": self._random.choice(_NAMES)},
                {"stop": "Wrong", "error": True},
            ]
        )

    def _if(self, depth: int) -> dict[str, Any]:
        step = {"if": [self._holds()], "then": self._steps(depth + 1)}
        if self._random.random() < 0.5:  # noqa: PLR2004
            step["else"] = self._steps(depth + 1)
        return step

    def _choose(self, depth: int) -> dict[str, Any]:
        options = [
            {"conditions": [self._holds()], "sequence": self._steps(depth + 1)}
            for _ in range(2)
        ]
        return {"choose": options, "default": self._steps(depth + 1)}

    def _sequence(self, depth: int) -> dict[str, Any]:
        return {"sequence": self._steps(depth + 1)}

    def _repeat(self, depth: int) -> dict[str, Any]:
        self._loops += 1
        rounds: dict[str, Any] = self._random.choice(
            [
                {"count": self._random.randint(0, 3)},
                {"count": self._value()},
                {"for_each": ["{{ a | default(7) }}", "two", 3]},
                {"for_each": [{"a": self._value()}, None]},
                {"for_each": self._value()},
                {"while": ["{{ repeat.index < 3 }}"]},
                {"while": ["{{ repeat.index < 4 }}", self._holds()]},
                {"until": ["{{ repeat.index > 2 }}"]},
                {"until": self._either(self._holds())},
            ]
        )
        step = {"repeat": {**rounds, "sequence": self._steps(depth + 1)}}
        self._loops -= 1
        return step

    @staticmethod
    def _either(condition: dict[str, Any]) -> list[dict[str, Any]]:
        """Return a condition that holds by the fourth round at the latest."""
        enough = {
            "condition": "template",
            "value_template": "{{ repeat.index > 3 }}",
        }
        return [{"condition": "or", "conditions": [condition, enough]}]

    def _script(self, _depth: int) -> dict[str, Any]:
        step: dict[str, Any] = {
            "action": f"script.{self._random.choice(self._scripts)}"
        }
        if self._random.random() < 0.7:  # noqa: PLR2004
            step["data"] = {self._random.choice(_NAMES): self._value()}
        if self._random.random() < 0.5:  # noqa: PLR2004
            step["response_variable"] = "answer"
        return step

    def _starts_a_script(self, _depth: int) -> dict[str, Any]:
        step: dict[str, Any] = {
            "action": "script.turn_on",
            "target": {"entity_id": f"script.{self._random.choice(self._starts)}"},
        }
        if self._random.random() < 0.7:  # noqa: PLR2004
            step["data"] = {"variables": {self._random.choice(_NAMES): self._value()}}
        return step
