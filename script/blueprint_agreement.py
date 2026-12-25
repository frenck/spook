"""Hold the blueprints that the VS Code extension makes against Home Assistant.

"Make a Blueprint from This" puts inputs in an automation or script. This takes
a corpus of those, ticks everything that can become an input, and has Home
Assistant fill in the blueprint again with the values it was made with. What
comes out must do the same as what went in.

    uv run python script/blueprint_agreement.py [--docs PATH] [--show N]

The corpus is the one of `script/dry_run_agreement.py`: every automation and
script written out in `tests/`, and, with `--docs`, the ones in the code blocks
of a checkout of the Home Assistant documentation. Each goes through as a draft
of Spook, and as the text of a file. Then once more with its entity in all the
places where a template has other variables, or none. The code blocks also go
through the way they are written, with their comments.

Needs `npm ci` in `vscode/`.
"""

from __future__ import annotations

import argparse
from collections import Counter
import copy
from dataclasses import dataclass, field
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import TYPE_CHECKING, Any, Final

import yaml

ROOT: Final = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))

# pylint: disable=wrong-import-position,wrong-import-order
# pylint: disable=broad-exception-caught
from jinja2 import Environment, TemplateSyntaxError, nodes  # noqa: E402
from script import dry_run_agreement as corpus  # noqa: E402

from homeassistant.components.automation.config import (  # noqa: E402
    AUTOMATION_BLUEPRINT_SCHEMA,
)
from homeassistant.components.blueprint.models import (  # noqa: E402
    Blueprint,
    BlueprintInputs,
)
from homeassistant.components.blueprint.schemas import (  # noqa: E402
    BLUEPRINT_INSTANCE_FIELDS,
    BLUEPRINT_SCHEMA,
)
from homeassistant.util.yaml import Secrets, parse_yaml  # noqa: E402

if TYPE_CHECKING:
    from collections.abc import Iterator

RUNNER: Final = "test/editor/blueprints/make/make-all.ts"
_NEWER: Final = {
    "trigger": "triggers",
    "condition": "conditions",
    "action": "actions",
}
_ENTITY: Final = re.compile(
    r"\"((?:binary_sensor|climate|cover|light|person|sensor|switch)\.[a-z0-9_]+)\""
)
_VALUES: Final = re.compile(
    r"(?:^|_)(?:data|data_template)$|^(?:variables|trigger_variables)$"
)


# pylint: disable-next=too-few-public-methods
class _Names(Secrets):
    """Secrets that say their name, so nothing has to know what is in them."""

    def get(self, requester_path: str, secret: str) -> str:  # noqa: ARG002
        """Return what the extension calls it."""
        return f"!secret {secret}"


_SECRETS: Final = _Names(ROOT)


class DifferenceError(Exception):
    """What a blueprint does otherwise than what it was made from."""


@dataclass
class Report:
    """What came out of all of it."""

    made: Counter[str] = field(default_factory=Counter)
    not_made: Counter[str] = field(default_factory=Counter)
    failures: list[str] = field(default_factory=list)
    inputs: int = 0
    in_templates: int = 0
    left: int = 0


