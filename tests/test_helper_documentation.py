"""Tests for the documentation link each of Spook's helpers has."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.documentation_helpers import page

SITE = "https://spook.boo/"

MANIFESTS = sorted(
    (Path(__file__).parents[1] / "custom_components" / "spook" / "integrations").glob(
        "*/manifest.json"
    )
)


def test_the_scan_finds_the_helpers() -> None:
    """No manifests found would leave the test below with nothing to check."""
    assert MANIFESTS


@pytest.mark.parametrize("manifest", MANIFESTS, ids=lambda path: path.parent.name)
def test_helper_links_to_its_own_page(manifest: Path) -> None:
    """Home Assistant shows this link on the helper, so it has to lead there.

    Each helper's page has a button that sets that helper up, which is how
    to tell it apart from the page of another one.
    """
    helper = json.loads(manifest.read_text(encoding="utf-8"))
    link = helper["documentation"]
    assert link.startswith(SITE)

    found = page(link.removeprefix(SITE))
    assert found is not None, f"{link} is not a page on the site"
    assert f"config_flow_start/?domain={helper['domain']})" in found.read_text(
        encoding="utf-8"
    ), f"{link} is not the page of {helper['domain']}"
