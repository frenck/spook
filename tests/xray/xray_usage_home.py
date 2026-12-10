"""A home with every kind of place that uses its devices, for X-ray's what uses what.

Real automations, one of them made from a blueprint, a script, a scene, a
group, a template helper and dashboards Home Assistant stores. Shared by the
tests of the model and of the tools, so both hold the very same home.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from pytest_homeassistant.common import MockConfigEntry

from homeassistant.components.lovelace.dashboard import LovelaceStorage
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
    floor_registry as fr,
    label_registry as lr,
)
from homeassistant.setup import async_setup_component

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

_MAC = "aa:bb:cc:dd:ee:01"

_BLUEPRINT = """
blueprint:
  name: Switch a lamp on
  domain: automation
  input:
    lamp:
      selector:
        entity:
          domain: light
triggers:
  - trigger: homeassistant
    event: start
actions:
  - action: light.turn_on
    target:
      entity_id: !input lamp
"""


def _entry(hass: HomeAssistant, domain: str) -> MockConfigEntry:
    """Return a config entry of an integration, added to Home Assistant."""
    entry = MockConfigEntry(domain=domain)
    entry.add_to_hass(hass)
    return entry


def _entity(
    hass: HomeAssistant,
    entry: MockConfigEntry,
    domain: str,
    key: str,
    device_id: str,
    **kwargs: Any,
) -> str:
    """Return the ID of a new entity of a device, with a state."""
    entity_id = (
        er.async_get(hass)
        .async_get_or_create(
            domain,
            entry.domain,
            key,
            suggested_object_id=key,
            config_entry=entry,
            device_id=device_id,
            **kwargs,
        )
        .entity_id
    )
    hass.states.async_set(entity_id, "on")
    return entity_id


def _automation(alias: str, actions: Any, **extra: Any) -> dict[str, Any]:
    """Return an automation that runs at the start, with these actions."""
    return {
        "id": alias.lower().replace(" ", "_"),
        "alias": alias,
        "triggers": [{"trigger": "homeassistant", "event": "start"}],
        "actions": actions,
        **extra,
    }


def _turn_on(**target: Any) -> list[dict[str, Any]]:
    """Return an action that switches on what the target says."""
    return [{"action": "light.turn_on", "target": target}]


async def async_set_up_home(  # pylint: disable=too-many-locals
    hass: HomeAssistant, hass_storage: dict[str, Any], tmp_path: Path
) -> dict[str, str]:
    """Set up a home, and every kind of place that uses it.

    Upstairs, the attic with a Zigbee coordinator. A motion sensor behind a
    router behind it, and the kitchen lamp right behind it, with a label
    "night" on the lamp. A plug in the shed that the router of the network
    also sees, as a client. The lamp has a diagnostic sensor too.
    """
    hass.config.config_dir = str(tmp_path)
    upstairs = fr.async_get(hass).async_create("Upstairs", level=1)
    attic = ar.async_get(hass).async_create("Attic", floor_id=upstairs.floor_id)
    kitchen = ar.async_get(hass).async_create(
        "Kitchen", floor_id=upstairs.floor_id, aliases={"Cooking"}
    )
    shed = ar.async_get(hass).async_create("Shed")
    night = lr.async_get(hass).async_create("Night")

    registry = dr.async_get(hass)
    zha = _entry(hass, "zha")
    unifi = _entry(hass, "unifi")
    shelly = _entry(hass, "shelly")

    def device(entry: MockConfigEntry, key: str, **kwargs: Any) -> str:
        area_id = kwargs.pop("area_id", None)
        device_id = registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(entry.domain, key)},
            name=key.replace("_", " ").title(),
            **kwargs,
        ).id
        if area_id is not None:
            registry.async_update_device(device_id, area_id=area_id)
        return device_id

    coordinator = device(zha, "coordinator", area_id=attic.id)
    router = device(zha, "router", via_device_id=coordinator, area_id=attic.id)
    sensor = device(zha, "sensor", via_device_id=router, area_id=attic.id)
    lamp = device(zha, "lamp", via_device_id=coordinator, area_id=kitchen.id)
    registry.async_update_device(lamp, labels={night.label_id})
    mac = {(dr.CONNECTION_NETWORK_MAC, _MAC)}
    plug = device(shelly, "plug", connections=mac, area_id=shed.id)
    access_point = device(unifi, "access_point")
    client = device(unifi, "client", connections=mac, via_device_id=access_point)

    motion = _entity(hass, zha, "binary_sensor", "motion", sensor)
    kitchen_lamp = _entity(hass, zha, "light", "kitchen_lamp", lamp)
    lamp_signal = _entity(
        hass,
        zha,
        "sensor",
        "lamp_signal",
        lamp,
        entity_category=er.EntityCategory.DIAGNOSTIC,
    )
    plug_switch = _entity(hass, shelly, "switch", "plug", plug)
    tracker = _entity(hass, unifi, "device_tracker", "client", client)

    blueprint = tmp_path / "blueprints" / "automation" / "spook" / "lamp.yaml"
    blueprint.parent.mkdir(parents=True)
    blueprint.write_text(_BLUEPRINT, encoding="utf-8")

    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": [
                _automation("Lamp on motion", _turn_on(entity_id=kitchen_lamp)),
                _automation("Kitchen off", _turn_on(area_id=kitchen.id)),
                _automation("Upstairs", _turn_on(floor_id=upstairs.floor_id)),
                _automation("At night", _turn_on(label_id=night.label_id)),
                _automation(
                    "By its alias",
                    _turn_on(entity_id="{{ area_entities('cooking') }}"),
                ),
                _automation("The lamp itself", _turn_on(device_id=lamp)),
                _automation(
                    "Every light",
                    _turn_on(
                        entity_id="{{ states.light | map(attribute='entity_id') | list }}"
                    ),
                ),
                _automation(
                    "Some room",
                    _turn_on(entity_id="{{ area_entities(room) }}"),
                ),
                _automation(
                    "Switched off",
                    [
                        {
                            "action": "switch.turn_on",
                            "target": {"entity_id": plug_switch},
                        }
                    ],
                    initial_state=False,
                ),
                _automation(
                    "Home again",
                    [
                        {
                            "action": "notify.notify",
                            "data": {"message": "{{ states('" + tracker + "') }}"},
                        }
                    ],
                ),
                _automation(
                    "Sensor nearby",
                    [
                        {
                            "action": "switch.turn_on",
                            "target": {
                                "entity_id": motion.replace("binary_sensor", "switch")
                            },
                        }
                    ],
                    conditions=[
                        {"condition": "state", "entity_id": motion, "state": "on"}
                    ],
                ),
                {
                    "id": "from_a_blueprint",
                    "alias": "From a blueprint",
                    "use_blueprint": {
                        "path": "spook/lamp.yaml",
                        "input": {"lamp": kitchen_lamp},
                    },
                },
            ]
        },
    )
    assert await async_setup_component(
        hass,
        "script",
        {
            "script": {
                "wake_up": {
                    "alias": "Wake up",
                    "sequence": _turn_on(entity_id=kitchen_lamp),
                }
            }
        },
    )
    assert await async_setup_component(
        hass,
        "scene",
        {"scene": [{"name": "Dinner", "entities": {kitchen_lamp: "on"}}]},
    )
    assert await async_setup_component(
        hass, "group", {"group": {"downstairs": {"entities": [motion]}}}
    )

    words = MockConfigEntry(
        domain="template",
        title="Lamp in words",
        options={
            "template_type": "sensor",
            "name": "Lamp in words",
            "state": "{{ states('" + kitchen_lamp + "') }}",
        },
    )
    words.add_to_hass(hass)

    hass_storage["lovelace.home"] = {
        "version": 1,
        "key": "lovelace.home",
        "data": {
            "config": {
                "title": "Home",
                "views": [
                    {"path": "attic", "cards": [{"type": "area", "area": attic.id}]},
                    {
                        "path": "kitchen",
                        "cards": [{"type": "light", "entity": kitchen_lamp}],
                    },
                ],
            }
        },
    }
    hass_storage["lovelace.areas"] = {
        "version": 1,
        "key": "lovelace.areas",
        "data": {"config": {"strategy": {"type": "areas"}}},
    }
    assert await async_setup_component(hass, "lovelace", {})
    dashboards = hass.data["lovelace"].dashboards
    dashboards["dash-home"] = LovelaceStorage(
        hass, {"id": "home", "url_path": "dash-home", "mode": "storage"}
    )
    dashboards["dash-areas"] = LovelaceStorage(
        hass, {"id": "areas", "url_path": "dash-areas", "mode": "storage"}
    )
    await hass.async_block_till_done()

    return {
        "upstairs": upstairs.floor_id,
        "attic": attic.id,
        "kitchen": kitchen.id,
        "shed": shed.id,
        "night": night.label_id,
        "coordinator": coordinator,
        "router": router,
        "sensor": sensor,
        "lamp": lamp,
        "plug": plug,
        "access_point": access_point,
        "client": client,
        "motion": motion,
        "kitchen_lamp": kitchen_lamp,
        "lamp_signal": lamp_signal,
        "plug_switch": plug_switch,
        "tracker": tracker,
        "words": words.entry_id,
    }