def main() -> int:
    """Make a blueprint of everything, and say where it does something else."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docs", type=Path, help="a home-assistant.io checkout")
    parser.add_argument("--show", type=int, default=5, help="failures to show")
    options = parser.parse_args()

    tasks = list(_tasks(options.docs))
    # The extension gets the values, and Python keeps where they came from.
    answers = subprocess.run(  # noqa: S603
        ["node", RUNNER],  # noqa: S607
        cwd=ROOT / "vscode",
        input=json.dumps([task for _, task in tasks]),
        capture_output=True,
        text=True,
        check=True,
    ).stdout

    report = Report()
    seen: set[str] = set()
    for (origin, task), results in zip(tasks, json.loads(answers), strict=True):
        for result in results:
            # A code block is read as more than one kind of file.
            if (key := json.dumps([origin, result], sort_keys=True)) in seen:
                continue
            seen.add(key)
            _hold(report, origin, task, result)
    return _say(report, options.show)


def _tasks(docs: Path | None) -> Iterator[tuple[str, dict[str, Any]]]:
    """Yield everything to make a blueprint of, and where it is from."""
    written = corpus.written_in_tests()
    if docs:
        written += corpus.written_in_docs(docs)
    for one in written:
        for config, how in ((one.config, ""), (_harder(one.config), ", made harder")):
            if not config:
                continue
            origin = f"{one.source}{how}"
            yield f"{origin}, as a draft", {"kind": one.kind, "config": config}
            text = yaml.safe_dump(config, sort_keys=False, width=60)
            yield f"{origin}, as a file", {"kind": one.kind, "text": text}
    if docs:
        for block in corpus.code_blocks(docs):
            yield (
                "documentation, as it is written",
                {"kind": "automation", "file": block},
            )


def _harder(config: dict[str, Any]) -> dict[str, Any] | None:
    """Return it with its entity in every kind of place that nobody writes much.

    Home Assistant has other variables for a template in each of these, or none.
    """
    if not (found := _ENTITY.search(json.dumps(config))):
        return None
    entity = found[1]
    ask = f"{{{{ is_state('{entity}', 'on') }}}}"
    harder = copy.deepcopy(config)

    for name in ("triggers", "trigger"):
        if not isinstance(triggers := harder.get(name), list):
            continue
        for trigger in triggers:
            if isinstance(trigger, dict):
                trigger |= {"enabled": ask, "variables": {"is_on": ask}}
        triggers.append({"trigger": "template", "value_template": ask})
        harder["trigger_variables"] = {
            "early": ask,
            **(harder.get("trigger_variables") or {}),
        }
    for name in ("actions", "action", "sequence"):
        if not isinstance(steps := harder.get(name), list):
            continue
        for step in steps:
            if isinstance(step, dict):
                step["enabled"] = ask
        steps += [
            {"variables": {"enabled": ask, "long": f"{ask}\n{{{{ '{entity}' }}}}"}},
            {"variables": {"dotted": f"{{{{ states.{entity}.state }}}}"}},
            {"variables": {"part": f"{{{{ 'the {entity}' }}}} {entity}"}},
            {"condition": "template", "value_template": ask, "enabled": ask},
            {
                "wait_for_trigger": [
                    {
                        "trigger": "template",
                        "value_template": ask,
                        "enabled": ask,
                        "variables": {"is_on": ask},
                    }
                ]
            },
        ]
    return harder


def _hold(
    report: Report, origin: str, task: dict[str, Any], result: dict[str, Any]
) -> None:
    """Hold one blueprint against what it was made from."""
    if problem := result.get("problem"):
        report.not_made[problem] += 1
        return
    if failed := result.get("failed"):
        report.failures.append(f"{origin}: {failed}\n--- from\n{result['before']}")
        return
    try:
        original = task.get("config") or parse_yaml(result["before"], _SECRETS)
        if {"trigger", "triggers"} <= original.keys():
            report.not_made["Home Assistant refuses the original too"] += 1
            return
        _compare(report, original, result)
    except Exception as err:  # noqa: BLE001
        report.failures.append(
            f"{origin}: {type(err).__name__}: {err}\n--- from\n"
            f"{result.get('before')}\n--- blueprint\n{result.get('blueprint')}"
        )
    else:
        report.made[origin] += 1


def _compare(report: Report, original: dict[str, Any], result: dict[str, Any]) -> None:
    """Raise when the blueprint does something else."""
    if not result["proven"]:
        message = "The extension itself says that it does something else"
        raise DifferenceError(message)
    kind = result["kind"]
    schema = AUTOMATION_BLUEPRINT_SCHEMA if kind == "automation" else BLUEPRINT_SCHEMA
    blueprint = Blueprint(
        parse_yaml(result["blueprint"]), expected_domain=kind, schema=schema
    )

    # What the automation becomes when it uses its own blueprint.
    after = parse_yaml(result["after"], _SECRETS)
    if extra := after.keys() - {"id", "alias", "description", "use_blueprint"}:
        message = f"The one that uses it still has {extra}"
        raise DifferenceError(message)
    inputs = BlueprintInputs(blueprint, BLUEPRINT_INSTANCE_FIELDS(after))
    inputs.validate()
    filled = inputs.async_substitute()

    added = _take_added(filled, original, inputs.inputs)
    names = set(blueprint.inputs)
    if clash := names & set(_names_in(original)):
        message = f"These names mean something already: {clash}"
        raise DifferenceError(message)

    _same(_newer(original, kind), _newer(filled, kind), (), added)
    _left_is_told(result)

    report.inputs += len(names)
    report.in_templates += len(added["run"])
    report.left += len(result["left"])


def _newer(config: dict[str, Any], kind: str) -> dict[str, Any]:
    """Return the configuration under the names Home Assistant has now.

    As plain values: Home Assistant remembers of a text where it was, and that is
    no difference.
    """
    names = {} if kind == "script" else _NEWER
    return json.loads(
        json.dumps({names.get(key, key): value for key, value in config.items()})
    )


def _take_added(
    filled: dict[str, Any], original: dict[str, Any], inputs: dict[str, Any]
) -> dict[str, dict[str, str]]:
    """Take out the variables that were not there before.

    Returns which ones a template can use: in a trigger, and in the run.
    """
    added: dict[str, dict[str, str]] = {"triggers": {}, "run": {}, "none": {}}
    for setting in ("trigger_variables", "variables"):
        if not isinstance(variables := filled.get(setting), dict):
            continue
        before = original.get(setting) or {}
        new = {name: variables[name] for name in variables if name not in before}
        if list(variables)[: len(new)] != list(new):
            message = f"The new {setting} come after ones that can need them"
            raise DifferenceError(message)
        for name, value in new.items():
            if inputs.get(name) != value or not isinstance(value, str):
                message = f"{name} is not the value of its input"
                raise DifferenceError(message)
        added["run"] |= new
        if setting == "trigger_variables":
            added["triggers"] |= new
        filled[setting] = {name: variables[name] for name in before}
        if not before and setting not in original:
            del filled[setting]
    return added


def _scope(path: tuple[str, ...]) -> str:
    """Return which variables Home Assistant has for a template there."""
    *above, last = path
    settings = [key for key in path if not key.isdigit()]
    if settings[0] in {"triggers", "trigger", "trigger_variables"}:
        scope = "triggers"
    elif settings[0] == "fields":
        return "none"
    else:
        scope = "run"

    waits = [
        index
        for index, key in enumerate(path)
        if key in {"triggers", "trigger", "wait_for_trigger"}
    ]
    if waits:
        inside = [key for key in path[waits[-1] + 1 :] if not key.isdigit()]
        if inside and inside[0] == "variables":
            return "none"
        if inside == ["enabled"]:
            return scope
    if last == "enabled" and not any(_VALUES.search(key) for key in above):
        return "none"
    return scope


def _same(
    wanted: Any, found: Any, path: tuple[str, ...], added: dict[str, dict[str, str]]
) -> None:
    """Raise when two values do not do the same."""
    if isinstance(wanted, dict) and isinstance(found, dict):
        if list(wanted) != list(found) and wanted.keys() != found.keys():
            message = f"{path}: {list(wanted)} became {list(found)}"
            raise DifferenceError(message)
        for key, value in wanted.items():
            _same(value, found[key], (*path, str(key)), added)
        return
    if isinstance(wanted, list) and isinstance(found, list):
        if len(wanted) != len(found):
            message = f"{path}: {len(wanted)} items became {len(found)}"
            raise DifferenceError(message)
        for index, (one, other) in enumerate(zip(wanted, found, strict=True)):
            _same(one, other, (*path, str(index)), added)
        return

    # Every input that is a number is for a setting that reads 8 and 8.0 alike.
    # That true is 1 in Python as well does not count.
    same_kind = isinstance(wanted, bool) == isinstance(found, bool)
    if same_kind and wanted == found:
        return
    if (
        isinstance(wanted, str)
        and isinstance(found, str)
        and "{" in wanted
        and _template(wanted, {}) == _template(found, added[_scope(path)])
    ):
        return
    message = f"{path}: {wanted!r} became {found!r}"
    raise DifferenceError(message)


def _template(source: str, variables: dict[str, str]) -> str:
    """Return what a template says, with these variables as their value."""
    environment = Environment(  # noqa: S701
        extensions=["jinja2.ext.loopcontrols", "jinja2.ext.do"]
    )
    tree = environment.parse(source)

    def replace(node: nodes.Node) -> None:
        for name, value in node.iter_fields():
            if isinstance(value, nodes.Node):
                setattr(node, name, written(value))
            elif isinstance(value, list):
                setattr(
                    node,
                    name,
                    [
                        written(item) if isinstance(item, nodes.Node) else item
                        for item in value
                    ],
                )

    def written(node: nodes.Node) -> nodes.Node:
        if (
            isinstance(node, nodes.Name)
            and node.ctx == "load"
            and node.name in variables
        ):
            return nodes.Const(variables[node.name])
        replace(node)
        return node

    replace(tree)
    return repr(tree)


def _names_in(value: Any, *, in_data: bool = False) -> Iterator[str]:
    """Yield every name that a variable of the original can have."""
    if isinstance(value, dict):
        for key, item in value.items():
            # What another script gets as its variables is not known here.
            if (
                key in {"variables", "trigger_variables", "fields"}
                and isinstance(item, dict)
                and not in_data
            ):
                yield from item
            if key == "response_variable" and isinstance(item, str):
                yield item
            yield from _names_in(item, in_data=in_data or key == "data")
    elif isinstance(value, list):
        for item in value:
            yield from _names_in(item, in_data=in_data)
    elif isinstance(value, str) and "{" in value:
        try:
            tree = Environment(  # noqa: S701
                extensions=["jinja2.ext.loopcontrols", "jinja2.ext.do"]
            ).parse(value)
        except TemplateSyntaxError:
            return
        yield from (name.name for name in tree.find_all(nodes.Name))


def _left_is_told(result: dict[str, Any]) -> None:
    """Raise when something that became an input is still there, and unsaid."""
    lines = result["blueprint"].split("\n")
    body = next(
        number
        for number, line in enumerate(lines, 1)
        if number > 1 and line and not line.startswith((" ", "#"))
    )
    for thing in result["things"]:
        if not isinstance(thing, str):
            continue
        ways = [re.escape(thing)]
        if "." in thing:
            ways.append(r"states\." + re.escape(thing))
        still = re.compile(rf"(?<![\w.])(?:{'|'.join(ways)})(?!\w)")
        for number, line in enumerate(lines, 1):
            if number < body or not still.search(line):
                continue
            if number not in result["left"]:
                message = f"{thing} is still on line {number}, and nobody says so"
                raise DifferenceError(message)


def _say(report: Report, show: int) -> int:
    """Say how it went. Fails when a blueprint does something else."""
    lines = ["Made a blueprint, filled it in, and it does the same:"]
    lines += [f"  {count:6} {origin}" for origin, count in sorted(report.made.items())]
    lines.append(
        f"  {report.inputs} inputs, {report.in_templates} of them in templates, and"
        f" {report.left} places that somebody has to change by hand"
    )
    lines.append("Not made into a blueprint, and Spook says why:")
    lines += [
        f"  {count:6} {problem}" for problem, count in report.not_made.most_common()
    ]
    lines.append(f"Failures: {len(report.failures)}")
    lines += [f"\n{failure}" for failure in report.failures[:show]]
    sys.stdout.write("\n".join(lines) + "\n")
    return 1 if report.failures else 0


if __name__ == "__main__":
    sys.exit(main())
