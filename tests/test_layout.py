"""Tests for where Spook's files go.

Home Assistant loads a fixed set of files from the root of an integration.
Everything else of Spook lives in a package named after what it is about,
and its tests mirror that: `custom_components/spook/<package>/<module>.py`
is tested in `tests/<package>/test_<module>.py`.

Spook used to keep everything flat in its root. That moved into packages;
`tests/layout_baseline.txt` lists the older tests under `ectoplasms/` and the
other folders that do not mirror a module yet. That list only shrinks: a
line for something that is fine now fails too.
"""

from __future__ import annotations

import ast
import importlib.util
from functools import cache
from pathlib import Path
import sys
from typing import TYPE_CHECKING, Final

from homeassistant.const import Platform
from homeassistant.loader import BASE_PRELOAD_PLATFORMS

if TYPE_CHECKING:
    from types import ModuleType

ROOT: Final = Path(__file__).parents[1]
SPOOK: Final = ROOT / "custom_components" / "spook"
TESTS: Final = ROOT / "tests"
BASELINE: Final = TESTS / "layout_baseline.txt"

# What Home Assistant loads from the root by its name, and the few files
# every integration keeps there.
PLATFORM_FILES: Final = frozenset(
    {
        "binary_sensor.py",
        "button.py",
        "condition.py",
        "config_flow.py",
        "diagnostics.py",
        "event.py",
        "number.py",
        "repairs.py",
        "select.py",
        "sensor.py",
        "switch.py",
        "system_health.py",
        "time.py",
        "trigger.py",
        "update.py",
    }
)
ROOT_FILES: Final = PLATFORM_FILES | {
    "__init__.py",
    "conditions.yaml",
    "const.py",
    "entity.py",
    "icons.json",
    "manifest.json",
    "services.py",
    "services.yaml",
    "triggers.yaml",
}

# Folders Spook finds by their name, and data that stays where it is.
DATA_FOLDERS: Final = frozenset(
    {
        "brand",
        "discovery",
        "dry_run",
        "ectoplasms",
        "guides",
        "happiness",
        "icon_sets",
        "ideas",
        "integrations",
        "static",
        "themes",
        "translations",
    }
)

# The packages, by what they are about.
PACKAGES: Final = frozenset(
    {
        "ai",
        "assist",
        "base",
        "controls",
        "dashboards",
        "energy_dashboard",
        "frontend",
        "house",
        "icons",
        "ideas",
        "issues",
        "llm_tools",
        "recorder_database",
        "references",
        "runs",
        "search",
        "system",
        "templates",
        "ui_helpers",
        "usage",
        "writing",
        "xray",
    }
)

# Home Assistant imports a module *or folder* of an integration that has the
# name of an integration platform (`Integration.platforms_exists`). These
# are processed by name, besides the entity platforms and those Home
# Assistant loads up front.
OTHER_PLATFORMS: Final = frozenset(
    {
        "analytics",
        "application_credentials",
        "cast",
        "device_action",
        "device_condition",
        "device_trigger",
        "llm",
        "onboarding",
        "reproduce_state",
        "significant_change",
    }
)

# Tests about Spook as a whole, not about one module of it.
CROSS_CUTTING: Final = frozenset(
    {
        "test_action_references.py",
        "test_brand.py",
        "test_check_guide_links.py",
        "test_dispatcher_listeners.py",
        "test_documentation_index.py",
        "test_documentation_markup.py",
        "test_documentation_translations.py",
        "test_e2e_repairs.py",
        "test_ectoplasm_discovery.py",
        "test_editor_catalog.py",
        "test_editor_catalog_fields.py",
        "test_editor_package.py",
        "test_editor_preview.py",
        "test_editor_publish.py",
        "test_entity_id_changes.py",
        "test_exception_translations.py",
        "test_field_visibility.py",
        "test_ha_dev.py",
        "test_home_assistant_pins.py",
        "test_helper_documentation.py",
        "test_icon_sets.py",
        "test_icons.py",
        "test_layout.py",
        "test_logging_format.py",
        "test_package_namespaces.py",
        "test_reader_differential.py",
        "test_retired_names.py",
        "test_setup.py",
        "test_setup_isolation.py",
        "test_skill.py",
        "test_split_devices_premise.py",
        "test_translations.py",
    }
)


def _baseline(kind: str) -> set[str]:
    """Return the lines of one kind of the baseline, without their kind."""
    prefix = f"{kind}: "
    return {
        line.removeprefix(prefix)
        for line in BASELINE.read_text(encoding="utf-8").splitlines()
        if line.startswith(prefix)
    }


def _root_entries() -> set[str]:
    """Return the names in Spook's root, without what Python leaves there.

    Git leaves a folder that moved behind when Python's ignored
    `__pycache__` is in it. With nothing else in it, it is not there.
    """
    return {
        path.name
        for path in SPOOK.iterdir()
        if path.name != "__pycache__" and not (path.is_dir() and _only_caches_in(path))
    }


def _only_caches_in(folder: Path) -> bool:
    """Return if a folder holds nothing but what Python leaves behind."""
    return all(
        "__pycache__" in path.relative_to(folder).parts or path.is_dir()
        for path in folder.rglob("*")
    )


def _misplaced_root_entries() -> set[str]:
    """Return what sits in the root that does not belong there."""
    return _root_entries() - ROOT_FILES - DATA_FOLDERS - PACKAGES


def _covers(name: str, modules: set[str], moved_away: set[str]) -> bool:
    """Return if a test's name is that of a module, or of a part of one.

    The longest name wins, including those of modules that moved away:
    `test_entity_filtering.py` is not a test of `entity.py` once
    `entity_filtering.py` moved into a package.
    """
    matches = [
        module
        for module in modules | moved_away
        if name == module or name.startswith(f"{module}_")
    ]
    return bool(matches) and max(matches, key=len) in modules


