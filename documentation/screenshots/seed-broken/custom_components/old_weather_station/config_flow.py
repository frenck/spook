"""The setup of the old weather station, which nobody ever opens."""

from homeassistant.config_entries import ConfigFlow


class OldWeatherStationConfigFlow(ConfigFlow, domain="old_weather_station"):
    """Never used."""
