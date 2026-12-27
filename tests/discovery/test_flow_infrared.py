"""Tests for discovery of a device Home Assistant has an integration for built in.

A remote control a receiver heard, for an air conditioner that speaks Gree's
protocol. Nothing to install: the card explains, and hands over to the
setup of Home Assistant's own Gree Infrared. Through Home Assistant's own
flow manager, infrared integration and Gree Infrared; the receiver and the
emitter are Home Assistant's own stand-ins for tests.
"""

# pylint: disable=redefined-outer-name,protected-access
from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pytest
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.components.infrared.common import (
    MockInfraredEmitterEntity,
    MockInfraredReceiverEntity,
)

from homeassistant.components.infrared import DATA_COMPONENT
from homeassistant.config_entries import SOURCE_IGNORE, SOURCE_USER, FlowType
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.setup import async_setup_component

from custom_components.spook.const import DOMAIN
from custom_components.spook.discovery import DATA_DISCOVERY, DiscoveredDevice
from custom_components.spook.discovery.entries import CatalogEntry, InfraredRule
from custom_components.spook.discovery.infrared import InfraredServiceInfo

from tests.documentation_helpers import REFERRAL

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .conftest import Discovery

GREE = CatalogEntry(
    domain="gree_infrared",
    repository=None,
    name="Gree Infrared",
    device="Air conditioner that speaks Gree's protocol",
    card_per_integration=True,
    infrared=(InfraredRule(kind="F", decoders=("GreeAcCommand",)),),
)

LG = CatalogEntry(
    domain="lg_infrared",
    repository=None,
    name="LG Infrared",
    device="Air conditioner that speaks LG's protocol",
    card_per_integration=True,
    infrared=(InfraredRule(kind="F", decoders=("LgAcCommand", "LgAcFixedCommand")),),
)

RECEIVER = "infrared.test_ir_receiver"
HEARD = InfraredServiceInfo(receiver=RECEIVER)
UNIQUE_ID = "integration:gree_infrared"


@pytest.fixture
async def infrared(hass: HomeAssistant) -> None:
    """Set up Home Assistant's infrared integration, with a receiver."""
    assert await async_setup_component(hass, "infrared", {})
    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredReceiverEntity("receiver")]
    )
    await hass.async_block_till_done()


@pytest.fixture
async def emitter(hass: HomeAssistant, infrared: None) -> MockInfraredEmitterEntity:
    """Add an emitter, the one Gree Infrared sends its commands through."""
    _ = infrared
    entity = MockInfraredEmitterEntity("emitter")
    await hass.data[DATA_COMPONENT].async_add_entities([entity])
    await hass.async_block_till_done()
    return entity


@pytest.fixture
def gree(discovery: Discovery) -> Discovery:
    """Return discovery, with Gree Infrared in its catalog."""
    discovery.hass.data[DATA_DISCOVERY].catalog[GREE.domain] = GREE
    return discovery


async def _hear(hass: HomeAssistant, info: InfraredServiceInfo = HEARD) -> None:
    """Have a receiver hear a remote control, and wait for discovery to act."""
    hass.data[DATA_DISCOVERY]._async_found_infrared(GREE, info)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)


def test_a_remote_control_is_one_device_whichever_receiver_heard_it() -> None:
    """Two receivers in one room hear the same air conditioner."""
    first = DiscoveredDevice(
        domain=GREE.domain,
        protocol="infrared",
        service_info=HEARD,
        card_per_integration=True,
    )
    second = DiscoveredDevice(
        domain=GREE.domain,
        protocol="infrared",
        service_info=InfraredServiceInfo(receiver="infrared.other"),
        card_per_integration=True,
    )

    assert first.unique_id == second.unique_id == UNIQUE_ID
    assert first.service_id == RECEIVER
    assert first.handoff_source == SOURCE_USER
    assert first.handoff_discovery_key is None


