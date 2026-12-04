"""Spook - Your homie. What the Labs actions and tools share.

Home Assistant Labs keeps the preview features: what integrations offer to
try before it is done, each switched on or off by hand on its Labs page.
The actions and the tools switch them with the same checks, from here.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_update_preview_feature,
)
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.exceptions import HomeAssistantError

from ...backups import async_get_backup_manager
from ...const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from homeassistant.components.labs.models import LabPreviewFeature
    from homeassistant.core import HomeAssistant

LABS_DOMAIN: Final = "labs"


def preview_features(hass: HomeAssistant) -> dict[str, LabPreviewFeature]:
    """Return every preview feature Labs knows, by its full key.

    Labs has no public way to list them, so this reads its data, as its own
    `labs/list` websocket command does. Labs fills it once, when it sets up,
    from the manifest of every integration: set up or not, built in or
    custom.
    """
    return hass.data[LABS_DATA].preview_features


def is_enabled(hass: HomeAssistant, feature: LabPreviewFeature) -> bool:
    """Return whether this preview feature is on."""
    return async_is_preview_feature_enabled(
        hass, feature.domain, feature.preview_feature
    )


def is_shown(hass: HomeAssistant, feature: LabPreviewFeature) -> bool:
    """Return whether the Labs page shows this preview feature.

    It shows only those of the integrations that are set up.
    """
    return feature.domain in hass.config.components


def _find(hass: HomeAssistant, key: str) -> LabPreviewFeature:
    """Return the preview feature with this full key, or raise."""
    if (feature := preview_features(hass).get(key)) is None:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="labs_preview_feature_not_found",
            translation_placeholders={"preview_feature": key},
        )
    return feature


def _backup_failed(feature: LabPreviewFeature, err: Exception) -> HomeAssistantError:
    """Return the error for a backup that failed, naming what went wrong."""
    return HomeAssistantError(
        translation_domain=DOMAIN,
        translation_key="labs_backup_failed",
        translation_placeholders={
            "preview_feature": feature.full_key,
            "error": str(err) or type(err).__name__,
        },
    )


async def _async_back_up_first(hass: HomeAssistant, feature: LabPreviewFeature) -> None:
    """Make an automatic backup, as the Labs page does when asked to.

    With the automatic backup settings, and waiting for it to be done. One
    that fails leaves the preview feature off.
    """
    if (manager := async_get_backup_manager(hass)) is None:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="labs_backup_not_available",
            translation_placeholders={"preview_feature": feature.full_key},
        )

    try:
        await manager.async_create_automatic_backup()
    except HomeAssistantError as err:
        raise _backup_failed(feature, err) from err
    # Labs' own page catches whatever the backup raises, and so does this:
    # an error nobody saw coming still leaves the preview feature off, and
    # says so in words. The log keeps where it came from.
    # pylint: disable-next=broad-exception-caught
    except Exception as err:
        LOGGER.exception(
            "Unexpected error making the backup before switching on %s",
            feature.full_key,
        )
        raise _backup_failed(feature, err) from err


async def async_set_preview_feature(
    hass: HomeAssistant, key: str, *, enabled: bool, create_backup: bool = False
) -> bool:
    """Switch a preview feature on or off. Return whether it changed.

    One that already is as asked is left alone: Labs would store it again
    and tell every integration it changed, and some reload on that. No
    backup either, then: nothing changes to need one. That comes first, so
    a call that changes nothing never fails.

    Only one the Labs page shows can be switched on, or nobody could see
    it is on, nor switch it off there. Switching one off is always fine.
    """
    feature = _find(hass, key)

    if is_enabled(hass, feature) == enabled:
        return False

    if enabled and not is_shown(hass, feature):
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="labs_preview_feature_not_loaded",
            translation_placeholders={
                "preview_feature": feature.full_key,
                "integration": feature.domain,
            },
        )

    # Only before switching one on, as Labs itself does.
    if enabled and create_backup:
        await _async_back_up_first(hass, feature)

        # A backup takes minutes. Somebody may have switched it on the Labs
        # page meanwhile, and then there is nothing left to switch.
        if is_enabled(hass, feature):
            return False

    await async_update_preview_feature(
        hass, feature.domain, feature.preview_feature, enabled
    )
    return True
