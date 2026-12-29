"""Edit a stored automation without replacing concurrent changes."""

from __future__ import annotations

import asyncio
from dataclasses import replace
import json
from pathlib import Path
import threading
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch

import pytest
from pytest_homeassistant.common import async_fire_time_changed, async_mock_service

from homeassistant.config import async_hass_config_yaml
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml

from custom_components.spook.writing import managed_editor, config_writing

from .core_reader import patch_core_reader

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    """Use an isolated editor file and a hand-written package."""
    (tmp_path / "configuration.yaml").write_text("""
homeassistant:
  packages:
    hallway: !include hallway.yaml
automation: !include automations.yaml
""")
    (tmp_path / "hallway.yaml").write_text("""
automation:
  - id: hallway_light
    alias: Hallway light
    triggers: []
    actions: []
""")
    (tmp_path / "automations.yaml").write_text("[]")
    return str(tmp_path)


async def _setup(hass: HomeAssistant) -> None:
    """Load both automation sources into Home Assistant."""
    config = await async_hass_config_yaml(hass)
    for domain in ("homeassistant", "automation"):
        assert await async_setup_component(hass, domain, config)
    await hass.async_block_till_done()


def _stored(hass: HomeAssistant, key: str) -> dict[str, Any]:
    """Read independently of the editor API."""
    return next(item for item in _file(hass, "automations.yaml") if item["id"] == key)


def _text(hass: HomeAssistant, name: str) -> str:
    """Return one of the files in the configuration folder, as written."""
    return Path(hass.config.path(name)).read_text(encoding="utf-8")


def _write(hass: HomeAssistant, name: str, contents: str) -> None:
    """Write one of the files in the configuration folder, the way a person does."""
    Path(hass.config.path(name)).write_text(contents, encoding="utf-8")


def _file(hass: HomeAssistant, name: str) -> Any:
    """Return what one of the editor's files holds now."""
    return load_yaml(hass.config.path(name))


async def _save(
    hass: HomeAssistant, document: managed_editor.Document
) -> managed_editor.SaveResult:
    """Save a changed draft of an automation, with an administrator asking."""
    return await managed_editor.AUTOMATIONS.async_save(
        hass,
        document.key,
        document.revision,
        document.config,
        Context(),
        check_access=Mock(),
    )


@pytest.fixture(name="hallway")
async def hallway_document(hass: HomeAssistant) -> managed_editor.Document:
    """Open the hallway automation the Home Assistant editor owns."""
    _write(
        hass,
        "automations.yaml",
        """
- id: "1700000000000"
  alias: Wake up
  triggers: []
  actions: []
- id: "1700000000004"
  alias: Hallway motion
  triggers:
    - trigger: state
      entity_id: light.kitchen
      to: "on"
  actions:
    - action: light.turn_on
      target:
        entity_id: light.kitchen
      data:
        brightness_pct: 100
""",
    )
    await _setup(hass)
    return await managed_editor.AUTOMATIONS.async_open(
        hass, "automation.hallway_motion"
    )