def test_a_built_in_entry_links_its_documentation() -> None:
    """Nothing in the Marketplace: its documentation stands in for a repository."""
    assert GREE.built_in
    assert GREE.author == "Home Assistant"
    assert GREE.repository_url == (
        "https://www.home-assistant.io/integrations/gree_infrared"
    )


@pytest.mark.usefixtures("emitter")
async def test_a_remote_control_gets_a_card(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """The card says what was heard, by which receiver, and installs nothing."""
    await _hear(hass)

    [flow] = gree.flows()
    assert flow["context"]["unique_id"] == UNIQUE_ID
    assert flow["context"]["title_placeholders"] == {
        "device": "Air conditioner that speaks Gree's protocol",
        "name": "Gree Infrared",
    }

    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "explain_built_in"
    assert result["description_placeholders"]["receiver"] == "Test IR receiver"
    assert (
        result["description_placeholders"]["repository_url"]
        == GREE.repository_url + REFERRAL
    )
    assert "marketplace_url" not in result["description_placeholders"]


@pytest.mark.usefixtures("emitter")
async def test_the_card_names_a_receiver_that_is_still_there(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """Heard in two rooms, and the first receiver left: the card names the other."""
    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredReceiverEntity("bedroom", name="Bedroom receiver")]
    )
    await hass.async_block_till_done()
    await _hear(hass)
    await _hear(hass, InfraredServiceInfo(receiver="infrared.bedroom_receiver"))

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    [flow] = gree.flows()
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])

    assert result["description_placeholders"]["receiver"] == "Bedroom receiver"


@pytest.mark.usefixtures("infrared")
async def test_no_card_without_an_emitter(hass: HomeAssistant, gree: Discovery) -> None:
    """Gree Infrared's setup stops at once without an emitter: no card to that."""
    await _hear(hass)

    assert gree.flows() == []


async def test_no_card_without_infrared(hass: HomeAssistant, gree: Discovery) -> None:
    """Without Home Assistant's infrared integration there is no emitter either."""
    await _hear(hass)

    assert gree.flows() == []


@pytest.mark.usefixtures("emitter")
async def test_set_up_hands_over_to_the_integration_s_own_setup(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """Set up starts the setup somebody would start by hand, and steps aside."""
    await _hear(hass)
    [flow] = gree.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "handed_off"
    next_flow_type, next_flow_id = result["next_flow"]
    assert next_flow_type is FlowType.CONFIG_FLOW
    handed_to = hass.config_entries.flow.async_get(next_flow_id)
    assert handed_to["handler"] == "gree_infrared"
    assert handed_to["context"]["source"] == SOURCE_USER
    assert handed_to["step_id"] == "user"
    assert hass.data[DATA_DISCOVERY].handed_off == {UNIQUE_ID: next_flow_id}


async def test_an_emitter_gone_by_the_time_somebody_selects_set_up(
    hass: HomeAssistant, gree: Discovery, emitter: MockInfraredEmitterEntity
) -> None:
    """Said in Spook's words, not in a setup that ends before it starts."""
    await _hear(hass)
    [flow] = gree.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])
    await hass.data[DATA_COMPONENT].async_remove_entity(emitter.entity_id)

    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "no_infrared_emitter"
    assert not hass.config_entries.flow.async_progress_by_handler("gree_infrared")


async def _select_set_up_with(
    hass: HomeAssistant,
    gree: Discovery,
    monkeypatch: pytest.MonkeyPatch,
    answer: Any,
) -> dict[str, Any]:
    """Select Set up, with Gree Infrared's setup answering as `answer` says."""
    await _hear(hass)
    [flow] = gree.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    original = hass.config_entries.flow.async_init

    async def _init(handler: str, **kwargs: Any) -> Any:
        if handler != "gree_infrared":
            return await original(handler, **kwargs)
        return answer()

    monkeypatch.setattr(hass.config_entries.flow, "async_init", _init)
    return await hass.config_entries.flow.async_configure(flow["flow_id"], {})


