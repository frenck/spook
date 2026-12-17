"""Tests for what the Home Assistant dev canary swaps in and installs."""

from __future__ import annotations

import importlib.util
from importlib.metadata import PackageNotFoundError
import json
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.core import State
from pytest_homeassistant import common
import pytest

if TYPE_CHECKING:
    from types import ModuleType

    from homeassistant.core import HomeAssistant

ROOT = Path(__file__).parents[1]

# What this venv runs, for the requirements the manifests below pin.
INSTALLED = {
    "zwave-js-server-python": "0.60.0",
    "bleak": "1.0.0",
    "zha": "0.0.70",
}


async def test_mock_restore_cache_refuses_duplicate_entity_ids(
    hass: HomeAssistant,
) -> None:
    """A duplicate would be dropped silently, so the fixture would differ."""
    with pytest.raises(AssertionError, match="Duplicate entity_id"):
        common.mock_restore_cache(
            hass, [State("light.kitchen", "on"), State("light.kitchen", "off")]
        )


def _requirements_script() -> ModuleType:
    """Return `script/ha_dev_requirements.py`, loaded the way it is run."""
    spec = importlib.util.spec_from_file_location(
        "ha_dev_requirements", ROOT / "script" / "ha_dev_requirements.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _installed(name: str) -> str:
    """Return the version this test pretends is installed."""
    if name not in INSTALLED:
        raise PackageNotFoundError(name)

    return INSTALLED[name]


def _core(tmp_path: Path, manifests: dict[str, list[str]]) -> Path:
    """Return a checkout of Home Assistant with only these manifests."""
    for domain, requirements in manifests.items():
        folder = tmp_path / "homeassistant" / "components" / domain
        folder.mkdir(parents=True)
        (folder / "manifest.json").write_text(
            json.dumps({"domain": domain, "requirements": requirements})
        )

    return tmp_path


def _newer(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, manifests: dict[str, list[str]]
) -> list[str]:
    """Return what the script would install for these manifests."""
    script = _requirements_script()
    monkeypatch.setattr(script, "version", _installed)
    return script.newer_requirements(_core(tmp_path, manifests))


def test_a_library_dev_moved_past_is_installed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Dev pinning a newer version than this venv runs is the whole point."""
    newer = _newer(
        monkeypatch, tmp_path, {"zwave_js": ["zwave-js-server-python==0.61.0"]}
    )

    assert newer == ["zwave-js-server-python==0.61.0"]


@pytest.mark.parametrize("pin", ["0.60.0", "0.59.0"])
def test_a_library_already_there_is_left_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, pin: str
) -> None:
    """The same or an older pin would only downgrade what the release uses."""
    newer = _newer(
        monkeypatch, tmp_path, {"zwave_js": [f"zwave-js-server-python=={pin}"]}
    )

    assert newer == []


def test_a_library_not_installed_is_left_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Spook's tests do not set up that integration, so nothing needs it."""
    newer = _newer(monkeypatch, tmp_path, {"hue": ["aiohue==9.0.0"]})

    assert newer == []


@pytest.mark.parametrize(
    "requirement", ["bleak>=2.0.0", "bleak", "bleak>=1.0.0,<3", "bleak~=2.0"]
)
def test_a_requirement_without_an_exact_pin_is_left_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, requirement: str
) -> None:
    """Only an exact pin says which version Home Assistant runs."""
    newer = _newer(monkeypatch, tmp_path, {"bluetooth": [requirement]})

    assert newer == []


def test_a_library_for_another_platform_is_left_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A pin behind a marker this venv does not match is not one it runs."""
    newer = _newer(
        monkeypatch,
        tmp_path,
        {"bluetooth": ['bleak==2.0.0; python_version < "3"']},
    )

    assert newer == []


def test_the_highest_pin_of_two_manifests_wins(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Two integrations pinning one library apart: the newest is what dev runs."""
    newer = _newer(
        monkeypatch,
        tmp_path,
        {"bluetooth": ["bleak==1.2.0"], "esphome": ["bleak==1.1.0"]},
    )

    assert newer == ["bleak==1.2.0"]


def test_every_library_dev_moved_past_is_listed_by_name(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """One line each, sorted, so the nightly log reads the same every night."""
    newer = _newer(
        monkeypatch,
        tmp_path,
        {
            "zwave_js": ["zwave-js-server-python==0.61.0"],
            "zha": ["zha==0.0.71", "bleak==1.0.0"],
        },
    )

    assert newer == ["zha==0.0.71", "zwave-js-server-python==0.61.0"]
