"""What Spook remembers of a file it wrote is what the file holds.

Spook keeps the parse of an editor file. After a save it only parses what
changed, when it also wrote the file before. These tests hold that against a
parse of the whole file, for files written by hand, by Spook, and by both in turn.
"""

from __future__ import annotations

import asyncio
from copy import deepcopy
import gc
from io import StringIO
from pathlib import Path
import random
from textwrap import indent
from typing import TYPE_CHECKING, Any, Final
from unittest.mock import patch

import pytest
import yaml

from homeassistant.util.yaml import dump, load_yaml

from custom_components.spook.writing import config_writing
from tests.corpus.cases import CorpusLoader

from .core_reader import patch_core_reader

if TYPE_CHECKING:
    from collections.abc import Iterator
    from unittest.mock import MagicMock

    from homeassistant.core import HomeAssistant

AUTOMATIONS: Final = config_writing.kind_of("automation")
SCRIPTS: Final = config_writing.kind_of("script")
SCENES: Final = config_writing.kind_of("scene")

# Text that YAML, or the dump of Home Assistant, does something with.
AWKWARD: Final = (
    "",
    " leading and trailing ",
    "on",
    "null",
    "~",
    "0123",
    "1:30",
    "2026-12-26",
    "3,",
    "- id: not an item",
    "a: null\nb: null\n",
    "{{ states('sensor.outside') }}\n",
    "{% if a != b %}\n- id: 1\n{% endif %}\n\n",
    "\n- id: first line is empty",
    "first\n\n\nsecond",
    "a word that goes on " * 12,
    "# no comment",
    "&id001 *id001",
    "<<",
    "\ttab",
    "back\\slash \"double\" 'single'",
    "next\x85line",
    "line\N{LINE SEPARATOR}separator",
    "\ufeffmark",
    "\U0001f47b boo",
    "Motion!! !important",
)

