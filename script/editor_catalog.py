"""Extract a conservative YAML vocabulary from the locked Home Assistant source."""

from __future__ import annotations

import ast
from functools import cache
from importlib.metadata import distribution
import json
from pathlib import Path
import re
from typing import Any

from homeassistant import const, generated
from homeassistant.components.number.const import (
    DEVICE_CLASS_UNITS as NUMBER_UNITS,
    NumberDeviceClass,
)
from homeassistant.components.sensor.const import (
    DEVICE_CLASS_UNITS as SENSOR_UNITS,
    SensorDeviceClass,
    SensorStateClass,
)
from homeassistant.generated.currencies import ACTIVE_CURRENCIES
from homeassistant.generated.entity_platforms import EntityPlatforms

OUTPUT = (
    Path(__file__).parents[1]
    / "vscode/src/editor/configuration/authoring/integrations.json"
)
type Data = dict[str, Any]
type Expr = tuple[Path, ast.expr]
MAX_ALIAS_HOPS = 10
MAX_SCHEMA_DEPTH = 12
MAX_OPTIONS = 64
KEY = re.compile(r"[a-z0-9_]{1,80}")
TYPES = {
    "cv.boolean": "boolean",
    "cv.string": "string",
    "cv.positive_int": "integer",
    "probatio.Port()": "port",
    "int": "integer",
    "float": "float",
    "str": "string",
    "cv.template": "template",
}


@cache
def symbols(path: Path) -> dict[str, Expr]:
    """Resolve declarations without importing code or evaluating defaults."""
    result: dict[str, Expr] = {}
    if not path.is_file():
        return result
    for item in ast.parse(path.read_text(encoding="utf-8")).body:
        if isinstance(item, ast.ImportFrom):
            if item.level:
                base = path.parents[item.level - 1]
            elif item.module and item.module.startswith("homeassistant."):
                base = next(
                    parent for parent in path.parents if parent.name == "homeassistant"
                ).parent
            else:
                continue
            module = base.joinpath(*(item.module or "").split("."))
            imported = (
                module / "__init__.py" if module.is_dir() else module.with_suffix(".py")
            )
            for alias in item.names:
                result[alias.asname or alias.name] = (
                    imported,
                    ast.Name(id=alias.name, ctx=ast.Load()),
                )
        elif isinstance(item, (ast.Assign, ast.AnnAssign)) and item.value:
            targets = item.targets if isinstance(item, ast.Assign) else [item.target]
            for target in targets:
                if isinstance(target, ast.Name):
                    result[target.id] = (path, item.value)
    return result


def resolve(path: Path, node: ast.expr) -> Expr:
    """Follow aliases across modules, bounding cycles and long import chains."""
    for _ in range(MAX_ALIAS_HOPS):
        if not isinstance(node, ast.Name) or node.id not in symbols(path):
            break
        path, node = symbols(path)[node.id]
    return path, node


@cache
def _platforms(path: Path) -> dict[str, str]:
    """Read the string enum re-exported as homeassistant.const.Platform."""
    if not path.is_file() or path.parts[-3:] != (
        "homeassistant",
        "generated",
        "entity_platforms.py",
    ):
        return {}
    for item in ast.parse(path.read_text(encoding="utf-8")).body:
        if isinstance(item, ast.ClassDef) and item.name == "EntityPlatforms":
            return {
                target.id: member.value.value
                for member in item.body
                if isinstance(member, ast.Assign)
                and isinstance(member.value, ast.Constant)
                and isinstance(member.value.value, str)
                for target in member.targets
                if isinstance(target, ast.Name)
            }
    return {}


def literal(path: Path, node: ast.expr) -> str | None:
    """Return only strings declared literally in the source."""
    path, value = resolve(path, node)
    if isinstance(value, ast.Constant) and isinstance(value.value, str):
        return value.value
    if isinstance(value, ast.Attribute) and value.attr == "value":
        value = value.value
    if isinstance(value, ast.Attribute):
        module, enum = resolve(path, value.value)
        if isinstance(enum, ast.Name) and enum.id == "EntityPlatforms":
            return _platforms(module).get(value.attr)
    return None


def key_name(path: Path, node: ast.expr) -> str | None:
    """Unwrap schema markers to recover the literal YAML key."""
    while (
        isinstance(node, ast.Call)
        and node.args
        and isinstance(node.func, ast.Attribute)
        and node.func.attr
        in {"Optional", "Required", "Exclusive", "Inclusive", "Secret"}
    ):
        node = node.args[0]
    return literal(path, node)


def mapping(path: Path, node: ast.Dict, depth: int) -> Data:
    """Collect known fields, leaving mappings open for unresolved keys or spreads."""
    fields: Data = {}
    closed = True
    for key, value in zip(node.keys, node.values, strict=True):
        if key is None:
            base = describe(path, value, depth + 1)
            fields.update(base.get("fields", {}))
            closed &= bool(base.get("closed"))
            continue
        name = key_name(path, key)
        if not name or not KEY.fullmatch(name):
            closed = False
            continue
        field = describe(path, value, depth + 1)
        if (
            isinstance(key, ast.Call)
            and isinstance(key.func, ast.Attribute)
            and key.func.attr == "Required"
            and not key.keywords
        ):
            field["required"] = True
        fields[name] = field
    return {"fields": fields, **({"closed": True} if closed else {})}


