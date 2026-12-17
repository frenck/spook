"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

from homeassistant.const import EVENT_COMPONENT_LOADED, EVENT_LOVELACE_UPDATED
from homeassistant.core import callback
from homeassistant.helpers import area_registry as ar, device_registry as dr

from ....dashboards.extraction import (
    extract_devices_from_dashboard_node,
    extract_devices_the_browser_looks_up,
    extract_markdown_devices_from_dashboard_node,
    extract_markdown_devices_or_areas_from_dashboard_node,
    parts_read,
    views_and_strategy,
)
from ....references.entity_filtering import (
    async_filter_known_device_ids,
    async_get_all_area_ids,
    async_get_all_device_ids,
)
from ..references import AbstractSpookLovelaceReferencesRepair

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant


@callback
def async_unknown_dashboard_device_ids(
    hass: HomeAssistant,
    config: Any,
    device_ids: set[str],
    known_device_ids: set[str] | None = None,
) -> set[str]:
    """Return the devices a dashboard targets that do not resolve.

    The ID a device had before Home Assistant split it still resolves in an
    action, and in the logbook card. Not where the browser looks a device up
    itself, in the devices the registry lists: there it finds nothing.
    """
    unknown = async_filter_known_device_ids(
        hass, device_ids=device_ids, known_device_ids=known_device_ids
    )

    # Only in what is read: a card kept at the root of a dashboard, for
    # another card to fill in, is read where a view uses it.
    looked_up: set[str] = set().union(
        *map(extract_devices_the_browser_looks_up, parts_read(config))
    )
    if looked_up := looked_up - unknown:
        unknown |= async_filter_known_device_ids(
            hass,
            device_ids=looked_up,
            known_device_ids=async_get_all_device_ids(hass, include_split_ids=False),
        )

    return unknown


class SpookRepair(AbstractSpookLovelaceReferencesRepair):
    """Spook repair tries to find unknown referenced devices in dashboards."""

    repair = "lovelace_unknown_device_references"
    inspect_events = {
        EVENT_COMPONENT_LOADED,
        EVENT_LOVELACE_UPDATED,
        ar.EVENT_AREA_REGISTRY_UPDATED,
        dr.EVENT_DEVICE_REGISTRY_UPDATED,
    }
    reference_label = "devices"

    @override
    def _extract_references(self, node: Any) -> set[str]:
        """Return the devices in a view, or in the options of a strategy."""
        return extract_devices_from_dashboard_node(node)

    @override
    def _known_references(self) -> set[str]:
        """Return the devices Home Assistant knows."""
        return async_get_all_device_ids(self.hass)

    @override
    def _unknown_references(
        self, references: set[str], known_references: set[str], config: Any
    ) -> set[str]:
        """Return the devices that do not resolve where they are targeted.

        And those the markdown card's templates look up that no device has.
        The ID a device was split from counts as known, like it does in an
        automation: `device_attr` and `device_name` still find the device by
        it (`DeviceRegistry.async_get`).
        """
        nodes = views_and_strategy(config)
        template_devices: set[str] = set().union(
            *map(extract_markdown_devices_from_dashboard_node, nodes)
        )

        # `area_name` and `labels` take an area by its ID, before or after
        # a device: what an area has is that area.
        template_devices |= set().union(
            *map(extract_markdown_devices_or_areas_from_dashboard_node, nodes)
        ) - async_get_all_area_ids(self.hass)

        return async_unknown_dashboard_device_ids(
            self.hass, config, references, known_references
        ) | async_filter_known_device_ids(
            self.hass, device_ids=template_devices, known_device_ids=known_references
        )

    @override
    def _first_view_path(
        self,
        config: Any,
        references_by_view_path: dict[str, int | str],
        unknown_references: set[str],
    ) -> int | str:
        """Return the path of the first view where a reported device fails.

        The ID of a split device only fails where the browser looks it up. The
        same ID on an earlier view, in an action that still works, is not the
        one to open.
        """
        unknown_anywhere = async_filter_known_device_ids(
            self.hass, device_ids=unknown_references
        )
        unknown_in_the_browser = unknown_references - unknown_anywhere
        area_ids = async_get_all_area_ids(self.hass)

        views = config.get("views") if isinstance(config, dict) else None
        for view_index, view in enumerate(views if isinstance(views, list) else []):
            if not isinstance(view, dict):
                continue

            # What an area has is that area where `area_name` and `labels`
            # are handed it: no broken device on this view.
            named_anywhere = (
                extract_devices_from_dashboard_node(view)
                | extract_markdown_devices_from_dashboard_node(view)
                | (
                    extract_markdown_devices_or_areas_from_dashboard_node(view)
                    - area_ids
                )
            )
            if unknown_anywhere & named_anywhere or (
                unknown_in_the_browser & extract_devices_the_browser_looks_up(view)
            ):
                return view.get("path") or view_index

        # A strategy dashboard has no views stored; its views open from the first.
        return 0

    @callback
    @override
    def _device_registry_event_worth_a_look(
        self,
        event_data: dr.EventDeviceRegistryUpdatedData,
    ) -> bool:
        """Return whether a device registry event can change what is known.

        A device that comes or goes can. So can a migration, which sets the
        ID a device was split from, known through it. A new name or area for
        a device changes nothing here, and devices get those all day.
        """
        if event_data["action"] != "update":
            return True

        return "composite_device_id" in event_data["changes"]
