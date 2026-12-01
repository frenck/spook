"""Hold the construct matrix together, and what the entity repairs report to it.

The matrix is in `template_construct_matrix.py`: every construct a template
can name something with, what the old readers found in it, and what is
right. The old readers are gone; `today` keeps their answers as data, and
the scoreboard below still counts them against `right`. The new reader is
held to `right` row by row in `test_template_reading_side_by_side.py`.

Read the wrong ones with:

    pytest -q -p no:cacheprovider --no-cov \
        tests/test_template_construct_matrix.py -k summary -s
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

from custom_components.spook.action_extraction import async_unknown_entity_ids
from custom_components.spook.entity_filtering import async_get_all_services
from custom_components.spook.reference_extraction import names_given_to_templates
from custom_components.spook.template_reading import templates_in_configuration
from tests.template_construct_matrix import (
    CONSTRUCTS,
    Construct,
    Family,
    Verdict,
    summary,
    verdict_of,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations() -> None:
    """Start no Home Assistant for every row.

    The one in `conftest.py` asks for `hass`, and nearly every test here
    only reads the table. The test that needs one asks for it itself.
    """


def shadowed_in(construct: Construct) -> frozenset[str]:
    """Return the names the configuration around a template gives it."""
    if isinstance(construct.template, dict):
        return construct.shadowed | names_given_to_templates(construct.template)
    return construct.shadowed


@pytest.mark.parametrize(
    "construct",
    [
        pytest.param(construct, id=construct.name)
        for construct in CONSTRUCTS
        if construct.reported is not None
    ],
)
async def test_what_is_reported_is_right(
    hass: HomeAssistant, construct: Construct
) -> None:
    """What the entity repairs report in an empty house is what the row says is right.

    Only the rows that name it: these are about the filters after the
    reader, not about the reader again. A row's template is handed over
    as a value of an entity field would be, template or not. The house has
    one action, `notify.family`, which is what tells an action name apart.
    """
    assert construct.reported is not None
    assert construct.reported.right is not None
    values = (
        [construct.template]
        if isinstance(construct.template, str)
        else [
            template for template, _ in templates_in_configuration(construct.template)
        ]
    )

    hass.services.async_register("notify", "family", lambda _call: None)
    reported = await async_unknown_entity_ids(
        hass,
        values,
        known_entity_ids=set(),
        known_services=async_get_all_services(hass),
        shadowed=shadowed_in(construct),
    )

    assert frozenset(reported) == construct.reported.right


def test_the_table_holds_together() -> None:
    """Unique names, a note on every wrong row, verdicts that add up."""
    names = [construct.name for construct in CONSTRUCTS]
    assert len(names) == len(set(names)), "a name is used twice"

    for construct in CONSTRUCTS:
        for reader, reading in construct.readings().items():
            where = f"{construct.name} [{reader}]"
            assert reading.verdict is verdict_of(reading.today, reading.right), where
            if reading.verdict is not Verdict.RIGHT:
                assert reading.note, f"{where} is not right and says nothing why"


def test_every_family_has_rows() -> None:
    """A family nobody fills is a hole in the net."""
    assert {construct.family for construct in CONSTRUCTS} == set(Family)


def test_summary() -> None:
    """Print the counts and the wrong rows; run with `-s` to read them."""
    text = summary()
    print(text)  # noqa: T201 - this is the point of it

    assert str(len(CONSTRUCTS)) in text
