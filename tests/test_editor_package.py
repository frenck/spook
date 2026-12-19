"""Both packages must describe the release we intended to build."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING
from zipfile import ZipFile

import pytest

from script import editor_package

if TYPE_CHECKING:
    from pathlib import Path


def test_generated_contract() -> None:
    """Keep local installations in sync with the published minimum too."""
    assert json.loads(editor_package.CONTRACT.read_text()) == editor_package.contract()


@pytest.mark.parametrize(
    ("version", "protocol", "error"),
    [
        ("1.2.3", 1, None),
        ("1.2.4", 1, "Incorrect VSIX version"),
        ("1.2.3", 2, "Packaged editor contracts disagree"),
    ],
)
def test_verify_pair(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    protocol: int,
    error: str | None,
) -> None:
    """Check archive contents even if the build reports success."""
    monkeypatch.setattr(editor_package, "DIST", tmp_path)
    contract = editor_package.contract()
    with ZipFile(tmp_path / "spook.zip", "w") as integration:
        integration.writestr("manifest.json", json.dumps({"version": "1.2.3"}))
        integration.writestr(
            "ectoplasms/spook/editor/contract.json", json.dumps(contract)
        )
    with ZipFile(tmp_path / "spook.vsix", "w") as extension:
        extension.writestr(
            "extension/package.json",
            json.dumps(
                {"version": version, "main": "./main.js", "browser": "./main.js"}
            ),
        )
        extension.writestr("extension/main.js", "")
        extension.writestr(
            "extension/dist/contract.json",
            json.dumps({**contract, "protocol_max": protocol}),
        )
    if error is None:
        editor_package.verify("1.2.3")
    else:
        with pytest.raises(ValueError, match=error):
            editor_package.verify("1.2.3")