def describe(path: Path, node: ast.expr, depth: int = 0) -> Data:
    """Follow static schema constructors only. Unknown shapes stay open."""
    if depth > MAX_SCHEMA_DEPTH:
        return {}
    if isinstance(node, ast.Attribute):
        if ast.unparse(node) in {"cv.PLATFORM_SCHEMA", "cv.PLATFORM_SCHEMA_BASE"}:
            return {
                "fields": {"platform": {}, "entity_namespace": {}, "scan_interval": {}}
            }
        if node.attr == "schema":
            # All and extend both accept another schema's raw mapping.
            node = node.value
    path, node = resolve(path, node)
    if isinstance(node, ast.Dict):
        return mapping(path, node, depth)
    if isinstance(node, ast.List) and len(node.elts) == 1:
        return {**describe(path, node.elts[0], depth + 1), "list": True}
    if isinstance(node, ast.Call) and node.args:
        return _describe_call(path, node, depth + 1)
    kind = (
        TYPES.get(ast.unparse(node))
        if isinstance(node, (ast.Name, ast.Attribute, ast.Call))
        else None
    )
    return {"type": kind} if kind else {}


def _options(path: Path, node: ast.expr) -> Data:
    """Offer a bounded enumeration only when every option is a safe literal."""
    source, choices = resolve(path, node)
    if not isinstance(choices, (ast.List, ast.Tuple, ast.Set)) or not (
        0 < len(choices.elts) <= MAX_OPTIONS
    ):
        return {}
    options: set[str] = set()
    for choice in choices.elts:
        option = literal(source, choice)
        if not option or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", option):
            return {}
        options.add(option)
    return {"options": sorted(options)}


def _all(path: Path, args: list[ast.expr], depth: int) -> Data:
    """Keep the first known shape and any deprecations at this mapping level."""
    result: Data = {}
    deprecated: set[str] = set()
    for arg in args:
        if isinstance(arg, ast.Call) and ast.unparse(arg.func) == "cv.deprecated":
            if arg.args and (key := literal(path, arg.args[0])):
                deprecated.add(key)
        elif not result:
            result = describe(path, arg, depth)
    fields = result.get("fields", {})
    for key in deprecated.intersection(fields):
        fields[key]["deprecated"] = True
    return result


def _describe_call(path: Path, node: ast.Call, child_depth: int) -> Data:
    """Read schema constructors with at least one positional argument."""
    first = node.args[0]
    function = ast.unparse(node.func)
    if function == "cv.schema_with_slug_keys":
        return {**describe(path, first, child_depth), "named": True}
    if function in {"probatio.Schema", "probatio.Coerce", "vol.Schema"}:
        result = describe(path, first, child_depth)
        if node.keywords:
            result.pop("closed", None)
        return result
    if isinstance(node.func, ast.Attribute) and node.func.attr == "extend":
        base = describe(path, node.func.value, child_depth)
        extra = describe(path, first, child_depth)
        result = {"fields": {**base.get("fields", {}), **extra.get("fields", {})}}
        if base.get("closed") and extra.get("closed") and not node.keywords:
            result["closed"] = True
        return result
    if function in {"probatio.All", "vol.All"}:
        return _all(path, node.args, child_depth)
    if function in {"probatio.In", "vol.In"}:
        return _options(path, first)
    return {}


def _domain_schema(domain: str, entry: Expr) -> Data | None:
    """Select the domain's section from a whole-configuration schema."""
    module, node = resolve(*entry)
    if (
        isinstance(node, ast.Call)
        and ast.unparse(node.func) == "cv.empty_config_schema"
    ):
        return {"empty": True}
    return describe(module, node).get("fields", {}).get(domain)


def _platform_schemas(root: Path, domains: set[str]) -> dict[str, Data]:
    """Group platform schemas by domain, excluding config-entry-only setup."""
    platforms: dict[str, Data] = {}
    for path in sorted(root.glob("*/*.py")):
        if path.stem not in domains:
            continue
        source = path.read_text(encoding="utf-8")
        if "PLATFORM_SCHEMA" not in source or not re.search(
            r"^def setup_platform\(|^async def async_setup_platform\(",
            source,
            re.MULTILINE,
        ):
            continue
        entry = symbols(path).get("PLATFORM_SCHEMA")
        if entry and (fields := describe(*entry).get("fields")):
            platforms.setdefault(path.stem, {})[path.parent.name] = {
                "fields": {"platform": {}, **fields}
            }
    return platforms


def _variant_fields(path: Path, call: ast.Call) -> Data:
    """Only share fields that all MQTT variants accept with the same shape."""
    match call.args:
        case [_, ast.Dict(values=values)]:
            choices = values
        case [_, ast.List(elts=items)]:
            choices = items
        case _:
            return {}
    fields = [describe(path, item).get("fields", {}) for item in choices]
    if not fields:
        return {}
    return {
        key: value
        for key, value in fields[0].items()
        if all(branch.get(key) == value for branch in fields[1:])
    }