async def test_read_snapshot(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """Concurrent readers share a parse, but each gets an independent draft."""
    editor = managed_editor.AUTOMATIONS
    name = "automations.yaml"
    entity_id = "automation.hallway_motion"
    hallway.config["actions"].clear()
    text = _text(hass, name)
    brightness = 99
    _write(hass, name, text.replace("100", " 99") + "# Hello! {{ a != b }}\n")
    with patch.object(
        config_writing, "parse_yaml", wraps=config_writing.parse_yaml
    ) as parse:
        opened, files = await asyncio.gather(
            editor.async_open(hass, entity_id), editor.async_files(hass)
        )
        assert opened.config["actions"][0]["data"]["brightness_pct"] == brightness
        opened.config["actions"].clear()
        assert files[entity_id][1]["actions"][0]["data"]["brightness_pct"] == brightness
        reopened = await editor.async_open(hass, entity_id)
        assert reopened.config["actions"][0]["data"]["brightness_pct"] == brightness
        assert parse.call_count == 1
        _write(hass, name, "invalid: [")
        with pytest.raises(config_writing.ConfigStorageError):
            await editor.async_open(hass, entity_id)
        _write(hass, name, text)
        assert (await editor.async_open(hass, entity_id)).revision == hallway.revision


async def test_listing_shares_the_parse(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A list of names must not cost a copy of everything in the file."""
    editor = managed_editor.AUTOMATIONS
    first = await editor.async_files(hass)
    second = await editor.async_files(hass)
    for entity_id, (_, config) in first.items():
        assert second[entity_id][1] is config
    opened = await editor.async_open(hass, "automation.hallway_motion")
    assert opened.config == hallway.config
    shared = first["automation.hallway_motion"][1]
    assert opened.config["actions"] is not shared["actions"]


async def test_exclamations_are_no_tags(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A message with exclamations does not make every read parse the file again."""
    text = _text(hass, "automations.yaml").replace(
        "alias: Wake up", 'alias: "Wake up!!Now! {{ 1!=2 }}"'
    )
    _write(hass, "automations.yaml", text)
    with patch.object(
        config_writing, "parse_yaml", wraps=config_writing.parse_yaml
    ) as parse:
        for _ in range(2):
            opened = await managed_editor.AUTOMATIONS.async_open(
                hass, "automation.hallway_motion"
            )
            assert opened.revision == hallway.revision
    assert parse.call_count == 1


@pytest.mark.parametrize(
    "tagged",
    [
        "!include other.yaml",
        "alias: !secret name",
        "- !include other.yaml",
        "[!secret name]",
        "{!secret name: 1}",
        "{name: 1,!secret other: 2}",
        '{"name":!secret other}',
        "alias: !!str 1",
        "alias: !<tag:yaml.org,2002:str> 1",
        "%TAG !home! tag:yaml.org,2002:\n---\nalias: !home!str 1",
        "alias: &name !env_var OTHER",
        "\ufeff!include other.yaml",
    ],
)
async def test_tags_are_read_afresh(hass: HomeAssistant, tagged: str) -> None:
    """What a tag stands for can change without a change in the file."""
    _write(hass, "automations.yaml", tagged)
    with (
        patch.object(config_writing, "parse_yaml") as parse,
        patch.object(config_writing, "async_read", return_value=[]) as read,
    ):
        await managed_editor.AUTOMATIONS.async_files(hass)
    parse.assert_not_called()
    read.assert_awaited_once()


@pytest.mark.usefixtures("hallway")
async def test_snapshot_goes_when_nobody_asks(hass: HomeAssistant) -> None:
    """The file stays in memory for as long as somebody works with it."""
    editor = managed_editor.AUTOMATIONS
    entity_id = "automation.hallway_motion"
    config_writing.async_forget_snapshots(hass)

    with (
        patch.object(
            config_writing, "parse_yaml", wraps=config_writing.parse_yaml
        ) as parse,
        patch.object(hass.loop, "time", return_value=hass.loop.time()) as clock,
    ):
        await editor.async_open(hass, entity_id)

        # The second time is more than ten minutes after the first read, but
        # not after the last one.
        for _ in range(2):
            clock.return_value += 400
            async_fire_time_changed(hass)
            await editor.async_open(hass, entity_id)
        parse.assert_called_once()

        parse.reset_mock()
        clock.return_value += 601
        async_fire_time_changed(hass)
        await editor.async_open(hass, entity_id)
        parse.assert_called_once()


async def test_snapshot_goes_with_spook(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A read that ends after Spook is gone does not bring the file back."""
    editor = managed_editor.AUTOMATIONS
    entity_id = "automation.hallway_motion"
    parse_yaml = config_writing.parse_yaml
    parsing = asyncio.Event()
    gone = threading.Event()

    def parse_slowly(stream: Any) -> Any:
        hass.loop.call_soon_threadsafe(parsing.set)
        assert gone.wait(10)
        return parse_yaml(stream)

    config_writing.async_forget_snapshots(hass)
    with patch.object(config_writing, "parse_yaml", side_effect=parse_slowly) as parse:
        reading = asyncio.create_task(editor.async_open(hass, entity_id))
        await parsing.wait()
        config_writing.async_forget_snapshots(hass)
        gone.set()
        assert (await reading).revision == hallway.revision

        parse.reset_mock()
        await editor.async_open(hass, entity_id)
        parse.assert_called_once()


async def test_read_included_file(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """An unchanged include must reflect changes in its target."""
    name = "automations.yaml"
    text = _text(hass, name)
    _write(hass, name, "!include other.yaml")
    editor = managed_editor.AUTOMATIONS
    for value in (100, 99):
        _write(hass, "other.yaml", text.replace("100", str(value)))
        opened = await editor.async_open(hass, "automation.hallway_motion")
        assert opened.key == hallway.key
        assert opened.config["actions"][0]["data"]["brightness_pct"] == value


async def test_edit_hallway(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """Only the requested brightness changes. A reload does not run the actions."""
    calls = async_mock_service(hass, "light", "turn_on")
    before = _file(hass, "automations.yaml")
    assert hallway.key == "1700000000004"
    assert "id" not in hallway.config
    assert hallway.config["actions"][0]["data"] == {"brightness_pct": 100}
    hallway.config["actions"][0]["data"] = {"brightness_pct": 10}
    result = await _save(hass, hallway)
    await hass.async_block_till_done()
    assert result.loaded
    assert result.revision != hallway.revision
    assert not calls
    before[-1]["actions"][0]["data"] = {"brightness_pct": 10}
    assert _file(hass, "automations.yaml") == before
    reopened = await managed_editor.AUTOMATIONS.async_open(
        hass, "automation.hallway_motion"
    )
    assert reopened.key == hallway.key
    assert reopened.revision == result.revision
    assert reopened.config == hallway.config


@pytest.mark.parametrize("during_validation", [False, True])
async def test_edit_conflict(
    hass: HomeAssistant,
    hallway: managed_editor.Document,
    *,
    during_validation: bool,
) -> None:
    """A second editor wins before the save request or during validation."""
    changed = _text(hass, "automations.yaml").replace(
        "brightness_pct: 100", "brightness_pct: 50"
    )
    validate = config_writing.async_validate

    async def concurrent_edit(*args: Any) -> str | None:
        invalid = await validate(*args)
        _write(hass, "automations.yaml", changed)
        return invalid

    if not during_validation:
        _write(hass, "automations.yaml", changed)
    hallway.config["alias"] = "My draft"
    with (
        patch.object(config_writing, "async_validate", concurrent_edit),
        patch.object(config_writing, "async_write") as write,
        patch.object(config_writing, "async_reload") as reload_config,
        pytest.raises(config_writing.ConfigConflictError),
    ):
        await _save(hass, hallway)
    write.assert_not_called()
    reload_config.assert_not_called()
    assert _text(hass, "automations.yaml") == changed
    assert hallway.config["alias"] == "My draft"


async def test_edit_preserves_sibling(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A sibling or layout change does not invalidate this document."""
    _write(
        hass,
        "automations.yaml",
        _text(hass, "automations.yaml")
        .replace("Wake up", "Wake up early")
        .replace("Hallway motion", "'Hallway motion'"),
    )
    hallway.config["alias"] = "New name"
    result = await _save(hass, hallway)
    assert result.loaded
    assert _stored(hass, "1700000000000")["alias"] == "Wake up early"
    assert _stored(hass, hallway.key)["alias"] == "New name"


async def test_edit_refuses_package(hass: HomeAssistant) -> None:
    """The package has an automation ID but does not belong to the editor."""
    await _setup(hass)
    with pytest.raises(managed_editor.NotEditableError, match=r"hallway.yaml"):
        await managed_editor.AUTOMATIONS.async_open(hass, "automation.hallway_light")


@pytest.mark.parametrize("draft", [{"actions": [42]}, {"id": "different"}])
async def test_edit_invalid(
    hass: HomeAssistant,
    hallway: managed_editor.Document,
    draft: dict[str, Any],
) -> None:
    """Reject invalid configuration and identity changes before writing."""
    before = _text(hass, "automations.yaml")
    with pytest.raises(managed_editor.InvalidDraftError):
        await _save(hass, replace(hallway, config={**hallway.config, **draft}))
    assert _text(hass, "automations.yaml") == before


async def test_edit_reload_failed(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """After writing, a failed reload still returns the new revision."""
    hallway.config["alias"] = "New name"
    with patch.object(
        config_writing, "async_reload", side_effect=HomeAssistantError("Cannot load")
    ):
        result = await _save(hass, hallway)
    assert not result.loaded
    assert result.load_error == "Cannot load"
    reopened = await managed_editor.AUTOMATIONS.async_open(
        hass, "automation.hallway_motion"
    )
    assert reopened.revision == result.revision != hallway.revision
    assert reopened.config == hallway.config


async def test_edit_twice(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """The revision returned by a save works for the next save."""
    revision = hallway.revision
    for brightness in (10, 25):
        hallway.config["actions"][0]["data"] = {"brightness_pct": brightness}
        result = await _save(hass, replace(hallway, revision=revision))
        assert result.loaded
        assert result.revision != revision
        revision = result.revision


async def test_edit_parses_only_the_edit(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """Save, create and delete look at the file many times, and read it once."""
    editor = managed_editor.AUTOMATIONS
    hallway.config["alias"] = "First name"
    first = await _save(hass, hallway)

    hallway.config["alias"] = "New name"
    with (
        patch.object(
            config_writing, "parse_yaml", wraps=config_writing.parse_yaml
        ) as parse,
        patch_core_reader() as load,
    ):
        saved = await _save(hass, replace(hallway, revision=first.revision))
        assert saved.loaded
        created = await editor.async_create(
            hass,
            {"alias": "Another", "triggers": [], "actions": []},
            Context(),
            check_access=Mock(),
        )
        assert created.loaded
        deleted = await editor.async_delete(
            hass, created.key, created.revision, check_access=Mock()
        )
        assert deleted.loaded
    load.assert_not_called()

    # The one that was saved, and the one that was created.
    edit, addition = (call.args[0] for call in parse.mock_calls)
    assert "New name" in edit
    assert "Wake up" not in edit
    assert "Another" in addition
    assert "New name" not in addition
    aliases = [item["alias"] for item in _file(hass, "automations.yaml")]
    assert aliases == ["Wake up", "New name"]


async def test_edits_at_the_same_time(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """Of two drafts of one automation the first wins. Another one is not held up."""
    editor = managed_editor.AUTOMATIONS
    other = await editor.async_open(hass, "automation.wake_up")
    first, second, sibling = await asyncio.gather(
        _save(hass, replace(hallway, config={**hallway.config, "alias": "First"})),
        _save(hass, replace(hallway, config={**hallway.config, "alias": "Second"})),
        _save(hass, replace(other, config={**other.config, "alias": "Wake up early"})),
        return_exceptions=True,
    )
    assert isinstance(second, config_writing.ConfigConflictError)
    assert first.loaded
    assert sibling.loaded
    aliases = [item["alias"] for item in _file(hass, "automations.yaml")]
    assert aliases == ["Wake up early", "First"]


async def test_edit_changed_during_reload(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """Do not claim a later editor's version as the draft's successful reload."""

    async def concurrent_edit(*_args: Any, **_kwargs: Any) -> None:
        _write(
            hass,
            "automations.yaml",
            _text(hass, "automations.yaml").replace("New name", "Their name"),
        )

    hallway.config["alias"] = "New name"
    with patch.object(config_writing, "async_reload", concurrent_edit):
        result = await _save(hass, hallway)
    assert not result.loaded
    assert result.load_error == "The automation changed during reload."
    with pytest.raises(config_writing.ConfigConflictError):
        await _save(hass, replace(hallway, revision=result.revision))
    assert _stored(hass, hallway.key)["alias"] == "Their name"


async def test_edit_ambiguous_file(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A save must never overwrite two items."""
    before = _text(hass, "automations.yaml") + '- id: "1700000000004"\n'
    _write(hass, "automations.yaml", before)
    with pytest.raises(managed_editor.NotEditableError):
        await _save(hass, hallway)
    assert _text(hass, "automations.yaml") == before


async def test_index_of_quoted_and_unquoted_id(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """An ID with and without quotes is the same one, so neither opens."""
    before = _text(hass, "automations.yaml") + "- {id: 1700000000004, alias: Copy}\n"
    _write(hass, "automations.yaml", before)

    index = await managed_editor.AUTOMATIONS.async_index(hass)
    [(key, twins)] = index.twins.values()
    assert key == hallway.key
    assert [item["alias"] for item in twins] == [hallway.config["alias"], "Copy"]
    assert not index.twins.keys() & index.files.keys()


async def test_edit_next_to_one_without_id(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A save is possible, and must never silently repair another item."""
    pasted = {"alias": "No ID", "triggers": [], "actions": []}
    before = _text(hass, "automations.yaml") + "- " + json.dumps(pasted) + "\n"
    _write(hass, "automations.yaml", before)

    hallway.config["alias"] = "New name"
    assert (await _save(hass, hallway)).loaded

    assert _stored(hass, hallway.key)["alias"] == "New name"
    assert load_yaml(hass.config.path("automations.yaml"))[-1] == pasted


async def test_edit_write_failure(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A failed write leaves the file alone and never reloads."""
    before = _text(hass, "automations.yaml")
    with (
        patch.object(config_writing, "async_write", side_effect=OSError("disk full")),
        patch.object(config_writing, "async_reload") as reload_config,
        pytest.raises(config_writing.ConfigStorageError, match="disk full"),
    ):
        await _save(hass, hallway)
    reload_config.assert_not_called()
    assert _text(hass, "automations.yaml") == before


async def test_cancelled_while_it_writes(
    hass: HomeAssistant, hallway: managed_editor.Document
) -> None:
    """A save that is cancelled never lands over the one that comes after it."""
    second = replace(hallway, config={**hallway.config, "alias": "Second"})
    hallway.config["alias"] = "First"
    busy, release = threading.Event(), threading.Event()
    write = config_writing.write_utf8_file_atomic

    def slowly(*args: Any) -> None:
        """Hold up the first one, right before it writes."""
        if not busy.is_set():
            busy.set()
            release.wait(5)
        write(*args)

    with patch.object(config_writing, "write_utf8_file_atomic", slowly):
        first = hass.async_create_task(_save(hass, hallway))
        assert await asyncio.to_thread(busy.wait, 5)
        first.cancel()
        later = hass.async_create_task(_save(hass, second))
        await asyncio.sleep(0.1)
        assert not first.done()
        assert not later.done()

        release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        # What it read before is not there any more, so it does not go over it.
        with pytest.raises(config_writing.ConfigConflictError):
            await later
    assert _stored(hass, hallway.key)["alias"] == "First"


async def test_create_conflict_during_validation(hass: HomeAssistant) -> None:
    """A competing create wins even if its key has an empty value."""
    _write(hass, "scripts.yaml", "{}")
    changed = "hallway:\n"
    validate = config_writing.async_validate

    async def concurrent_create(*args: Any) -> str | None:
        invalid = await validate(*args)
        _write(hass, "scripts.yaml", changed)
        return invalid

    with (
        patch.object(config_writing, "async_validate", concurrent_create),
        patch.object(config_writing, "async_write") as write,
        patch.object(config_writing, "async_reload") as reload_config,
        pytest.raises(config_writing.ConfigConflictError),
    ):
        await managed_editor.SCRIPTS.async_create(
            hass, {"alias": "Hallway", "sequence": []}, Context(), check_access=Mock()
        )
    write.assert_not_called()
    reload_config.assert_not_called()
    assert _text(hass, "scripts.yaml") == changed


@pytest.mark.usefixtures("hallway")
@pytest.mark.parametrize("section", ["variables", "trigger_variables", "actions"])
async def test_variable_order_conflict(hass: HomeAssistant, section: str) -> None:
    """Changing variable evaluation order alone invalidates an open draft."""
    text = _text(hass, "automations.yaml")
    field = "actions:\n    - variables" if section == "actions" else section
    indent = "        " if section == "actions" else "    "
    first = f"{indent}first: 1\n"
    second = f'{indent}second: "{{{{ first }}}}"\n'
    before = text[: text.rindex("  actions:")] + f"  {field}:\n" + first + second
    if section != "actions":
        before += "  actions: []\n"
    _write(hass, "automations.yaml", before)
    opened = await managed_editor.AUTOMATIONS.async_open(
        hass, "automation.hallway_motion"
    )
    after = before.replace(first + second, second + first)
    _write(hass, "automations.yaml", after)
    with pytest.raises(config_writing.ConfigConflictError):
        await _save(hass, opened)
    assert _text(hass, "automations.yaml") == after


def test_nested_variable_order_and_safe_integers() -> None:
    """Nested variable order affects iteration and integers must round trip."""
    document = managed_editor.SCRIPTS.document
    first = {"a": 1, "b": 2}
    second = {"b": 2, "a": 1}
    assert (
        document("demo", {"variables": {"rooms": [first]}}).revision
        != document("demo", {"variables": {"rooms": [second]}}).revision
    )
    assert (
        document("demo", {"data": first}).revision
        == document("demo", {"data": second}).revision
    )
    for value in (2**53, -(2**53)):
        with pytest.raises(managed_editor.InvalidDraftError):
            document("demo", {"sequence": [{"data": {"number": value}}]})
    assert document("demo", {"value": 2**53 - 1}).revision


@pytest.mark.parametrize("key", [1, True, None])
def test_keys_that_are_not_text(key: object) -> None:
    """JSON would turn these keys into text, and a save would write that."""
    with pytest.raises(managed_editor.InvalidDraftError):
        managed_editor.SCRIPTS.document("demo", {"variables": {"days": {key: "x"}}})
