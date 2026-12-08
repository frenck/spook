"""Spook - Your homie."""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
import os
from pathlib import Path
import shutil
import sys
from typing import TYPE_CHECKING, Any, Final

import voluptuous as vol

from homeassistant import config as conf_util, loader
from homeassistant.const import CONF_PACKAGES
from homeassistant.core import DOMAIN as HOMEASSISTANT_DOMAIN
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.util.yaml import Secrets

from ..const import LOGGER, SPOOK_ROOT

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.loader import Integration


MARKETPLACE: Final = "marketplace"

# Spook's own folder. It links its sub integrations into `custom_components`
# whether they are used or not: they are part of Spook, not an install.
SPOOK_FOLDER: Final = SPOOK_ROOT


def _named_in_yaml(config: Mapping[str, Any]) -> set[str]:
    """Return every integration the YAML configuration sets up.

    As a domain of its own, like `my_integration:`, and as a platform under
    another one, like `sensor: - platform: my_integration`. Read from the
    YAML and not from what loaded: a setup that failed leaves nothing
    behind, while the integration is not unused, it is broken. Packages
    too, as written: Home Assistant leaves an integration it cannot load
    out of what it merges, and a package with a mistake in it altogether.
    """
    sections = [config]
    core = config.get(HOMEASSISTANT_DOMAIN)
    packages = core.get(CONF_PACKAGES) if isinstance(core, Mapping) else None
    if isinstance(packages, Mapping):
        sections.extend(
            package for package in packages.values() if isinstance(package, Mapping)
        )

    named: set[str] = set()
    for section in sections:
        # A key that is no domain, like one with a space at the end or one
        # that is not text, has Home Assistant drop it, or the package it
        # is in. Spook reads the rest all the same.
        domains: set[str] = set()
        for key in section:
            try:
                domains.add(cv.domain_key(key))
            except vol.Invalid:
                continue

        platforms = conf_util.extract_platform_integrations(section, domains)
        named |= domains.union(*platforms.values())

    return named


def _read_yaml_configuration(config_dir: str) -> dict[str, Any]:
    """Return the YAML configuration as written, secrets filled in.

    This does I/O. Packages are not merged: merging leaves out what Home
    Assistant cannot load, and logs it again at every look.
    """
    return conf_util.load_yaml_config_file(
        os.path.join(config_dir, conf_util.YAML_CONFIG_FILE),  # noqa: PTH118
        Secrets(Path(config_dir)),
    )


async def async_used_custom_integrations(
    hass: HomeAssistant, custom_integrations: Mapping[str, Integration]
) -> set[str] | None:
    """Return every integration something uses, or None when Spook cannot tell.

    What has a config entry that is not ignored, a disabled one too. What is
    loaded, or set up from YAML. What has its code imported: set up as a
    platform, or only used for a trigger or condition, which Home Assistant
    imports without setting the integration up. And whatever one of those
    names as a dependency or an after dependency.

    None when the YAML configuration cannot be read: that is no reason to
    call anything unused.
    """
    try:
        config = await hass.async_add_executor_job(
            _read_yaml_configuration, hass.config.config_dir
        )
    except HomeAssistantError, OSError:
        return None

    # Built-in integrations count too: what they name as a dependency
    # can be a custom integration that takes the place of a built-in
    # one. Whatever has a config entry, is loaded, or is set up in YAML,
    # also when that did not work out.
    used = _named_in_yaml(config)
    used.update(hass.config_entries.async_domains(include_disabled=True))
    used.update(domain for domain in hass.config.components if "." not in domain)
    used.update(
        domain
        for domain, integration in custom_integrations.items()
        if integration.pkg_path in sys.modules
    )

    # Through dependencies, until nothing new turns up. A name the
    # loader does not know leads nowhere.
    needing = set(used)
    while needing:
        integrations = await loader.async_get_integrations(hass, needing)
        needing = set()
        for integration in integrations.values():
            if not isinstance(integration, loader.Integration):
                continue

            needed = {*integration.dependencies, *integration.after_dependencies}
            needing |= needed - used
            used |= needed

    return used


def marketplace_installs(hass: HomeAssistant) -> dict[str, Any] | None:
    """Return the Marketplace repository of each integration it installed.

    By domain. The way Home Assistant's own frontend tells one from a folder
    copied by hand: installed, of the integration category, with the same
    domain. Empty without the Marketplace loaded. None for a Marketplace
    Spook cannot read, which may well own any folder.
    """
    if not (entries := hass.config_entries.async_loaded_entries(MARKETPLACE)):
        return {}

    try:
        return {
            repository.data.domain: repository
            for repository in entries[0].runtime_data.repositories.list_installed
            if repository.data.category == "integration" and repository.data.domain
        }
    except AttributeError:
        LOGGER.debug("Spook could not read what the Marketplace installed")
        return None


class FolderRemoval(StrEnum):
    """How removing the folder of a custom integration went."""

    REMOVED = "removed"
    GONE = "gone"
    REFUSED = "refused"
    FAILED = "failed"


def _may_remove(config_dir: str, folder: Path) -> bool:
    """Return whether Spook may remove this folder of a custom integration.

    This does I/O. Only a folder or a link right in `custom_components` of
    the configuration, the way the loader found it. Never Spook's own, nor a
    link pointing into it: Spook links its sub integrations in from there.
    """
    custom_components = (Path(config_dir) / "custom_components").resolve()
    if folder.parent.resolve() != custom_components:
        return False

    spook_folder = SPOOK_FOLDER.resolve()
    target = folder.resolve()
    if target.is_relative_to(spook_folder) or spook_folder.is_relative_to(target):
        return False

    return folder.is_symlink() or folder.is_dir()


def remove_custom_integration_folder(config_dir: str, folder: Path) -> FolderRemoval:
    """Remove the folder of a custom integration, if it is one Spook may remove.

    This does I/O. A link is removed, and what it points at is left alone,
    wherever that is.
    """
    if not folder.exists(follow_symlinks=False):
        return FolderRemoval.GONE

    if not _may_remove(config_dir, folder):
        return FolderRemoval.REFUSED

    try:
        if folder.is_symlink():
            folder.unlink()
        else:
            shutil.rmtree(folder)
    except FileNotFoundError:
        # Removed by somebody else while Spook was at it.
        return FolderRemoval.GONE
    except OSError:
        LOGGER.exception("Spook could not remove the folder %s", folder)
        return FolderRemoval.FAILED

    return FolderRemoval.REMOVED