def _mqtt_fields(path: Path) -> Data:
    """Read the manual YAML schema, never the discovery payload schema."""
    entry = symbols(path).get("PLATFORM_SCHEMA_MODERN")
    if not entry:
        return {}
    module, node = resolve(*entry)
    fields = describe(module, node).get("fields", {})
    if isinstance(node, ast.Call):
        validators = node.args if ast.unparse(node.func) == "probatio.All" else [node]
        for validator in validators:
            if (
                isinstance(validator, ast.Call)
                and ast.unparse(validator.func) == "probatio.TaggedUnion"
            ):
                fields.update(_variant_fields(module, validator))
    return fields


def _mqtt_schemas(folder: Path, schema: Data) -> None:
    """Both MQTT YAML layouts support one or more entries per platform."""
    for name, platform in schema.get("fields", {}).items():
        path = folder / name
        source = path / "__init__.py" if path.is_dir() else path.with_suffix(".py")
        if fields := _mqtt_fields(source):
            platform["fields"] = fields


def catalog() -> Data:
    """Build YAML sections independently of the active home or its installed extras."""
    package = distribution("homeassistant")
    root = Path(str(package.locate_file("homeassistant/components")))
    domains: Data = {}
    platform_titles: dict[str, str] = {}
    for manifest in sorted(root.glob("*/manifest.json")):
        path = manifest.with_name("__init__.py")
        if not path.is_file():
            continue
        domain = manifest.parent.name
        source = path.read_text(encoding="utf-8")
        if "CONFIG_SCHEMA" not in source and "PLATFORM_SCHEMA" not in source:
            continue
        # Some historical integrations retain a permissive placeholder
        # solely to report a removal repair when the old key is present.
        if 'translation_key="integration_removed"' in source:
            continue
        names = symbols(path)
        title = json.loads(manifest.read_text(encoding="utf-8"))["name"]
        if "CONFIG_SCHEMA" in names:
            schema = _domain_schema(domain, names["CONFIG_SCHEMA"])
            if schema is not None:
                if domain == "mqtt":
                    _mqtt_schemas(path.parent, schema)
                domains[domain] = {"name": title, **schema}
        elif "PLATFORM_SCHEMA" in names or "PLATFORM_SCHEMA_BASE" in names:
            platform_titles[domain] = title
    for domain, choices in _platform_schemas(root, set(platform_titles)).items():
        domains[domain] = {
            "name": platform_titles[domain],
            "list": True,
            "fields": {"platform": {}},
            "platforms": choices,
        }
    return {"version": package.version, "domains": domains}


def render() -> str:
    """Serialize deterministically for the checked-in editor asset."""
    return json.dumps(catalog(), ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def render_units() -> str:
    """Keep the editor's unit suggestions in sync with both Core domains."""
    units = {
        str(unit)
        for name, enum in vars(const).items()
        if name.startswith("UnitOf")
        for unit in enum
    }
    units.update(
        (
            const.REVOLUTIONS_PER_MINUTE,
            const.UV_INDEX,
            const.CURRENCY_EURO,
            const.CURRENCY_DOLLAR,
            const.CURRENCY_CENT,
        )
    )
    catalog_units: Data = {}
    for domain, classes, supported in (
        ("sensor", SensorDeviceClass, SENSOR_UNITS),
        ("number", NumberDeviceClass, NUMBER_UNITS),
    ):
        choices = {}
        for device_class in classes:
            values = {
                str(unit)
                for unit in supported.get(device_class, ())
                if unit is not None
            }
            units.update(values)
            choices[str(device_class)] = sorted(
                ACTIVE_CURRENCIES if device_class == "monetary" else values
            )
        catalog_units[domain] = choices
    catalog_units["all"] = sorted(units)
    return (
        json.dumps(catalog_units, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    )


# Entities can also come from integrations without an entity platform.
_ENTITY_DOMAINS = {
    "automation",
    "counter",
    "group",
    "input_boolean",
    "input_button",
    "input_datetime",
    "input_number",
    "input_select",
    "input_text",
    "person",
    "plant",
    "schedule",
    "script",
    "sun",
    "timer",
    "zone",
}


def render_entity_filters() -> str:
    """List what a selector can filter entities by."""
    classes = json.loads(
        (Path(generated.__file__).parent / "device_classes.json").read_text(
            encoding="utf-8"
        )
    )
    filters = {
        "device_classes": classes,
        "domains": sorted(_ENTITY_DOMAINS | {str(name) for name in EntityPlatforms}),
        "state_classes": sorted(str(name) for name in SensorStateClass),
    }
    return json.dumps(filters, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


if __name__ == "__main__":
    OUTPUT.with_name("entity-filters.json").write_text(
        render_entity_filters(), encoding="utf-8"
    )
    OUTPUT.with_name("units.json").write_text(render_units(), encoding="utf-8")
    OUTPUT.write_text(render(), encoding="utf-8")
