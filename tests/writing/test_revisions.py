"""One version of an automation, script or scene told from another."""

from __future__ import annotations

import pytest

from custom_components.spook.writing.revisions import (
    InvalidDraftError,
    config_revision,
)


def test_a_revision_is_of_one_item() -> None:
    """Test the ID of a script counts, and the order of its keys does not."""
    item = {"alias": "Hall", "sequence": []}
    revision = config_revision("script", "hall", item)

    assert config_revision("script", "hall", dict(reversed(item.items()))) == revision
    assert config_revision("script", "attic", item) != revision
    assert config_revision("script", "hall", {**item, "alias": "Attic"}) != revision


def test_the_order_of_variables_counts() -> None:
    """Test variables in another order are another version: one can use the other."""
    first = {"variables": {"a": 1, "b": "{{ a }}"}}
    second = {"variables": {"b": "{{ a }}", "a": 1}}
    assert config_revision("script", "hall", first) != config_revision(
        "script", "hall", second
    )


@pytest.mark.parametrize("value", [2**53, {1: "one"}, float("nan"), object()])
def test_what_an_editor_cannot_hold(value: object) -> None:
    """Test there is no revision of what JavaScript would change."""
    with pytest.raises(InvalidDraftError):
        config_revision("script", "hall", {"value": value})
