"""Spook - Your homie. X-ray's Connections: how each device reaches Home Assistant.

What `spook/xray/connections` answers, for the whole home, one floor or one
room, and what the tool for AI agents reads. Read from the same two answers
the panel follows, `spook/xray/overview` and `spook/xray/links`, so the
picture and the tool say one thing.

The home is read once (`reading.read`); a floor and a room are cuts of that
reading (`scopes`). Nothing here asks a network anything: the links are
what the readers already hold.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

from ..links import async_read_links
from ..links.behind import links_answer
from ..links.link import KNOWN_THROUGH_HUB
from ..model import async_get_xray, async_overview
from .reached import async_reached
from .reading import Reading, read
from .scopes import carries_others, read_floor, read_room

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from ..model import Model

_DEVICE_FIELDS: Final = (
    "id",
    "way",
    "radio",
    "hub",
    "passes_on",
    "passes_on_over",
    "strength",
    "measured",
    "sleeps",
    "says",
    "strength_source",
    "reached_over",
    "on_network",
    "clients_without_device",
)

_WEAK_FIELDS: Final = (
    "key",
    "protocol",
    "device",
    "area",
    "to",
    "to_home",
    "via",
    "leaning",
    "strength",
    "measured",
    "kind",
    "broke_at",
    "status",
    "box",
)


class GoneError(LookupError):
    """The floor or room asked for is not there (any more)."""


def _device_row(device: dict[str, Any], *, here: bool) -> dict[str, Any]:
    return {"id": device["id"], "here": here} | {
        key: device[key] for key in _DEVICE_FIELDS[1:]
    }


def _network_row(summary: dict[str, Any]) -> dict[str, Any]:
    return {
        "protocol": summary["protocol"],
        "devices": summary["devices"],
        "weak": summary["weak"],
        "rated": summary["rated"],
        "measured": summary["measured"],
        "routes": summary["routes"],
        "heard": summary["heard"],
        "problems": [
            {
                "entry_id": source["entry_id"],
                "title": source["title"],
                "problem": source["problem"],
            }
            for source in summary["problems"]
        ],
    }


def _line_row(line: dict[str, Any]) -> dict[str, Any]:
    def end(at: dict[str, Any]) -> dict[str, Any]:
        # A node's name and whether it is home are said once, in `nodes`.
        return {"kind": "node", "key": at["key"]} if at["kind"] == "node" else at

    return {
        "key": line["key"],
        "protocol": line["protocol"],
        "from": end(line["from"]),
        "to": end(line["to"]),
        "strength": line["strength"],
        "strength_by_word": line["strength_by_word"],
        "measured": line["measured"],
        "probably": line["probably"],
        "behind": line["behind"],
        "known_from": line["known_from"],
        "status": line["status"],
        "unreachable_by": line["unreachable_by"],
        "status_last": line["status_last"],
        "backbone": line["backbone"],
    }


def _home_lines(reading: Reading) -> list[dict[str, Any]]:
    """Return the lines of the whole home: every hop, and the lines to a hub."""
    return [
        _line_row(
            {
                **hop,
                "from": {"kind": "device", "id": hop["from"]},
                "to": (
                    {"kind": "device", "id": hop["to"]}
                    if hop["to"] is not None
                    else {"kind": "node", "key": hop["node"]}
                ),
            }
        )
        for hop in reading.lines
    ]


def _busiest(lines: list[dict[str, Any]]) -> str | None:
    """Return the key of the hop the most lean on, of one more than its start.

    Never a line to a hub: the hops between are not known, so it is no hop.
    """
    carrying = [
        line
        for line in lines
        if line["protocol"] != "bluetooth"
        and line["known_from"] != KNOWN_THROUGH_HUB
        and carries_others(line)
    ]
    # The first of the busiest, in the order of the lines.
    busiest = max(carrying, key=lambda line: len(line["behind"]), default=None)
    return busiest["key"] if busiest is not None else None


def answer(
    reading: Reading, floor: str | None = None, area: str | None = None
) -> dict[str, Any]:
    """Return what `spook/xray/connections` answers: the home, a floor or a room.

    Raises `GoneError` for a floor or room that is not there.
    """
    common = {
        "oldest": reading.oldest,
        "nothing": reading.nothing,
        "above": None,
        "below": None,
        "loose": None,
    }

    if floor is None and area is None:
        lines = _home_lines(reading)
        return {
            "devices": [
                _device_row(device, here=True) for device in reading.devices.values()
            ],
            "networks": [_network_row(summary) for summary in reading.networks],
            "lines": lines,
            "nodes": reading.nodes,
            "home_ends": reading.home_ends,
            "busiest": _busiest(lines),
            "weak": [_weak_row(way) for way in reading.weak],
            "reach_only": reading.reach_only,
            "listen_only": reading.listen_only,
            "hidden": [_hidden_row(hub) for hub in reading.hidden],
            **common,
        }

    found = (
        read_floor(reading, floor) if floor is not None else read_room(reading, area)  # type: ignore[arg-type]
    )
    if found is None:
        raise GoneError(floor or area)

    far = found.get("far", {})
    return {
        "devices": [
            *(_device_row(device, here=True) for device in found["devices"].values()),
            *(_device_row(device, here=False) for device in far.values()),
        ],
        "networks": [_network_row(summary) for summary in found["networks"]],
        "lines": [_line_row(line) for line in found["lines"]],
        "nodes": found["nodes"],
        "home_ends": found["home_ends"],
        "busiest": found["busiest"]["key"] if found["busiest"] else None,
        "weak": [_weak_row(way) for way in found["weak"]],
        "reach_only": found["reach_only"],
        "listen_only": found["listen_only"],
        "hidden": [_hidden_row(hub) for hub in found["hidden"]],
        **common,
        "above": found.get("above"),
        "below": found.get("below"),
        "loose": found.get("loose"),
    }


def _weak_row(way: dict[str, Any]) -> dict[str, Any]:
    return {key: way[key] for key in _WEAK_FIELDS}


def _hidden_row(hub: dict[str, Any]) -> dict[str, Any]:
    return {"id": hub["id"], "devices": hub["devices"]}


async def async_read_connections(
    hass: HomeAssistant,
) -> tuple[Model, Reading] | None:
    """Return the whole home's Connections as of now, None when Spook is not loaded.

    The links first, then the model: a device that joined while a network
    was read is on its own link. The model comes along, so what names the
    answer is what it was read from.
    """
    if (found := await async_read_links(hass)) is None:
        return None

    model = await async_get_xray(hass).async_index()
    links = links_answer(model, found)
    reached = await async_reached(hass, model)
    links["reached_over"] = reached.reached_over
    links["on_network"] = sorted(reached.on_network)
    return model, read(async_overview(hass, model), links)
