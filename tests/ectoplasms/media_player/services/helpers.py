"""Media players the media player action tests share."""

# pylint: disable=wrong-import-order
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.components.media_player import (
    MediaPlayerEntity,
    MediaPlayerEntityFeature,
    MediaPlayerState,
)
from homeassistant.config_entries import ConfigEntry, ConfigFlow
from homeassistant.const import Platform
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import (
    MockConfigEntry,
    MockModule,
    MockPlatform,
    mock_config_flow,
    mock_integration,
    mock_platform,
)

if TYPE_CHECKING:
    import asyncio
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import (
        AddConfigEntryEntitiesCallback,
    )


async def async_setup_media_players(
    hass: HomeAssistant,
    *players: MediaPlayerEntity,
    parallel_updates: int = 0,
    domain: str = "fake",
) -> None:
    """Set up these media players, from an integration of their own.

    Or from one by the name of a real one, for what Spook does differently
    for that integration.
    """
    assert await async_setup_component(hass, "homeassistant", {})

    async def _setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
        await hass.config_entries.async_forward_entry_setups(
            entry, [Platform.MEDIA_PLAYER]
        )

    async def _setup_platform(
        _hass: HomeAssistant,
        _entry: ConfigEntry,
        add: AddConfigEntryEntitiesCallback,
    ) -> None:
        add(list(players))

    mock_integration(hass, MockModule(domain, async_setup_entry=_setup_entry))
    mock_platform(hass, f"{domain}.config_flow")
    platform = MockPlatform(async_setup_entry=_setup_platform)
    if parallel_updates:
        platform.PARALLEL_UPDATES = parallel_updates  # type: ignore[attr-defined]
    mock_platform(hass, f"{domain}.media_player", platform)

    class _Flow(ConfigFlow, domain=domain):
        """A config flow that does nothing."""

    with mock_config_flow(domain, _Flow):
        entry = MockConfigEntry(domain=domain)
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()


# What a speaker plays before an announcement.
MUSIC = "spotify:playlist:sunday"

SPEAKER = (
    MediaPlayerEntityFeature.PLAY_MEDIA
    | MediaPlayerEntityFeature.VOLUME_SET
    | MediaPlayerEntityFeature.VOLUME_MUTE
)


# A player's own attributes, and the handles a test pulls on it.
class Speaker(MediaPlayerEntity):  # pylint: disable=too-many-instance-attributes
    """A speaker that writes down what it was told, and plays when the test says."""

    _attr_should_poll = False

    def __init__(
        self,
        name: str,
        volume: float | None,
        *,
        features: MediaPlayerEntityFeature = SPEAKER,
        state: MediaPlayerState = MediaPlayerState.IDLE,
    ) -> None:
        """Initialize the speaker, idle unless told otherwise."""
        self._attr_name = name
        self._attr_unique_id = name
        self._attr_supported_features = features
        self._attr_state = state
        self._attr_volume_level = volume
        self._attr_is_volume_muted = False
        self._attr_media_content_id = (
            MUSIC if state == MediaPlayerState.PLAYING else None
        )
        self.told: list[tuple[Any, ...]] = []
        # What it does when it is told to play: say it plays, or say nothing,
        # the way a speaker playing a clip on the side does.
        self.says_it_plays = True
        self.refuses: Exception | None = None
        # What it was handed besides, like an announcement volume of its own.
        self.extra: dict[str, Any] | None = None
        # Takes a volume, and then says it failed, once.
        self.fails_after_setting: Exception | None = None
        # Held up on setting a volume, until the test sets it.
        self.gate: asyncio.Event | None = None

    async def async_set_volume_level(self, volume: float) -> None:
        """Take the volume, once the test lets it, when it holds it up."""
        if (gate := self.gate) is not None:
            await gate.wait()

        self.told.append(("volume", volume))
        self._attr_volume_level = volume
        self.async_write_ha_state()

        fails, self.fails_after_setting = self.fails_after_setting, None
        if isinstance(fails, Exception):
            raise fails

    async def async_mute_volume(self, mute: bool) -> None:  # noqa: FBT001
        """Mute or unmute, the volume left where it is."""
        self.told.append(("mute", mute))
        self._attr_is_volume_muted = mute
        self.async_write_ha_state()

    async def async_play_media(
        self, media_type: str, media_id: str, **kwargs: Any
    ) -> None:
        """Play it, or refuse to."""
        self.told.append(("play", media_type, media_id, kwargs.get("announce")))
        self.extra = kwargs.get("extra")
        if self.refuses is not None:
            raise self.refuses

        if self.says_it_plays:
            # What it was playing is put away first, the way most players do.
            if self.state == MediaPlayerState.PLAYING:
                self.show(MediaPlayerState.IDLE, None)
            self.show(MediaPlayerState.PLAYING, media_id)

    def show(
        self, state: MediaPlayerState, content: str | None, title: str | None = None
    ) -> None:
        """Say it is in a state, playing something, or nothing."""
        self._attr_state = state
        self._attr_media_content_id = content
        self._attr_media_title = title
        self.async_write_ha_state()

    def turn_knob(self, volume: float) -> None:
        """Have somebody turn it up or down on the speaker itself."""
        self._attr_volume_level = volume
        self.async_write_ha_state()

    def finish(self) -> None:
        """Be done playing, the way a speaker goes idle at the end."""
        self.show(MediaPlayerState.IDLE, None)

    def drop_off(self) -> None:
        """Go out of reach, the way a speaker losing its connection does."""
        self._attr_available = False
        self.async_write_ha_state()

    def come_back(self) -> None:
        """Come back within reach, at the volume it had."""
        self._attr_available = True
        self.async_write_ha_state()