def _raise() -> Any:
    msg = "the integration is not loaded"
    raise HomeAssistantError(msg)


@pytest.mark.usefixtures("emitter")
@pytest.mark.parametrize(
    "outcome",
    [
        (
            lambda: {"type": FlowResultType.ABORT, "reason": "single_instance"},
            "not_accepted_built_in",
            ("reason", "single_instance"),
        ),
        (
            lambda: {"type": FlowResultType.CREATE_ENTRY, "flow_id": "x"},
            "set_up_built_in",
            None,
        ),
        (_raise, "start_failed_built_in", ("error", "the integration is not loaded")),
    ],
    ids=["turned away", "set up at once", "did not start"],
)
async def test_how_the_setup_ends_is_said_in_built_in_words(
    hass: HomeAssistant,
    gree: Discovery,
    monkeypatch: pytest.MonkeyPatch,
    outcome: tuple[Any, str, tuple[str, str] | None],
) -> None:
    """Nothing was installed, so the words say nothing about installing."""
    answer, reason, placeholder = outcome
    result = await _select_set_up_with(hass, gree, monkeypatch, answer)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == reason
    assert result["description_placeholders"]["name"] == "Gree Infrared"
    if placeholder is not None:
        key, value = placeholder
        assert result["description_placeholders"][key] == value


