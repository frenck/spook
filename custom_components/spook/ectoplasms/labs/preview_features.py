"""Spook - Your homie. What the Labs actions and tools share.

Home Assistant Labs keeps the preview features: what integrations offer to
try before it is done, each switched on or off by hand on its Labs page.
The actions and the tools switch them with the same checks, from here.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from homeassistant.components.labs import (
    async_is_preview_feature_enabled,
    async_update_preview_feature,
)
from homeassistant.components.labs.const import LABS_DATA
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError

from ...const import DOMAIN, LOGGER
from ...system.backups import async_get_backup_manager
from ..backup.managing import known_backup_ids, new_backup_id

if TYPE_CHECKING:
    from homeassistant.components.labs.models import LabPreviewFeature
    from homeassistant.core import HomeAssistant

LABS_DOMAIN: Final = "labs"


@dataclass(frozen=True, slots=True, kw_only=True)
class Switched:
    """What switching a preview feature did."""

    #: Whether the preview feature is now as asked, and was not before.
    changed: bool
    #: Whether a backup was made first. One can be made without a change:
    #: when somebody switched it on the Labs page during the backup.
    backup_made: bool = False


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
        raise ServiceValidationError(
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
    that fails leaves the preview feature off, and so does one that did not
    land whole: not stored in every location, or without an app or folder.
    Home Assistant does not raise for those.
    """
    if (manager := async_get_backup_manager(hass)) is None:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key="labs_backup_not_available",
            translation_placeholders={"preview_feature": feature.full_key},
        )

    known_before = known_backup_ids(manager)
    try:
        await manager.async_create_automatic_backup()
        new_backup_id(manager, known_before)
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
) -> Switched:
    """Switch a preview feature on or off, and say what that did.

    One that already is as asked is left alone: Labs would store it again
    and tell every integration it changed, and some reload on that. No
    backup either, then: nothing changes to need one. That comes first, so
    a call that changes nothing never fails.

    Only one the Labs page shows can be switched on, or nobody could see
    it is on, nor switch it off there. Switching one off is always fine.
    """
    feature = _find(hass, key)

    if is_enabled(hass, feature) == enabled:
        return Switched(changed=False)

    if enabled and not is_shown(hass, feature):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="labs_preview_feature_not_loaded",
            translation_placeholders={
                "preview_feature": feature.full_key,
                "integration": feature.domain,
            },
        )

    # Only before switching one on, as Labs itself does.
    backup_made = False
    if enabled and create_backup:
        await _async_back_up_first(hass, feature)
        backup_made = True

        # A backup takes minutes. Somebody may have switched it on the Labs
        # page meanwhile, and then there is nothing left to switch.
        if is_enabled(hass, feature):
            return Switched(changed=False, backup_made=True)

    await async_update_preview_feature(
        hass, feature.domain, feature.preview_feature, enabled
    )
    return Switched(changed=True, backup_made=backup_made)