@cache
def _move_modules() -> ModuleType:
    """Return `script/move_modules.py`, loaded the way it is run."""
    spec = importlib.util.spec_from_file_location(
        "spook_move_modules", ROOT / "script" / "move_modules.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Its dataclasses look themselves up there while they are made.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _moved_away(folder: Path) -> set[str]:
    """Return the names of the modules and folders that moved out of a folder."""
    dotted = ".".join(folder.relative_to(ROOT).parts)
    moves = _move_modules()
    return {
        name
        for old in [*moves.MOVES, *moves.FOLDERS]
        for parent, _, name in [old.rpartition(".")]
        if parent == dotted
    }


def _modules_in(folder: Path) -> set[str]:
    """Return the modules and packages in a source folder, by name."""
    if not folder.is_dir():
        return set()
    modules = {
        path.stem
        for path in folder.iterdir()
        if path.suffix == ".py" and path.name != "__init__.py"
    }
    modules |= {
        path.name for path in folder.iterdir() if (path / "__init__.py").is_file()
    }
    # `test_<package>.py` tests the package's own `__init__.py`.
    if (folder / "__init__.py").is_file():
        modules.add(folder.name)
    return modules


def _unmirrored_tests() -> set[str]:
    """Return the tests without a module of theirs where they sit."""
    unmirrored = set()
    for test in TESTS.rglob("test_*.py"):
        relative = test.relative_to(TESTS)
        name = test.stem.removeprefix("test_")
        if len(relative.parts) == 1:
            if relative.name in CROSS_CUTTING:
                continue
            folder = SPOOK
            modules = {path.stem for path in SPOOK.glob("*.py")} - {"__init__"}
        else:
            folder = SPOOK.joinpath(*relative.parent.parts)
            modules = _modules_in(folder)
        if not _covers(name, modules, _moved_away(folder)):
            unmirrored.add(relative.as_posix())
    return unmirrored


def test_the_root_holds_only_what_belongs_there() -> None:
    """Test a new file or folder in Spook's root goes into a package."""
    unexpected = _misplaced_root_entries() - _baseline("root")
    assert not unexpected, (
        f"{sorted(unexpected)} do not belong in custom_components/spook/. Put a "
        "module in the package of what it is about; see tests/test_layout.py."
    )


def test_no_package_takes_the_name_of_a_platform() -> None:
    """Test Home Assistant never mistakes a package of Spook for a platform.

    A folder named `llm` is Spook's `llm` platform to Home Assistant, which
    then calls into it.
    """
    platforms = (
        {platform.value for platform in Platform}
        | set(BASE_PRELOAD_PLATFORMS)
        | OTHER_PLATFORMS
    )
    taken = {
        name
        for name in _root_entries() - PLATFORM_FILES
        if name.removesuffix(".py") in platforms
    }
    assert not taken, f"{sorted(taken)} take the name of a platform"


def test_no_package_shares_its_name_with_a_module() -> None:
    """Test a module that becomes a package of its own name moves in one go.

    Python imports the package `xray/` over the module `xray.py` next to
    it, and everything the module holds is gone.
    """
    shared = sorted(
        str(module.relative_to(SPOOK))
        for module in SPOOK.rglob("*.py")
        if "__pycache__" not in module.parts
        and (module.with_suffix("") / "__init__.py").is_file()
    )
    assert not shared, f"{shared} sit next to a package of the same name"


def test_a_package_has_nothing_but_a_docstring_in_its_init() -> None:
    """Test a package's `__init__.py` imports nothing.

    What a package imports on import changes the order everything else
    imports in, and invites cycles. Import the module you need.
    """
    busy = []
    for package in sorted(PACKAGES & _root_entries() - _baseline("package")):
        init = SPOOK / package / "__init__.py"
        if not init.is_file():
            busy.append(f"{package} has no __init__.py")
            continue
        body = ast.parse(init.read_text(encoding="utf-8")).body
        if not (
            len(body) == 1
            and isinstance(body[0], ast.Expr)
            and isinstance(body[0].value, ast.Constant)
            and isinstance(body[0].value.value, str)
        ):
            busy.append(f"{package}/__init__.py holds more than a docstring")
    assert not busy


def test_the_tests_mirror_the_source() -> None:
    """Test every test sits where the module it tests sits.

    `custom_components/spook/<package>/<module>.py` is tested in
    `tests/<package>/test_<module>.py`, or `test_<module>_<part>.py` for a
    part of it. A test of a root module sits in `tests/`. Tests about Spook
    as a whole are in `CROSS_CUTTING`.
    """
    unmirrored = _unmirrored_tests() - _baseline("test")
    assert not unmirrored, (
        f"{sorted(unmirrored)} test no module of theirs; move them next to the "
        "tests of the module they test"
    )


def test_the_baseline_only_lists_what_is_still_to_move() -> None:
    """Test the baseline loses a line once what it lists is in its place."""
    stale = (
        {f"root: {name}" for name in _baseline("root") - _misplaced_root_entries()}
        | {f"test: {test}" for test in _baseline("test") - _unmirrored_tests()}
        | {
            f"package: {package}"
            for package in _baseline("package")
            if (SPOOK / package / "__init__.py").is_file()
        }
    )
    assert not stale, f"Remove {sorted(stale)} from tests/layout_baseline.txt"


def test_nothing_names_a_moved_module_by_its_old_name() -> None:
    """Test a reference to a module that moved was moved along.

    A branch that rebased over a move fixes its own with
    `uv run python script/move_modules.py rewrite`.
    """
    assert _move_modules().check() == []
