"""Build and inspect a local Spook release pair without publishing it."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import tomllib
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SPOOK = ROOT / "custom_components/spook"
EDITOR = ROOT / "vscode"
DIST = EDITOR / "dist"
CONTRACT = SPOOK / "ectoplasms/spook/editor_contract.json"


def contract() -> dict[str, int | str]:
    """Derive the editor requirement from the project's installation metadata."""
    project = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]
    (minimum,) = (
        dep.removeprefix("homeassistant>=")
        for dep in project["dependencies"]
        if dep.startswith("homeassistant>=")
    )
    if minimum != json.loads((ROOT / "hacs.json").read_text())["homeassistant"]:
        msg = "Home Assistant requirements disagree in pyproject.toml and hacs.json"
        raise ValueError(msg)
    return {"protocol_min": 1, "protocol_max": 1, "homeassistant_min": minimum}


def package(version: str) -> None:
    """Stamp a temporary copy, leaving both source manifests alone."""
    if json.loads(CONTRACT.read_text()) != contract():
        msg = "Run python3 script/editor_package.py --generate"
        raise ValueError(msg)
    if not (SPOOK / "static/panel/spook-panel.js").is_file():
        msg = "Run npm run build:release in frontend first"
        raise ValueError(msg)
    npm = shutil.which("npm")
    if not npm:
        msg = "npm is required"
        raise RuntimeError(msg)
    subprocess.run([npm, "run", "build"], cwd=EDITOR, check=True)  # noqa: S603
    subprocess.run(  # noqa: S603
        [npm, "run", "package", "--", version, "--out", "dist/spook.vsix"],
        cwd=EDITOR,
        check=True,
    )
    with TemporaryDirectory() as temp:
        stage = Path(temp) / "spook"
        shutil.copytree(
            SPOOK, stage, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.zip")
        )
        for path in [
            stage / "manifest.json",
            *stage.glob("integrations/*/manifest.json"),
        ]:
            manifest = json.loads(path.read_text())
            manifest["version"] = version
            path.write_text(json.dumps(manifest, indent=2) + "\n")
        shutil.make_archive(str(DIST / "spook"), "zip", stage)


def verify(version: str) -> None:
    """Inspect what each host actually installs."""
    with (
        ZipFile(DIST / "spook.zip") as integration,
        ZipFile(DIST / "spook.vsix") as extension,
    ):
        for path in [
            "manifest.json",
            *[
                f
                for f in integration.namelist()
                if f.startswith("integrations/") and f.endswith("/manifest.json")
            ],
        ]:
            if json.loads(integration.read(path))["version"] != version:
                msg = f"Incorrect version in {path}"
                raise ValueError(msg)
        manifest = json.loads(extension.read("extension/package.json"))
        if manifest["version"] != version:
            msg = "Incorrect VSIX version"
            raise ValueError(msg)
        for host in ("main", "browser"):
            extension.getinfo("extension/" + manifest[host].removeprefix("./"))
        server = json.loads(integration.read("ectoplasms/spook/editor_contract.json"))
        client = json.loads(extension.read("extension/dist/contract.json"))
        if server != client or server != contract():
            msg = "Packaged editor contracts disagree"
            raise ValueError(msg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--generate", action="store_true", help="Update the integration contract"
    )
    mode.add_argument("tag", nargs="?")
    args = parser.parse_args()
    if args.generate:
        CONTRACT.write_text(json.dumps(contract(), indent=2) + "\n")
    else:
        if not re.fullmatch(r"v\d+\.\d+\.\d+", args.tag):
            parser.error("Expected a stable tag like v6.1.1")
        release = args.tag[1:]
        package(release)
        verify(release)
