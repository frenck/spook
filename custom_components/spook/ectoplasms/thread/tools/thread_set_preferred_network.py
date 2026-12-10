"""Spook - Your homie."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, override

import probatio

from homeassistant.helpers.llm import ToolAnnotations, ToolResult

from ....llm_tools.base import AbstractSpookTool, ToolGroup, error
from ..networks import THREAD_DOMAIN, async_store, network_summary, preferred_entry

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext

_NEXT = (
    "spook__thread_network for the border routers on the preferred network, "
    "and whether a problem is left."
)


# A tool does one thing, so it has one method to show.
# pylint: disable-next=too-few-public-methods
class SpookTool(AbstractSpookTool):
    """Make a Thread network the preferred one."""

    domain = THREAD_DOMAIN
    name = "spook__thread_set_preferred_network"
    group = ToolGroup.TROUBLESHOOTING
    icon = "spook:thread"
    title = "Make a Thread network preferred"
    description = (
        "Make one of the Thread networks Home Assistant knows the preferred "
        "one, like Make preferred network in Home Assistant's Thread settings. "
        "Use it when new Matter devices fail to commission or pair, or land "
        "on the wrong Thread network, or someone wants new devices on the "
        "network of another border router. "
        "New "
        "Matter devices get the credentials of the preferred network when "
        "they are commissioned, so they join that one. Nothing is lost: the "
        "other networks stay known, and the devices on them stay where they "
        "are. Takes a dataset_id from spook__thread_network. Ask a person "
        "first."
    )
    # Changes which network new devices join. Taken back by making the
    # previous one preferred again.
    annotations = ToolAnnotations(
        read_only=False, destructive=False, idempotent=True, open_world=False
    )
    parameters = probatio.Schema(
        {
            probatio.Required(
                "dataset_id",
                description=(
                    "The dataset_id of the network to prefer, from spook__thread_network."
                ),
            ): str,
        }
    )

    @override
    async def _async_run(
        self, hass: HomeAssistant, args: dict[str, Any], llm_context: LLMContext
    ) -> ToolResult:
        """Make the network preferred, unless it already is."""
        dataset_id: str = args["dataset_id"]
        store = await async_store(hass)

        # Nothing is awaited from here on: what is checked is what is
        # changed.
        if (wanted := store.datasets.get(dataset_id)) is None:
            return error(
                f"Home Assistant knows no Thread network with dataset_id "
                f"{dataset_id}. Use spook__thread_network for the networks it knows."
            )

        previous = preferred_entry(store)
        if previous is not None and previous.id == dataset_id:
            return ToolResult(
                data={
                    "changed": False,
                    "preferred": network_summary(wanted),
                    "previous": network_summary(previous),
                    "message": (
                        f"{wanted.network_name} already is the preferred "
                        "network. Nothing changed."
                    ),
                    "next": _NEXT,
                }
            )

        store.preferred_dataset = dataset_id

        return ToolResult(
            data={
                "changed": True,
                "preferred": network_summary(wanted),
                "previous": network_summary(previous) if previous else None,
                "message": (
                    f"{wanted.network_name} is the preferred Thread network "
                    "now. New Matter devices join it when they are commissioned."
                ),
                "next": _NEXT,
            }
        )
