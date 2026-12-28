"""Tests for the libraries of the tests, and the versions Home Assistant ships."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import TYPE_CHECKING

import homeassistant
from homeassistant.const import __version__
import pytest

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[1]

_HOW_TO_FIX = (
    "The tests do not run on what Home Assistant ships. Run "
    "`uv run script/home_assistant_pins.py`."
)

_PYPROJECT = """\
[dependency-groups]
dev = [
  "aiohue==4.9.5",  # Required by Philips Hue
  "PyTurboJPEG==2.6.1",
  "ruff==0.17.8",
]
"""


def _pins_script() -> ModuleType:
    """Return `script/home_assistant_pins.py`, loaded the way it is run."""
    spec = importlib.util.spec_from_file_location(
        "home_assistant_pins", ROOT / "script" / "home_assistant_pins.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _home_assistant(tmp_path: Path) -> Path:
    """Return a Home Assistant that ships a few libraries."""
    (tmp_path / "package_constraints.txt").write_text(
        "# Automatically generated\n\nPyTurboJPEG==1.8.3\nurllib3>=2.0\n"
    )
    hue = tmp_path / "components" / "hue"
    hue.mkdir(parents=True)
    hue.joinpath("manifest.json").write_text(
        json.dumps({"requirements": ["aiohue==4.9.3"]})
    )
    return tmp_path


@pytest.mark.skipif(
    __version__.endswith(".dev0"), reason="the pins follow the released Home Assistant"
)
def test_the_tests_run_on_what_home_assistant_ships() -> None:
    """Test the pins, and what Renovate leaves alone, are up to date."""
    script = _pins_script()
    pyproject = script.PYPROJECT.read_text()
    renovate = script.RENOVATE.read_text()

    shipped = script.shipped_versions(Path(homeassistant.__file__).parent)
    followed = script.followed_pins(pyproject, shipped)

    assert script.update_pyproject(pyproject, followed) == pyproject, _HOW_TO_FIX
    assert script.update_renovate(renovate, followed) == renovate, _HOW_TO_FIX


def test_only_what_home_assistant_pins_follows_it(tmp_path: Path) -> None:
    """Test our own tools keep their version, and a comment stays."""
    script = _pins_script()

    shipped = script.shipped_versions(_home_assistant(tmp_path))
    followed = script.followed_pins(_PYPROJECT, shipped)

    assert followed == {"aiohue": "4.9.3", "pyturbojpeg": "1.8.3"}
    assert script.update_pyproject(_PYPROJECT, followed) == (
        _PYPROJECT.replace("4.9.5", "4.9.3").replace("2.6.1", "1.8.3")
    )


def test_renovate_leaves_alone_what_follows() -> None:
    """Test only the list of the rule changes."""
    script = _pins_script()
    settings = {
        "packageRules": [
            {"matchPackageNames": ["ruff"], "automerge": True},
            {
                "description": script.RULE_DESCRIPTION,
                "matchPackageNames": ["gone"],
                "enabled": False,
            },
            {"matchPackageNames": ["pylint"]},
        ]
    }

    updated = json.loads(
        script.update_renovate(
            json.dumps(settings), {"zha": "2.5.2", "aiohue": "4.9.3"}
        )
    )

    settings["packageRules"][1]["matchPackageNames"] = ["aiohue", "zha"]
    assert updated == settings


def test_a_range_is_not_left_unseen(tmp_path: Path) -> None:
    """Test a library Home Assistant pins is pinned here too, and not a range."""
    script = _pins_script()
    shipped = script.shipped_versions(_home_assistant(tmp_path))

    with pytest.raises(ValueError, match="Pin aiohue at one version"):
        script.followed_pins(_PYPROJECT.replace("aiohue==", "aiohue>="), shipped)


@pytest.mark.parametrize("line", ["  'aiohue==4.9.5'", '    "aiohue==4.9.5"'])
def test_a_line_written_another_way_is_not_left_unseen(line: str) -> None:
    """Test a pin the rewrite does not find is refused."""
    script = _pins_script()
    pyproject = _PYPROJECT.replace('  "aiohue==4.9.5"', line)

    with pytest.raises(ValueError, match=r"Write these like the other .* aiohue"):
        script.update_pyproject(pyproject, {"aiohue": "4.9.3"})


def test_the_list_of_another_rule_is_not_replaced() -> None:
    """Test the keys of the rule in another order are refused."""
    script = _pins_script()
    settings = {
        "packageRules": [
            {
                "matchPackageNames": ["gone"],
                "description": script.RULE_DESCRIPTION,
            },
            {"matchPackageNames": ["pylint"]},
        ]
    }

    with pytest.raises(ValueError, match="Keep `description` above"):
        script.update_renovate(json.dumps(settings), {"zha": "2.5.2"})