@pytest.mark.usefixtures("emitter")
async def test_a_setup_that_turns_it_away_is_not_suggested_again(
    hass: HomeAssistant, gree: Discovery, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Until Home Assistant restarts, like an integration from the Marketplace."""
    await _select_set_up_with(
        hass,
        gree,
        monkeypatch,
        lambda: {"type": FlowResultType.ABORT, "reason": "single_instance"},
    )

    assert ("gree_infrared", UNIQUE_ID) in hass.data[DATA_DISCOVERY].refused
    await _hear(hass)
    assert gree.flows() == []


@pytest.mark.usefixtures("emitter")
async def test_a_card_opened_again_explains_again(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """Closed without an answer and opened again: the same explanation."""
    await _hear(hass)
    [flow] = gree.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    result = await hass.config_entries.flow.async_configure(flow["flow_id"])

    assert result["step_id"] == "explain_built_in"
    assert result["description_placeholders"]["name"] == "Gree Infrared"


@pytest.mark.usefixtures("emitter")
async def test_two_integrations_heard_by_one_receiver_are_two_cards(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """A Gree and an LG air conditioner in one room: two devices, two setups."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    await _hear(hass)
    hass.data[DATA_DISCOVERY]._async_found_infrared(LG, HEARD)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    assert sorted(flow["context"]["unique_id"] for flow in gree.flows()) == [
        UNIQUE_ID,
        "integration:lg_infrared",
    ]


@pytest.mark.usefixtures("emitter")
@pytest.mark.parametrize("source", [SOURCE_USER, SOURCE_IGNORE])
async def test_no_card_once_set_up_or_ignored(
    hass: HomeAssistant, gree: Discovery, source: str
) -> None:
    """Somebody already decided about Gree Infrared."""
    MockConfigEntry(domain="gree_infrared", source=source).add_to_hass(hass)

    await _hear(hass)

    assert gree.flows() == []


@pytest.mark.usefixtures("emitter")
async def test_ignoring_the_card_sticks_and_taking_it_back_shows_it_again(
    hass: HomeAssistant, gree: Discovery
) -> None:
    """Ignore is about the device, by the integration it is for."""
    await _hear(hass)
    assert len(gree.flows()) == 1
    await hass.config_entries.flow.async_init(
        DOMAIN,
        context={"source": SOURCE_IGNORE},
        data={"unique_id": UNIQUE_ID, "title": "Gree"},
    )
    await hass.async_block_till_done(wait_background_tasks=True)
    assert gree.flows() == []

    await _hear(hass)
    assert gree.flows() == []

    [ignored] = hass.config_entries.async_entries(DOMAIN, include_ignore=True)[1:]
    assert ignored.unique_id == UNIQUE_ID
    await hass.config_entries.async_remove(ignored.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert [each["context"]["unique_id"] for each in gree.flows()] == [UNIQUE_ID]


@pytest.mark.usefixtures("emitter")
async def test_the_card_names_what_the_rule_found(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """LG Infrared is for an air conditioner and a TV: the remote heard decides."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    hass.data[DATA_DISCOVERY]._async_found_infrared(  # noqa: SLF001
        LG, InfraredServiceInfo(receiver=RECEIVER, device="LG TV")
    )
    await hass.async_block_till_done(wait_background_tasks=True)

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == "LG TV"

    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["description_placeholders"]["device"] == "LG TV"


@pytest.mark.usefixtures("emitter")
async def test_a_rule_without_a_device_leaves_the_entry_s_word(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Nothing more to say than the entry does: the entry says it."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    hass.data[DATA_DISCOVERY]._async_found_infrared(LG, HEARD)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == LG.device


TV_HEARD = InfraredServiceInfo(receiver=RECEIVER, device="LG TV", emitter=False)
AC_HEARD = InfraredServiceInfo(receiver=RECEIVER, device="Air conditioner")


@pytest.mark.usefixtures("infrared")
async def test_a_tv_its_integration_hears_alone_gets_a_card_without_an_emitter(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """LG sets its TV up with the receiver alone, so the card needs no emitter."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    hass.data[DATA_DISCOVERY]._async_found_infrared(LG, TV_HEARD)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == "LG TV"

    await hass.config_entries.flow.async_configure(flow["flow_id"])
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "handed_off"


@pytest.mark.usefixtures("infrared")
async def test_an_air_conditioner_gets_no_card_without_an_emitter(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """The same integration, but this device needs an emitter: no card."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    hass.data[DATA_DISCOVERY]._async_found_infrared(LG, AC_HEARD)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


BEDROOM = "infrared.bedroom_receiver"


async def _add_bedroom_receiver(hass: HomeAssistant) -> None:
    """Add a second receiver, in another room."""
    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredReceiverEntity("bedroom", name="Bedroom receiver")]
    )
    await hass.async_block_till_done()


async def _hear_lg(hass: HomeAssistant, info: InfraredServiceInfo) -> None:
    """Have a receiver hear one of LG's remotes, and wait for discovery to act."""
    hass.data[DATA_DISCOVERY]._async_found_infrared(LG, info)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)


@pytest.mark.usefixtures("infrared")
async def test_a_tv_heard_after_an_air_conditioner_without_an_emitter_gets_a_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """The air conditioner in one room cannot be set up: the TV in the other can."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG
    await _add_bedroom_receiver(hass)

    await _hear_lg(hass, AC_HEARD)
    assert discovery.flows() == []
    await _hear_lg(
        hass, InfraredServiceInfo(receiver=BEDROOM, device="LG TV", emitter=False)
    )

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == "LG TV"
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["description_placeholders"]["device"] == "LG TV"
    assert result["description_placeholders"]["receiver"] == "Bedroom receiver"


@pytest.mark.usefixtures("infrared")
async def test_the_card_goes_with_the_tv_when_only_an_air_conditioner_is_left(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """No emitter: a card for the air conditioner left would lead nowhere."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG
    await _add_bedroom_receiver(hass)

    await _hear_lg(hass, TV_HEARD)
    await _hear_lg(
        hass, InfraredServiceInfo(receiver=BEDROOM, device="Air conditioner")
    )
    assert len(discovery.flows()) == 1

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []


@pytest.mark.usefixtures("infrared")
async def test_a_card_open_when_the_tv_left_says_why_instead_of_a_dead_end(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Somebody had it open, so it stays: opened again, it says what is missing."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG
    await _add_bedroom_receiver(hass)

    await _hear_lg(hass, TV_HEARD)
    await _hear_lg(
        hass, InfraredServiceInfo(receiver=BEDROOM, device="Air conditioner")
    )
    [flow] = discovery.flows()
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["description_placeholders"]["device"] == "LG TV"

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "no_infrared_emitter"


@pytest.mark.usefixtures("infrared")
async def test_set_up_from_a_form_open_when_the_tv_left_says_why(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """The form stood open with the TV on it: set up goes with what is left."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG
    await _add_bedroom_receiver(hass)

    await _hear_lg(hass, TV_HEARD)
    await _hear_lg(
        hass, InfraredServiceInfo(receiver=BEDROOM, device="Air conditioner")
    )
    [flow] = discovery.flows()
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["description_placeholders"]["device"] == "LG TV"

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "no_infrared_emitter"


@pytest.mark.usefixtures("infrared")
async def test_set_up_from_a_form_open_when_its_only_receiver_left_is_not_a_refusal(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Nothing left to set up: the card says so, and hears the TV again later."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    await _hear_lg(hass, TV_HEARD)
    [flow] = discovery.flows()
    await hass.config_entries.flow.async_configure(flow["flow_id"])

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "not_needed"
    assert hass.data[DATA_DISCOVERY].refused == set()

    await _hear_lg(hass, TV_HEARD)
    assert len(discovery.flows()) == 1


@pytest.mark.usefixtures("infrared")
async def test_one_receiver_hearing_the_air_conditioner_after_the_tv_keeps_both(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """The remote heard last does not push out the TV on the same receiver."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    await _hear_lg(hass, TV_HEARD)
    await _hear_lg(hass, AC_HEARD)

    [flow] = discovery.flows()
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["type"] is FlowResultType.FORM
    assert result["description_placeholders"]["device"] == "LG TV"


@pytest.mark.usefixtures("infrared")
async def test_a_receiver_that_leaves_takes_everything_it_heard_along(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """The TV and the air conditioner on one receiver: both go with it."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    await _hear_lg(hass, TV_HEARD)
    await _hear_lg(hass, AC_HEARD)
    assert len(discovery.flows()) == 1

    hass.data[DATA_DISCOVERY]._async_gone(RECEIVER)  # noqa: SLF001
    await hass.async_block_till_done(wait_background_tasks=True)

    assert discovery.flows() == []
    assert hass.data[DATA_DISCOVERY].present == {}


@pytest.mark.usefixtures("emitter")
async def test_with_an_emitter_the_card_names_the_device_heard_first(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Both can be set up: the first heard, in the title and on the card."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG
    await _add_bedroom_receiver(hass)

    await _hear_lg(hass, AC_HEARD)
    await _hear_lg(
        hass, InfraredServiceInfo(receiver=BEDROOM, device="LG TV", emitter=False)
    )

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == "Air conditioner"
    result = await hass.config_entries.flow.async_configure(flow["flow_id"])
    assert result["description_placeholders"]["device"] == "Air conditioner"
    assert result["description_placeholders"]["receiver"] == "Test IR receiver"


@pytest.mark.usefixtures("infrared")
async def test_an_emitter_that_comes_later_brings_the_air_conditioner_s_card(
    hass: HomeAssistant, discovery: Discovery
) -> None:
    """Heard without one: no card. Heard again once there is one: a card."""
    hass.data[DATA_DISCOVERY].catalog[LG.domain] = LG

    await _hear_lg(hass, AC_HEARD)
    assert discovery.flows() == []

    await hass.data[DATA_COMPONENT].async_add_entities(
        [MockInfraredEmitterEntity("emitter")]
    )
    await hass.async_block_till_done()
    await _hear_lg(hass, AC_HEARD)

    [flow] = discovery.flows()
    assert flow["context"]["title_placeholders"]["device"] == "Air conditioner"
