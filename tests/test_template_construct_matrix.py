"""Hold today's template readers to the construct matrix.

The matrix is in `template_construct_matrix.py`: every construct a template
can name something with, what each reader finds in it today, and what is
right. This pins today's answers, right or wrong. A change to a reader that
moves one fails here, and the row is then updated on purpose, verdict and
all.

Read the wrong ones with:

    pytest -q -p no:cacheprovider --no-cov \
        tests/test_template_construct_matrix.py -k summary -s
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest

from custom_components.spook.action_extraction import async_unknown_entity_ids
from custom_components.spook.entity_filtering import async_get_all_services
from custom_components.spook.reference_extraction import names_given_to_templates
from custom_components.spook.template_extraction import (
    ComparedState,
    async_extract_entities_from_template_string,
    extract_attribute_pairs_from_template,
    extract_device_ids_from_config,
    extract_not_entity_ids_from_template,
    extract_registry_lookups_from_config,
    extract_state_pairs_from_template,
    extract_template_strings_from_config,
    extract_trigger_ids_from_template,
    extract_user_ids_from_template,
)
from tests.template_construct_matrix import (
    CONSTRUCTS,
    Construct,
    Family,
    Found,
    Reader,
    Verdict,
    summary,
    verdict_of,
)

if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine

    from homeassistant.core import HomeAssistant


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations() -> None:
    """Start no Home Assistant for every row.

    The one in `conftest.py` asks for `hass`, and nearly every row here only
    reads a template. The test that needs one asks for it itself.
    """


def _run_by_hand[T](coroutine: Coroutine[Any, Any, T]) -> T:
    """Return what a coroutine that never waits for anything returns.

    The entity reader is async in name only, and handed the services it
    would otherwise ask `hass` for, it needs no `hass` either. Run to its end
    without an event loop, the rows that use it stay cheap. Should it ever
    wait for something, this says so instead of hanging.
    """
    try:
        coroutine.send(None)
    except StopIteration as done:
        return done.value

    coroutine.close()
    msg = "The entity reader waited for something; run it on an event loop"
    raise AssertionError(msg)


def _entities(template: str, shadowed: frozenset[str]) -> Found:
    """Return the entity IDs the entity reader finds in one template."""
    return frozenset(
        _run_by_hand(
            async_extract_entities_from_template_string(
                None,  # type: ignore[arg-type]
                template,
                known_services=set(),
                shadowed=shadowed,
            )
        )
    )


def _compared(state: str | ComparedState) -> str:
    """Return a state the way the matrix writes it."""
    if isinstance(state, str):
        return state

    listed = ", ".join(f'"{each}"' for each in sorted(state.listed))
    how = "not one of" if state.negative else "one of"
    return f"{state.state} ({how} {listed})"


def _states(template: str, shadowed: frozenset[str]) -> Found:
    """Return the (entity ID, state) pairs, a compared state written out."""
    return frozenset(
        (entity_id, _compared(state))
        for entity_id, state in extract_state_pairs_from_template(template, shadowed)
    )


# The readers that take one template at a time. A configuration is read
# template by template, the way `extract_template_strings_from_config` hands
# them out.
_TEMPLATE_READERS: dict[Reader, Callable[[str, frozenset[str]], Found]] = {
    Reader.ENTITIES: _entities,
    Reader.NOT_ENTITY_IDS: extract_not_entity_ids_from_template,
    Reader.ATTRIBUTES: extract_attribute_pairs_from_template,
    Reader.STATES: _states,
    Reader.TRIGGER_IDS: lambda template, _shadowed: extract_trigger_ids_from_template(
        template
    ),
    Reader.USER_IDS: extract_user_ids_from_template,
}

# The readers that take a whole configuration.
_CONFIGURATION_READERS: dict[Reader, Callable[[Any, frozenset[str]], Found]] = {
    Reader.DEVICES: lambda config, shadowed: frozenset(
        extract_device_ids_from_config(config, shadowed)
    ),
    Reader.AREAS: lambda config, shadowed: frozenset(
        extract_registry_lookups_from_config(config, "areas", shadowed)
    ),
    Reader.FLOORS: lambda config, shadowed: frozenset(
        extract_registry_lookups_from_config(config, "floors", shadowed)
    ),
    Reader.LABELS: lambda config, shadowed: frozenset(
        extract_registry_lookups_from_config(config, "labels", shadowed)
    ),
    # Nothing reads these yet.
    Reader.CONFIG_ENTRIES: lambda _config, _shadowed: frozenset(),
    Reader.INTEGRATIONS: lambda _config, _shadowed: frozenset(),
    Reader.LOOKUPS: lambda _config, _shadowed: frozenset(),
}


def shadowed_in(construct: Construct) -> frozenset[str]:
    """Return the names the configuration around a template gives it."""
    if isinstance(construct.template, dict):
        return construct.shadowed | names_given_to_templates(construct.template)
    return construct.shadowed


def read_today(construct: Construct, reader: Reader) -> Found:
    """Return what one of today's readers finds in a construct.

    Not for `Reader.REPORTED`, which needs `hass`.
    """
    shadowed = shadowed_in(construct)
    if reader in _CONFIGURATION_READERS:
        return _CONFIGURATION_READERS[reader](construct.template, shadowed)

    read = _TEMPLATE_READERS[reader]
    found: set[str | tuple[str, str]] = set()
    for template in extract_template_strings_from_config(construct.template):
        found |= read(template, shadowed)
    return frozenset(found)


def _answer(construct: Construct, reader: Reader) -> Found | type[BaseException]:
    """Return what a reader finds today, or the type of what it raises."""
    try:
        return read_today(construct, reader)
    # pylint: disable-next=broad-exception-caught
    except Exception as exception:  # noqa: BLE001 - which one is the answer
        return type(exception)


_PURE_READERS = [reader for reader in Reader if reader is not Reader.REPORTED]


@pytest.mark.parametrize(
    "construct",
    [pytest.param(construct, id=construct.name) for construct in CONSTRUCTS],
)
def test_today_is_pinned(construct: Construct) -> None:
    """Every reader answers what the row says it answers today.

    A reader the row does not name finds nothing.
    """
    answers = {reader: _answer(construct, reader) for reader in _PURE_READERS}
    pinned = {reader: construct.reading(reader).today for reader in _PURE_READERS}

    assert answers == pinned


@pytest.mark.parametrize(
    "construct",
    [
        pytest.param(construct, id=construct.name)
        for construct in CONSTRUCTS
        if construct.reported is not None
    ],
)
async def test_today_is_pinned_for_what_is_reported(
    hass: HomeAssistant, construct: Construct
) -> None:
    """What the entity repairs report in an empty house is what the row says.

    Only the rows that name it: these are about the filters after the
    readers, not about the readers again. A row's template is handed over
    as a value of an entity field would be, template or not. The house has
    one action, `notify.family`, which is what tells an action name apart.
    """
    assert construct.reported is not None
    values = (
        [construct.template]
        if isinstance(construct.template, str)
        else extract_template_strings_from_config(construct.template)
    )

    hass.services.async_register("notify", "family", lambda _call: None)
    reported = await async_unknown_entity_ids(
        hass,
        values,
        known_entity_ids=set(),
        known_services=async_get_all_services(hass),
        shadowed=shadowed_in(construct),
    )

    assert frozenset(reported) == construct.reported.today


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
