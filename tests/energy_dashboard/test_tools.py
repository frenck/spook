"""Tests for what the energy tools read of the energy dashboard."""

from __future__ import annotations

from custom_components.spook.energy_dashboard.tools import (
    DEVICE_PLACES,
    on_dashboard,
    place_words,
)


def test_heat_devices_are_on_the_dashboard() -> None:
    """Test a heat device counts as on the dashboard, without being a place to add.

    Home Assistant 2027.1 has heat devices. A meter there is on the energy
    dashboard all the same, so it is not added again somewhere else.
    """
    found = on_dashboard(
        {"device_consumption_heat": [{"stat_consumption": "sensor.radiator"}]}
    )

    assert found == {"sensor.radiator": {"heat_device"}}
    assert place_words("heat_device") == "an individual heat device"
    assert "heat_device" not in DEVICE_PLACES