# Pieces to make up text from, next to those. A dump puts nothing of a text at the
# start of a line, whatever is in it.
PIECES: Final = (
    *AWKWARD,
    "\N{EM SPACE}",
    "\n",
    "\n",
    "\r",
    "\t",
    " ",
    "  ",
    "- ",
    "- id: a\n",
    "wake_up:\n",
    ": ",
    ": null\n",
    "? ",
    "'",
    '"',
    "\\",
    "\n---\n",
    "\n...\n",
    "%YAML 1.1",
    "|-",
    ">",
    "@",
    "`",
    "[]",
    "{}",
    "\x85",
    "\N{LINE SEPARATOR}",
    "\N{PARAGRAPH SEPARATOR}",
    "\ufeff",
    "word " * 40,
    "long" * 60,
)


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Use editor files of our own."""
    return str(tmp_path)


@pytest.fixture(name="parse")
def fixture_parse() -> Iterator[MagicMock]:
    """Count what Spook parses, the whole file or a part of it."""
    with patch.object(
        config_writing, "parse_yaml", wraps=config_writing.parse_yaml
    ) as parse:
        yield parse


def _path(hass: HomeAssistant, kind: config_writing.Kind) -> Path:
    """Return where an editor file is."""
    return Path(hass.config.path(kind.file))


def _change(path: Path, text: str, into: str) -> None:
    """Change the file the way a person or another program does."""
    contents = path.read_text(encoding="utf-8")
    assert text in contents
    path.write_text(contents.replace(text, into), encoding="utf-8")


def _parsed(value: Any) -> Any:
    """Return what a dump of it reads as."""
    return config_writing.parse_yaml(dump(value))


def _whole_file(hass: HomeAssistant, kind: config_writing.Kind) -> Any:
    """Return what Home Assistant reads from the file."""
    return load_yaml(str(_path(hass, kind)))


async def _read(hass: HomeAssistant, kind: config_writing.Kind) -> Any:
    """Return what Spook says the file holds."""
    return await config_writing.async_current(hass, kind, snapshot=True)


async def _hold(hass: HomeAssistant, kind: config_writing.Kind) -> None:
    """Hold what Spook says the file holds against the file.

    Their text, and not only whether they are equal: that also tells 1 from
    `true`, and one order of the keys from another. And what a save makes of it:
    an item that is in there twice as one object gets an anchor in the file.
    """
    remembered, in_file = await _read(hass, kind), _whole_file(hass, kind)
    assert repr(remembered) == repr(in_file)
    assert dump(remembered) == dump(in_file)


async def _save(
    hass: HomeAssistant, kind: config_writing.Kind, key: str, config: dict[str, Any]
) -> None:
    """Save one, as it is in the file now."""
    before = config_writing.stored(hass, kind, await _read(hass, kind), key)
    await config_writing.async_commit(
        hass, config_writing.Save(kind, key, before, config)
    )


def _items_in_tests() -> list[dict[str, Any]]:
    """Return every mapping in the YAML files of the tests."""
    found = []
    for path in sorted(Path(__file__).parents[1].rglob("*.yaml")):
        try:
            documents = list(
                yaml.load_all(path.read_text(encoding="utf-8"), CorpusLoader)
            )
        except yaml.YAMLError:
            continue

        for document in documents:
            items = document if isinstance(document, list) else [document]
            found += [item for item in items if isinstance(item, dict)]
    return found


async def test_every_fixture_comes_back_as_it_is_in_the_file(
    hass: HomeAssistant,
) -> None:
    """Write everything the tests have, and read it back."""
    found = _items_in_tests()
    assert len(found) > 300  # noqa: PLR2004

    for start in range(0, len(found), 40):
        # Half of them first, so the other half joins what is there already. The
        # last one twice: two with the same text next to each other.
        batch = found[start : start + 40]
        for items in (batch[::2], [*batch, batch[-1]]):
            await config_writing.async_write(hass, AUTOMATIONS, items)
            await config_writing.async_write(
                hass, SCRIPTS, {f"item_{at}": item for at, item in enumerate(items)}
            )
            await _hold(hass, AUTOMATIONS)
            await _hold(hass, SCRIPTS)


def _made_up_text(chance: random.Random) -> str:
    """Return text with a bit of everything in it."""
    if chance.random() < 0.5:  # noqa: PLR2004
        return chance.choice(AWKWARD)
    return "".join(chance.choices(PIECES, k=chance.randrange(1, 12)))


def _made_up(chance: random.Random, depth: int = 3) -> Any:
    """Return a value a configuration can hold."""
    if depth and chance.random() < 0.6:  # noqa: PLR2004
        parts = [_made_up(chance, depth - 1) for _ in range(chance.randrange(4))]
        if chance.random() < 0.5:  # noqa: PLR2004
            return parts
        return {_made_up_text(chance) + str(at): part for at, part in enumerate(parts)}
    return chance.choice(
        [_made_up_text(chance), None, True, False, 0, 1, -1.5, float("inf")]
    )


def _made_up_item(chance: random.Random, key: str) -> dict[str, Any]:
    """Return something to store under a key."""
    if chance.random() < 0.1:  # noqa: PLR2004
        return {"id": key}
    return {"id": key, "alias": _made_up_text(chance), "actions": _made_up(chance)}


def _made_up_name(chance: random.Random) -> str:
    """Return a name that a dump has room for on one line."""
    while True:
        name = _made_up_text(chance) + "_"
        if len(name.splitlines()) == 1 and len(name) < 100:  # noqa: PLR2004
            return name


@pytest.mark.parametrize("long_names", [False, True])
@pytest.mark.parametrize("seed", range(20))
async def test_made_up_homes(
    hass: HomeAssistant, seed: int, *, long_names: bool
) -> None:
    """Change, add, repeat, move and take out items, in Spook and by hand."""
    chance = random.Random(seed)  # noqa: S311
    keys = iter(range(1, 1000))
    names: dict[str, str] = {}

    def new_item() -> dict[str, Any]:
        """Return an item, and make up what it is called as a script."""
        key = str(next(keys))
        names[key] = (_made_up_text if long_names else _made_up_name)(chance) + key
        return _made_up_item(chance, key)

    async def write(items: list[dict[str, Any]]) -> None:
        """Write them as automations and as scripts, and hold both."""
        scripts = {
            names[item["id"]]: {key: item[key] for key in item if key != "id"}
            for item in items
        }
        await config_writing.async_write(hass, AUTOMATIONS, items)
        await config_writing.async_write(hass, SCRIPTS, scripts)
        await _hold(hass, AUTOMATIONS)
        await _hold(hass, SCRIPTS)

    await write([new_item() for _ in range(5)])
    for _ in range(20):
        items = list(await _read(hass, AUTOMATIONS))
        match chance.randrange(12):
            case 0 | 1 | 2:
                items.append(new_item())
            case 3 | 4 | 5 if items:
                at = chance.randrange(len(items))
                items[at] = _made_up_item(chance, items[at]["id"])
            case 6 | 7 if items:
                items.pop(chance.randrange(len(items)))
            case 8 if items:
                # The same object twice: the dump gives it an anchor.
                items.append(chance.choice(items))
            case 9 if items:
                # One with the same text, without an anchor.
                items.append(deepcopy(chance.choice(items)))
            case 10:
                chance.shuffle(items)
            case _:
                # By hand, in a layout that is not the one of Home Assistant.
                _path(hass, AUTOMATIONS).write_text(
                    f"# Mine\n{indent(dump(items), '  ')}# The end\n",
                    encoding="utf-8",
                )
                await _hold(hass, AUTOMATIONS)
                continue

        await write(items)


@pytest.mark.parametrize("seed", range(10))
def test_a_dump_has_every_item_at_the_start_of_a_line(seed: int) -> None:
    """As many starts as items means that each start is an item.

    A name that takes two lines gives more of them, and so does a strange line
    end in a text. Never fewer: that could hide one that is too many.
    """
    chance = random.Random(seed)  # noqa: S311
    exact = 0
    for _ in range(60):
        values = [_made_up(chance) for _ in range(5)]
        # pylint: disable-next=protected-access
        texts = config_writing._LIST_ITEM.split(dump(values))[1:]  # noqa: SLF001
        read = [config_writing.parse_yaml(text) for text in texts]
        assert repr(read) == repr([[item] for item in _parsed(values)])

        name = chance.choice([_made_up_name, _made_up_text])
        named = {name(chance) + str(at): value for at, value in enumerate(values)}
        # pylint: disable-next=protected-access
        texts = config_writing._MAPPING_ITEM.split(dump(named))[1:]  # noqa: SLF001
        assert len(texts) >= len(named)
        if len(texts) == len(named):
            exact += 1
            read = [config_writing.parse_yaml(text) for text in texts]
            assert repr(read) == repr([{k: v} for k, v in _parsed(named).items()])
    assert exact


@pytest.mark.parametrize(
    ("kind", "text"),
    [
        (AUTOMATIONS, '# Mine\n- id: "1"\n  alias: One\n# Two\n- id: "2"\n'),
        (AUTOMATIONS, '-\n  id: "1"\n- {id: "2", alias: Two}\n'),
        (AUTOMATIONS, '  - id: "1"\n  - id: "2"\n'),
        (AUTOMATIONS, '[{id: "1"},\n{id: "2"}]\n'),
        (AUTOMATIONS, "\ufeff- id: '1'\n- id: '2'\n- id: '3'\n  alias: \"a\n- b\"\n"),
        (AUTOMATIONS, '- id: "1"\n  alias: "a\n- id: b"\n- id: "2"\n'),
        (AUTOMATIONS, '- &one\n  id: "1"\n- <<: *one\n  id: "2"\n'),
        (AUTOMATIONS, '- id: "1"\n  a: &id001 [1]\n- id: "2"\n  a: *id001\n'),
        (AUTOMATIONS, '- id: "2"\n- id: "2"\n- null\n- id: "1"\n'),
        (AUTOMATIONS, '- id: "1"\n  text: |+\n    a\n\n- id: "2"\n  text: |+\n    a\n'),
        (AUTOMATIONS, "- id: '1'\x85- id: '2'\n- id: '3'\n- alias: \"a\n- b\"\n"),
        (AUTOMATIONS, '--- # Mine\n- id: "1"\n- id: "2"\n...\n'),
        (SCRIPTS, "# Mine\none:\n  alias: One\n# Two\ntwo:\n  alias: Two\n"),
        (SCRIPTS, "one:\n- 1\n- 2\ntwo: {alias: Two}\n"),
        (SCRIPTS, "{one: {alias: One}, two: {},\nthree: {},\nfour: {}\n}\n"),
        (SCRIPTS, "one: {alias: One}\none: {alias: Again}\n# Two\ntwo: {}\n"),
        (SCRIPTS, "one:\n  alias: One\n<<: {two: {}, three: {}}\nthree: {}\n"),
        (SCRIPTS, "? one\n: alias: One\n? two\n: alias: Two\n"),
        (SCRIPTS, "on: {alias: One}\n1: {alias: Two}\n'1': {alias: Three}\n"),
        (SCENES, '- id: "1"\n  name: One\n  entities: {light.a: on}\n- id: "2"\n'),
    ],
)
async def test_after_a_file_written_by_hand(
    hass: HomeAssistant, kind: config_writing.Kind, text: str
) -> None:
    """However the file was written, a save after it is read back whole."""
    _path(hass, kind).write_text(text, encoding="utf-8")
    await _hold(hass, kind)

    current = await _read(hass, kind)
    for more in ("new", "newer"):
        added = {"id": more, "alias": "3,"}
        current = (
            [*current, added] if isinstance(current, list) else {**current, more: added}
        )
        await config_writing.async_write(hass, kind, current)
        await _hold(hass, kind)
        current = await _read(hass, kind)


@pytest.mark.parametrize(
    ("kind", "text", "keys", "saves"),
    [
        (
            SCRIPTS,
            "one:\n  sequence: []\n? <<\n: {two: {}, three: {}}\n",
            {"one", "two", "three"},
            ("new", "one", "new"),
        ),
        (
            AUTOMATIONS,
            '  - id: a\n    alias: "test\n- id: b\n- id: c"\n    actions: []\n  - id: b\n',
            {"a", "b"},
            ("a", "a", "new"),
        ),
    ],
)
async def test_a_second_save_keeps_every_item(
    hass: HomeAssistant,
    kind: config_writing.Kind,
    text: str,
    keys: set[str],
    saves: tuple[str, ...],
) -> None:
    """As many items as lines that look like the start of one, but not those."""
    _path(hass, kind).write_text(text, encoding="utf-8")
    for save, key in enumerate(saves):
        others = _by_key(_whole_file(hass, kind))
        others.pop(key, None)
        await _save(hass, kind, key, {"alias": f"Save {save}"})
        await _hold(hass, kind)

        on_disk = _by_key(_whole_file(hass, kind))
        assert on_disk.pop(key)["alias"] == f"Save {save}"
        assert on_disk == others
    assert set(_by_key(_whole_file(hass, kind))) == keys | {"new"}


def _by_key(items: Any) -> dict[str, Any]:
    """Return automations by their ID. Scripts have a name already."""
    if isinstance(items, dict):
        return dict(items)
    return {item["id"]: item for item in items}


def _home(count: int) -> list[dict[str, Any]]:
    """Return a few automations."""
    return [
        {"id": str(at), "alias": f"Automation {at}", "triggers": [], "actions": []}
        for at in range(count)
    ]


async def _write_home(hass: HomeAssistant, count: int) -> None:
    """Have Spook write a home, and know that it did."""
    _path(hass, AUTOMATIONS).write_text("# Empty\n", encoding="utf-8")
    await _read(hass, AUTOMATIONS)
    await config_writing.async_write(hass, AUTOMATIONS, _home(count))
    await _read(hass, AUTOMATIONS)


@pytest.mark.parametrize("count", [3, 300])
async def test_a_save_parses_only_what_was_saved(
    hass: HomeAssistant, parse: MagicMock, count: int
) -> None:
    """A save in a big file parses as much as one in a small file."""
    await _write_home(hass, count)
    parse.reset_mock()
    with patch_core_reader() as load:
        await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})
        await _read(hass, AUTOMATIONS)
        await _read(hass, AUTOMATIONS)
    load.assert_not_called()
    parse.assert_called_once_with("- id: '1'\n  alias: New name\n")
    await _hold(hass, AUTOMATIONS)


async def test_the_first_save_in_a_file_written_by_hand(
    hass: HomeAssistant, parse: MagicMock
) -> None:
    """Its text does not say what an item is, so the file is parsed whole."""
    by_hand = "# Mine\n" + yaml.safe_dump(_home(3), default_flow_style=True, width=1000)
    # The second one looks like what Spook wrote. It still is not.
    for text in (by_hand, dump(_home(4))):
        _path(hass, AUTOMATIONS).write_text(text, encoding="utf-8")
        parse.reset_mock()
        await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})
        await _hold(hass, AUTOMATIONS)
        # Before the save and after it.
        assert [type(call.args[0]) for call in parse.mock_calls] == [StringIO] * 2

        parse.reset_mock()
        await _save(hass, AUTOMATIONS, "1", {"alias": "Newer name"})
        await _hold(hass, AUTOMATIONS)
        parse.assert_called_once_with("- id: '1'\n  alias: Newer name\n")


async def test_no_garbage_collection_while_it_parses(hass: HomeAssistant) -> None:
    """It holds up all of Home Assistant. It is back on, also after an error."""
    parse_yaml = config_writing.parse_yaml
    was_on: list[bool] = []

    def parse(content: Any) -> Any:
        was_on.append(gc.isenabled())
        return parse_yaml(content)

    path = _path(hass, AUTOMATIONS)
    path.write_text(dump(_home(3)), encoding="utf-8")
    with patch.object(config_writing, "parse_yaml", parse):
        await asyncio.gather(_read(hass, AUTOMATIONS), _read(hass, SCRIPTS))
        assert gc.isenabled()

        path.write_text("- id: [", encoding="utf-8")
        with pytest.raises(config_writing.ConfigStorageError):
            await _read(hass, AUTOMATIONS)
        assert gc.isenabled()
    assert was_on == [False, False]


async def test_taking_one_out_parses_nothing(
    hass: HomeAssistant, parse: MagicMock
) -> None:
    """What is left was all there already."""
    await _write_home(hass, 3)
    current = await config_writing.async_current_to_change(hass, AUTOMATIONS)
    parse.reset_mock()
    config_writing.remove(hass, AUTOMATIONS, current, "1")
    await config_writing.async_write(hass, AUTOMATIONS, current)
    await _hold(hass, AUTOMATIONS)
    parse.assert_not_called()


@pytest.mark.parametrize(
    "name",
    [
        "long" * 40,
        "two\nlines",
        "- id: a",
        "<<",
        "null",
        "\N{EM SPACE}space",
        "\N{LINE SEPARATOR}",
    ],
)
async def test_a_name_that_needs_care(hass: HomeAssistant, name: str) -> None:
    """A script gets it in a file that Spook wrote, and is then the only one."""
    long = "a name that is long " * 10
    other, named = {"alias": "Other"}, {"alias": "Named"}
    _path(hass, SCRIPTS).write_text("# Empty\n", encoding="utf-8")
    await _read(hass, SCRIPTS)

    for scripts in (
        {"other": other},
        {"other": other, name: named},
        {"other": named, name: named},
        {name: named},
        {name: named, long: other},
        {name: other, long: other},
        {},
        {name: other},
    ):
        await config_writing.async_write(hass, SCRIPTS, scripts)
        await _hold(hass, SCRIPTS)
        assert await _read(hass, SCRIPTS) == scripts


async def test_values_yaml_makes_something_else_of(hass: HomeAssistant) -> None:
    """What was saved is read back, and not remembered the way it went in."""
    text = f"{'word ' * 20}x: null\nmore"
    config = {"alias": "One", "pair": (1, 2), "text": text}
    await config_writing.async_write(hass, SCRIPTS, {"other": {"alias": "Other"}})
    await _read(hass, SCRIPTS)
    await _save(hass, SCRIPTS, "one", config)

    saved = (await _read(hass, SCRIPTS))["one"]
    assert saved["pair"] == [1, 2]
    await _hold(hass, SCRIPTS)


async def test_a_save_by_another_program(hass: HomeAssistant) -> None:
    """Whatever Spook wrote, the file on disk is what counts."""
    path = _path(hass, AUTOMATIONS)
    await config_writing.async_write(hass, AUTOMATIONS, _home(3))
    await _hold(hass, AUTOMATIONS)

    # Before a save.
    _change(path, "Automation 2", "Their name")
    await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})

    # Right after it, before anyone read the file again. As long as before.
    _change(path, "Their name", "Mine again")
    await _hold(hass, AUTOMATIONS)
    names = [item["alias"] for item in await _read(hass, AUTOMATIONS)]
    assert names == ["Automation 0", "New name", "Mine again"]


async def test_a_save_by_another_program_in_between(hass: HomeAssistant) -> None:
    """What changed since it was looked up is not saved over."""
    await config_writing.async_write(hass, AUTOMATIONS, _home(3))
    before = config_writing.stored(
        hass, AUTOMATIONS, await _read(hass, AUTOMATIONS), "1"
    )
    path = _path(hass, AUTOMATIONS)
    theirs = path.read_text(encoding="utf-8").replace("Automation 1", "Their name")
    path.write_text(theirs, encoding="utf-8")

    save = config_writing.Save(AUTOMATIONS, "1", before, {"alias": "New name"})
    with pytest.raises(config_writing.ConfigConflictError):
        await config_writing.async_commit(hass, save)
    assert path.read_text(encoding="utf-8") == theirs
    await _hold(hass, AUTOMATIONS)


async def test_a_tag_is_read_afresh_after_a_save(
    hass: HomeAssistant, parse: MagicMock
) -> None:
    """A file with a tag stays with Home Assistant, before and after."""
    path = _path(hass, AUTOMATIONS)
    await config_writing.async_write(hass, AUTOMATIONS, _home(2))
    await _read(hass, AUTOMATIONS)
    parse.reset_mock()

    path.with_name("other.yaml").write_text("Other name", encoding="utf-8")
    _change(path, "Automation 0", "!include other.yaml")
    assert (await _read(hass, AUTOMATIONS))[0]["alias"] == "Other name"
    parse.assert_not_called()

    # The dump writes what the tag stood for, like the editor always did.
    await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})
    await _hold(hass, AUTOMATIONS)
    assert "!include" not in path.read_text(encoding="utf-8")


async def test_a_file_too_large_to_keep(
    hass: HomeAssistant, parse: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It is read by Home Assistant, and nothing of it stays in memory."""
    monkeypatch.setattr(config_writing, "_MAX_SNAPSHOT_CHARACTERS", 200)
    await config_writing.async_write(hass, AUTOMATIONS, _home(20))
    await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})
    await _hold(hass, AUTOMATIONS)
    parse.assert_not_called()

    # pylint: disable-next=protected-access
    snapshot = hass.data[config_writing._SNAPSHOTS][AUTOMATIONS]  # noqa: SLF001
    assert (snapshot.source, snapshot.parsed, snapshot.written) == (None, None, None)

    # Once it grew too large by a save, it goes too.
    await config_writing.async_write(hass, AUTOMATIONS, _home(1))
    await _hold(hass, AUTOMATIONS)
    await config_writing.async_write(hass, AUTOMATIONS, _home(20))
    assert snapshot.written is not None
    await _hold(hass, AUTOMATIONS)
    assert (snapshot.source, snapshot.parsed, snapshot.written) == (None, None, None)


