"""A configuration folder with everything in it that has to stay closed."""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

if TYPE_CHECKING:
    from pathlib import Path

#: No test may ever see this text come back.
SIGN_IN: Final = "this-is-a-sign-in"

CLOSED_FILES: Final = (
    ".storage/auth",
    ".storage/spook/deeper/still",
    ".cloud/production_auth.json",
    "home-assistant_v2.db",
    "home-assistant_v2.db-wal",
    "home-assistant_v2.db-shm",
    "home-assistant_v2.db.corrupt.2026-01-01T00:00:00+00:00",
    "backups/one.tar",
    "tmp_backups/one.tar",
    ".HA_RESTORE",
    "zigbee.db",
    "zigbee.db-wal",
    ".matrix.conf",
    ".me@example.com.august.conf",
    "html5_push_registrations.conf",
    "nexia_config_me.conf",
    ".google_maps_location_sharing.cookies.me",
    "FLUME_TOKEN_FILE-me",
    "skybell_1234.pickle",
    "lutron_caseta-1234-key.pem",
    "tesla_fleet.key",
    "tesla_vehicle.key",
    "Abode/cookies.json",
    "bosch_shc/1234/key.pem",
)

OPEN_FILES: Final = {
    "configuration.yaml": "automation: !include automations.yaml\n",
    "automations.yaml": "[]\n",
    "secrets.yaml": "wifi: hunter2\n",
    "packages/kitchen.yaml": "light: []\n",
    "custom_components/mine/__init__.py": "DOMAIN = 'mine'\n",
    "custom_components/mine/__pycache__/x.pyc": "light\x00",
    "www/floor.svg": "<svg/>",
    ".hidden": "light\n",
}


def fill(root: Path) -> Path:
    """Write a home with a little of everything, and return its folder."""
    root.mkdir(parents=True, exist_ok=True)
    for path in CLOSED_FILES:
        write(root / path, SIGN_IN)
    for path, text in OPEN_FILES.items():
        write(root / path, text)

    return root


def write(path: Path, text: str) -> None:
    """Write a file with the folders it is in."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def everything(root: Path) -> dict[str, str]:
    """Return every path below a folder with its text, to compare later."""
    return {
        str(path.relative_to(root)): (
            path.read_text(encoding="utf-8", errors="replace")
            if path.is_file()
            else "/"
        )
        for path in root.rglob("*")
    }


def names_in(folder: Path) -> list[str]:
    """Return what a folder really holds, on the disk."""
    return sorted(path.name for path in folder.iterdir())
