"""Hold the live dashboard of the VS Code extension against Home Assistant.

A change in the preview of a dashboard becomes an edit of the YAML. This makes
up dashboards and changes, lets the extension write them, and has Home
Assistant load the YAML of before and after. Doing the same change to what it
loaded before must give what it loads after.

    uv run python script/dashboard_change_agreement.py [--changes N] [--seed N]

The changes come from `vscode/test/editor/dashboards/live-preview/made-up.ts`.
The test next to it checks as much as it can without Home Assistant, and runs
here too: comments, tags, anchors and the way back.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import copy
from io import StringIO
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from typing import Any, Final

from annotatedyaml import Secrets, YAMLException, parse_yaml

ROOT: Final = Path(__file__).parents[1]
TEST: Final = "test/editor/dashboards/live-preview/made-up.test.ts"
CHUNK: Final = 10_000
MOST_SHOWN: Final = 5


class _File(StringIO):
    """YAML that is in the folder with the files it includes."""

    def __init__(self, text: str, path: Path) -> None:
        """Remember where it would be."""
        # Line breaks go to the loader the way they are in the file.
        super().__init__(text, newline="")
        self.name = str(path)


def _write_home(home: Path) -> None:
    """Write everything that a made up dashboard can lean on."""
    secrets = {"name0": "Secret 0", "name1": "Secret 1", "name2": "Secret 2"}
    files: dict[str, Any] = {"secrets": secrets}
    for number in range(3):
        files[f"card{number}"] = {"type": "from a file", "number": number}
        files[f"view{number}"] = {"title": f"From a file {number}"}
        files[f"options{number}"] = {"option": number}
        files[f"back{number}"] = {"image": f"/local/{number}.png"}
    for name, content in files.items():
        (home / f"{name}.yaml").write_text(json.dumps(content), encoding="utf-8")


def _as_shown(config: Any) -> Any:
    """Do what the page does to a dashboard before it shows it."""
    config = copy.deepcopy(config)
    for view in config.get("views") or []:
        for index, badge in enumerate(view.get("badges") or []):
            if isinstance(badge, str):
                view["badges"][index] = {
                    "type": "entity",
                    "entity": badge,
                    "show_name": True,
                }
            elif not badge.get("type"):
                view["badges"][index] = {"type": "entity", **badge}
        for section in view.get("sections") or []:
            if section.get("title"):
                heading = {"type": "heading", "heading": section.pop("title")}
                section["cards"] = [heading, *(section.get("cards") or [])]
    return config


def _at(config: Any, path: list[str | int]) -> Any:
    """Find what is at a path."""
    for step in path:
        config = config[step]
    return config


def _take(config: Any, step: dict[str, Any], page: Any) -> Any:
    """Do to a dashboard what somebody did on the page."""
    config = copy.deepcopy(config)
    match step["do"]:
        case "delete":
            del _at(config, step["list"])[step["index"]]
        case "copy":
            # Of what was on the page, whatever somebody typed since.
            item = copy.deepcopy(_at(page, step["list"])[step["index"]])
            _at(config, step["to"]).insert(step["at"], item)
        case "move":
            target = _at(config, step["to"])
            item = _at(config, step["list"]).pop(step["index"])
            target.insert(step["at"], {**item, **step.get("also", {})})
        case "add":
            _at(config, step["list"]).insert(step["at"], step["value"])
        case "set":
            _at(config, step["path"])[step["key"]] = step["value"]
        case "unset":
            del _at(config, step["path"])[step["key"]]
    return config


def _disagreement(case: dict[str, Any], home: Path) -> str | None:
    """Say what is wrong with one change, if anything."""

    def load(text: str) -> Any:
        file = _File(text, home / "ui-lovelace.yaml")
        # Through JSON, like on its way to the page. That tells true from 1.
        loaded = parse_yaml(file, Secrets(home))
        return json.loads(json.dumps(_as_shown(loaded)))

    before = load(case["before"])
    try:
        after = load(case["after"])
    except YAMLException as err:
        return f"Home Assistant does not take it: {err}"
    wanted = _take(before, case["step"], load(case["page"]))
    one, other = (json.dumps(item, sort_keys=True) for item in (wanted, after))
    return None if one == other else f"wanted {one}\ngot    {other}"


def _run(seed: int, count: int, file: Path) -> subprocess.CompletedProcess[str]:
    """Let the extension write a number of changes."""
    return subprocess.run(  # noqa: S603
        ["node", "--test", "--test-reporter=tap", TEST],  # noqa: S607
        cwd=ROOT / "vscode",
        env={
            **os.environ,
            "SPOOK_DASHBOARD_CHANGES": str(count),
            "SPOOK_DASHBOARD_SEED": str(seed),
            "SPOOK_DASHBOARD_CASES": str(file),
        },
        check=False,
        capture_output=True,
        text=True,
    )


def _say(*lines: str) -> None:
    """Write some lines of the report."""
    sys.stdout.writelines(f"{line}\n" for line in lines)


def main() -> int:
    """Run the changes, and say where the two do not agree."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--changes", type=int, default=100_000)
    parser.add_argument("--seed", type=int, default=1)
    options = parser.parse_args()

    # It warns about an option that wins from the one of an anchor.
    logging.disable(logging.WARNING)

    failures = loaded = 0
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        _write_home(home)

        def run(seed: int) -> tuple[Path, subprocess.CompletedProcess[str]]:
            count = min(CHUNK, options.seed + options.changes - seed)
            file = home / f"{seed}.jsonl"
            return file, _run(seed, count, file)

        seeds = range(options.seed, options.seed + options.changes, CHUNK)
        with ThreadPoolExecutor(max_workers=(os.cpu_count() or 2) // 2) as pool:
            for file, done in pool.map(run, seeds):
                counts = [
                    line for line in done.stdout.splitlines() if '"accepted"' in line
                ]
                _say(*counts)
                if done.returncode:
                    failures += 1
                    _say(done.stdout, done.stderr)
                for line in file.read_text(encoding="utf-8").split("\n"):
                    if not line:
                        continue
                    case = json.loads(line)
                    loaded += 1
                    if problem := _disagreement(case, home):
                        failures += 1
                        if failures <= MOST_SHOWN:
                            _say(f"\nseed {case['seed']} {case['step']}", problem)
                            _say(case["before"], "=====", case["after"])

    _say(f"{loaded} changed dashboards loaded, {failures} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