@pytest.mark.parametrize("without_id", [False, True])
async def test_a_write_that_fails(hass: HomeAssistant, *, without_id: bool) -> None:
    """The file is as it was, and so is what Spook says it holds.

    The view gives an ID to every automation without one, in the list it is
    handed. That list is not the one everybody reads.
    """
    home = _home(3)
    if without_id:
        del home[0]["id"]
    text = dump(home)
    _path(hass, AUTOMATIONS).write_text(text, encoding="utf-8")
    await _read(hass, AUTOMATIONS)
    save = config_writing.Save(AUTOMATIONS, "2", home[2], {"alias": "New name"})
    with (
        patch.object(
            config_writing, "write_utf8_file_atomic", side_effect=OSError("disk full")
        ),
        patch.object(config_writing, "stored", return_value=home[2]),
        pytest.raises(config_writing.ConfigStorageError, match="disk full"),
    ):
        await config_writing.async_commit(hass, save)

    assert _path(hass, AUTOMATIONS).read_text(encoding="utf-8") == text
    await _hold(hass, AUTOMATIONS)


async def test_saves_right_after_each_other(hass: HomeAssistant) -> None:
    """Each builds on the one before, for every kind, with readers in between."""
    await config_writing.async_write(hass, AUTOMATIONS, _home(5))
    await config_writing.async_write(hass, SCRIPTS, {"1": {"alias": "Script"}})
    await config_writing.async_write(hass, SCENES, [{"id": "1", "name": "Scene"}])
    home = await _read(hass, AUTOMATIONS)

    await asyncio.gather(
        *(
            config_writing.async_commit(
                hass,
                config_writing.Save(AUTOMATIONS, str(at), home[at], {"alias": "New"}),
            )
            for at in range(5)
        ),
        *(_read(hass, AUTOMATIONS) for _ in range(5)),
        _save(hass, SCRIPTS, "1", {"alias": "New script"}),
        _save(hass, SCENES, "1", {"name": "New scene"}),
    )

    for kind in (AUTOMATIONS, SCRIPTS, SCENES):
        await _hold(hass, kind)
    assert {item["alias"] for item in _whole_file(hass, AUTOMATIONS)} == {"New"}
    assert _whole_file(hass, SCRIPTS) == {"1": {"alias": "New script"}}
    assert _whole_file(hass, SCENES) == [{"id": "1", "name": "New scene"}]


async def test_reading_while_a_save_writes(hass: HomeAssistant) -> None:
    """A reader who had the old file in hand keeps the old one, whole."""
    await config_writing.async_write(hass, AUTOMATIONS, _home(3))
    before = await _read(hass, AUTOMATIONS)
    as_it_was = repr(before)
    await _save(hass, AUTOMATIONS, "1", {"alias": "New name"})
    await _hold(hass, AUTOMATIONS)
    assert repr(before) == as_it_was
