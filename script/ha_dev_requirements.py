"""List the integration libraries Home Assistant dev moved past this venv.

The nightly run against Home Assistant dev installs Home Assistant from git.
That brings its core requirements, not those of its integrations: the
libraries the tests set up Z-Wave JS, Bluetooth or ZHA with stay at the
versions `uv.lock` pins for the current release. Once dev moves one of
them forward, Home Assistant dev runs on a library it was not written for,
and the tests fail on that instead of on Spook.

So this reads the manifests of a Home Assistant checkout and prints every
requirement installed here at an older version than the manifest asks for,
one per line, ready for `uv pip install`. A library this venv runs newer
than the manifest is left alone, and so is one that is not installed.

    uv run python script/ha_dev_requirements.py CORE
"""

from __future__ import annotations

import argparse
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path

from packaging.requirements import Requirement
from packaging.version import Version


def newer_requirements(core: Path) -> list[str]:
    """Return the pinned requirements of the manifests newer than installed."""
    wanted: dict[str, Version] = {}
    for manifest in sorted(core.glob("homeassistant/components/*/manifest.json")):
        for line in json.loads(manifest.read_text()).get("requirements", []):
            requirement = Requirement(line)

            # A library for another platform is not what this venv runs.
            if requirement.marker and not requirement.marker.evaluate():
                continue

            # Only an exact pin says which version Home Assistant runs.
            pins = [spec for spec in requirement.specifier if spec.operator == "=="]
            if len(pins) != 1:
                continue

            pinned = Version(pins[0].version)
            wanted[requirement.name] = max(pinned, wanted.get(requirement.name, pinned))

    newer = []
    for name, pinned in sorted(wanted.items()):
        try:
            installed = Version(version(name))
        except PackageNotFoundError:
            continue

        if pinned > installed:
            newer.append(f"{name}=={pinned}")

    return newer


def main() -> None:
    """Print the requirements to install, one per line."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("core", type=Path, help="a checkout of Home Assistant")
    arguments = parser.parse_args()

    for requirement in newer_requirements(arguments.core):
        print(requirement)  # noqa: T201


if __name__ == "__main__":
    main()
