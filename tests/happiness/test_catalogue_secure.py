"""Tests for how Spook's happiness reads the secure lens.

Each pins what Home Assistant does, not only what the reader does with it:
the issues the Supervisor, the Thread border router and the web server
raise, under which ID and key, how severe, whether they come back from a
start, and when there is nothing to raise them about.

The Supervisor is stood in for the way the up to date tests do. So are the
config entries of the border router: the reader only asks whether they are
loaded.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import pytest

import homeassistant
from homeassistant.components.http import ApiConfig
from homeassistant.config_entries import ConfigEntryDisabler, ConfigEntryState
from homeassistant.helpers import issue_registry as ir

from custom_components.spook.happiness.catalogue import (
    CAP_NOT_OKAY,
    CHECKS,
    CHECKS_BY_KEY,
    WEIGHT_AMISS,
    WEIGHT_BROKEN,
    WEIGHT_LOSS,
    Lens,
)
from custom_components.spook.happiness.gathering import async_read_home
from custom_components.spook.happiness.lasts import Lasts
from custom_components.spook.happiness.readings import CheckState, Reading
from custom_components.spook.happiness.sources.issues import async_read_issues
from custom_components.spook.happiness.sources.security import (
    APPS_UNPROTECTED,
    DOCKER_EXPOSED,
    LEAKED_PASSWORD,
    OTBR,
    OUTDATED_ENCRYPTION,
    THREAD_DEFAULT_PASSPHRASE,
    async_read_security,
)
from custom_components.spook.happiness.sources.system import (
    SUPERVISOR_UNHEALTHY,
    async_read_system,
)

from .happiness_helpers import (
    raise_issue,
    restart_the_issue_registry,
    set_up_rules,
    stand_in_entry,
    with_supervisor,
)

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from pytest_homeassistant.common import MockConfigEntry

    from homeassistant.core import HomeAssistant

CORE = Path(homeassistant.__file__).parent

FAILED = Reading(CheckState.FAILED)
PASSED = Reading(CheckState.PASSED)
IGNORED = Reading(CheckState.IGNORED, findings_ignored=1)
NOTHING_TO_LOOK_AT = Reading(CheckState.NOTHING_TO_LOOK_AT)
COULD_NOT_LOOK = Reading(CheckState.COULD_NOT_LOOK)

SECURE = {
    LEAKED_PASSWORD,
    DOCKER_EXPOSED,
    APPS_UNPROTECTED,
    THREAD_DEFAULT_PASSPHRASE,
    OUTDATED_ENCRYPTION,
}

# A Supervisor issue under a UUID of its own.
_PWNED_ISSUE: Final = "3c4d5e6f708192a3b4c5d6e7f8091a2b"

# What the Supervisor raises for each of its checks in this lens, the way
# its coordinator raises it: domain, issue ID, translation key, severity.
_FROM_THE_SUPERVISOR: Final[dict[str, tuple[str, str, ir.IssueSeverity]]] = {
    LEAKED_PASSWORD: (
        _PWNED_ISSUE,
        "issue_addon_pwned",
        ir.IssueSeverity.WARNING,
    ),
    DOCKER_EXPOSED: (
        "unhealthy_system_docker_gateway_unprotected",
        "unhealthy_docker_gateway_unprotected",
        ir.IssueSeverity.CRITICAL,
    ),
    APPS_UNPROTECTED: (
        "unsupported_system_apparmor",
        "unsupported_apparmor",
        ir.IssueSeverity.WARNING,
    ),
}


def _read(hass: HomeAssistant) -> dict[str, Reading]:
    """Return what the secure checks found."""
    return async_read_security(hass, async_read_issues(hass))


def _core(path: str) -> str:
    """Return the source of a file of the installed Home Assistant."""
    return (CORE / path).read_text()


def _issue_texts(domain: str) -> dict[str, Any]:
    """Return the issue texts an integration has, by translation key."""
    return json.loads(_core(f"components/{domain}/strings.json"))["issues"]


def _raise_from_the_supervisor(hass: HomeAssistant, key: str) -> None:
    """Raise the issue of a check, the way the Supervisor's coordinator does."""
    issue_id, translation_key, severity = _FROM_THE_SUPERVISOR[key]
    raise_issue(
        hass, "hassio", issue_id, translation_key=translation_key, severity=severity
    )


def test_the_checks_are_the_secure_lens_of_the_catalogue() -> None:
    """Test the reader is for exactly the secure checks, at their weights."""
    assert {check.key for check in CHECKS if check.lens is Lens.SECURE} == SECURE
    assert {key: CHECKS_BY_KEY[key].weight for key in SECURE} == {
        LEAKED_PASSWORD: WEIGHT_LOSS,
        DOCKER_EXPOSED: WEIGHT_LOSS,
        APPS_UNPROTECTED: WEIGHT_BROKEN,
        THREAD_DEFAULT_PASSPHRASE: WEIGHT_BROKEN,
        OUTDATED_ENCRYPTION: WEIGHT_AMISS,
    }
    assert CHECKS_BY_KEY[LEAKED_PASSWORD].cap == CAP_NOT_OKAY
    assert CHECKS_BY_KEY[DOCKER_EXPOSED].cap == CAP_NOT_OKAY


async def test_every_secure_check_reads(hass: HomeAssistant) -> None:
    """Test the reader hands back every check of the lens, and nothing else."""
    assert set(_read(hass)) == SECURE


async def test_the_home_is_read_secure_too(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Test the gathering reads the secure lens with the rest of the home."""
    repairs = await set_up_rules(hass, freezer)

    assert set(async_read_home(hass, repairs, Lasts(hass))) >= SECURE


# What the Supervisor says.


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_without_a_supervisor_nothing_to_look_at(
    hass: HomeAssistant, key: str
) -> None:
    """Test a home without a Supervisor has none of what it checks."""
    assert _read(hass)[key] == NOTHING_TO_LOOK_AT


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
@pytest.mark.parametrize(
    "supervisor", [{"loaded": False}, {"issues_read": False}], ids=["entry", "issues"]
)
async def test_a_supervisor_not_read_yet_could_not_look(
    hass: HomeAssistant, key: str, supervisor: dict[str, bool]
) -> None:
    """Test a Supervisor whose entry or issues are not there yet says nothing.

    Not even what is already in the registry: it may be gone by the time
    the Supervisor is read.
    """
    with_supervisor(hass, **supervisor)
    _raise_from_the_supervisor(hass, key)

    assert _read(hass)[key] == COULD_NOT_LOOK


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_a_supervisor_that_raised_nothing_passes(
    hass: HomeAssistant, key: str
) -> None:
    """Test a Supervisor without any of these issues passes."""
    with_supervisor(hass)

    assert _read(hass)[key] == PASSED


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_fails(hass: HomeAssistant, key: str) -> None:
    """Test each issue fails its own check, and no other in the lens."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)

    read = _read(hass)
    assert read[key] == FAILED
    assert {other for other in _FROM_THE_SUPERVISOR if read[other] == FAILED} == {key}


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_ignored(
    hass: HomeAssistant, key: str
) -> None:
    """Test an issue the user ignored is ignored, not open."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)
    ir.async_ignore_issue(hass, "hassio", _FROM_THE_SUPERVISOR[key][0], ignore=True)

    assert _read(hass)[key] == IGNORED


@pytest.mark.parametrize("key", sorted(_FROM_THE_SUPERVISOR))
async def test_what_the_supervisor_raised_is_not_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any], key: str
) -> None:
    """Test none is persistent: a start has it inactive, until raised again."""
    with_supervisor(hass)
    _raise_from_the_supervisor(hass, key)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[key] == PASSED


@pytest.mark.parametrize("translation_key", ["unhealthy", "unhealthy_privileged"])
async def test_docker_exposed_is_the_gateway_by_its_issue_id(
    hass: HomeAssistant, translation_key: str
) -> None:
    """Test the gateway is read off the issue ID, whatever the key.

    A reason Home Assistant has no text for gets the plain `unhealthy` key.
    """
    with_supervisor(hass)
    raise_issue(
        hass,
        "hassio",
        "unhealthy_system_docker_gateway_unprotected",
        translation_key=translation_key,
        severity=ir.IssueSeverity.CRITICAL,
    )

    assert _read(hass)[DOCKER_EXPOSED] == FAILED


@pytest.mark.parametrize(
    ("reason", "docker_exposed", "supervisor_unhealthy"),
    [
        ("docker_gateway_unprotected", FAILED, PASSED),
        ("privileged", PASSED, FAILED),
        ("docker", PASSED, FAILED),
        ("untrusted", PASSED, FAILED),
    ],
)
async def test_an_unhealthy_reason_counts_once(
    hass: HomeAssistant,
    reason: str,
    docker_exposed: Reading,
    supervisor_unhealthy: Reading,
) -> None:
    """Test the Docker gateway is exposed, and every other reason unhealthy.

    Never both: one issue, one check.
    """
    with_supervisor(hass)
    raise_issue(
        hass,
        "hassio",
        f"unhealthy_system_{reason}",
        translation_key=f"unhealthy_{reason}",
        severity=ir.IssueSeverity.CRITICAL,
    )
    issues = async_read_issues(hass)

    assert async_read_security(hass, issues)[DOCKER_EXPOSED] == docker_exposed
    assert async_read_system(hass, issues)[SUPERVISOR_UNHEALTHY] == (
        supervisor_unhealthy
    )


@pytest.mark.parametrize("reason", ["os_version", "privileged", "lxc"])
async def test_an_unsupported_reason_is_not_apparmor(
    hass: HomeAssistant, reason: str
) -> None:
    """Test only AppArmor leaves the apps without protection."""
    with_supervisor(hass)
    raise_issue(
        hass,
        "hassio",
        f"unsupported_system_{reason}",
        translation_key=f"unsupported_{reason}",
        severity=ir.IssueSeverity.WARNING,
    )

    assert _read(hass)[APPS_UNPROTECTED] == PASSED


def test_the_supervisor_raises_unhealthy_and_unsupported_this_way() -> None:
    """Test the IDs, keys and severities of an unhealthy and an unsupported reason.

    Both are raised again on every read of the Supervisor, and taken down
    once the reason is gone (`components/hassio/coordinator.py:332-378`).
    """
    coordinator = _core("components/hassio/coordinator.py")

    assert 'ISSUE_ID_UNHEALTHY = "unhealthy_system"' in coordinator
    assert 'ISSUE_KEY_UNHEALTHY = "unhealthy"' in coordinator
    assert 'f"{ISSUE_ID_UNHEALTHY}_{unhealthy}",' in coordinator
    assert 'translation_key = f"{ISSUE_KEY_UNHEALTHY}_{unhealthy}"' in coordinator
    assert "severity=IssueSeverity.CRITICAL," in coordinator
    assert 'f"{ISSUE_ID_UNSUPPORTED}_{unsupported}",' in coordinator
    assert "is_persistent" not in coordinator

    texts = _issue_texts("hassio")
    assert "unhealthy_docker_gateway_unprotected" in texts
    assert "unprotected and insecure" in texts["unsupported_apparmor"]["description"]


def test_privileged_is_the_supervisor_lacking_access() -> None:
    """Test `privileged` is not Docker being exposed, but the Supervisor locked out.

    And never raised as unsupported as well: only its unhealthy issue counts.
    """
    assert (
        "does not have privileged access to the docker runtime"
        in (_issue_texts("hassio")["unhealthy_privileged"]["description"])
    )
    coordinator = _core("components/hassio/coordinator.py")
    assert 'UNSUPPORTED_SKIP_REPAIR = {"privileged"}' in coordinator
    assert "for unsupported in unsupported_reasons - UNSUPPORTED_SKIP_REPAIR:" in (
        coordinator
    )


def test_the_supervisor_raises_a_leaked_password_as_a_repair() -> None:
    """Test a leaked password is one of the issues made into a repair, a warning.

    Under the UUID of the Supervisor's issue, with its key as the
    translation key (`components/hassio/coordinator.py:428-436`).
    """
    assert 'ISSUE_KEY_ADDON_PWNED = "issue_addon_pwned"' in _core(
        "components/hassio/const.py"
    )
    coordinator = _core("components/hassio/coordinator.py")
    keys_for_repairs = coordinator.partition("ISSUE_KEYS_FOR_REPAIRS = {")[2]
    assert "    ISSUE_KEY_ADDON_PWNED,\n" in keys_for_repairs.partition("}")[0]
    assert "            issue.uuid.hex,\n" in coordinator
    assert "            severity=IssueSeverity.WARNING,\n" in coordinator
    assert "            translation_key=issue.key,\n" in coordinator
    assert "issue_addon_pwned" in _issue_texts("hassio")


# A Thread network on a default secret.


def _raise_insecure_thread(hass: HomeAssistant, entry: MockConfigEntry) -> str:
    """Raise the issue, the way the border router does, and return its ID."""
    issue_id = f"insecure_thread_network_{entry.entry_id}"
    raise_issue(
        hass,
        OTBR,
        issue_id,
        config_entry_id=entry.entry_id,
        is_persistent=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="insecure_thread_network",
    )
    return issue_id


async def test_without_a_border_router_nothing_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a home without a border router has no Thread network to check."""
    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == NOTHING_TO_LOOK_AT


async def test_a_border_router_on_its_own_secret_passes(hass: HomeAssistant) -> None:
    """Test a loaded border router that raised nothing passes."""
    stand_in_entry(hass, OTBR)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == PASSED


async def test_a_border_router_on_a_default_secret_fails(hass: HomeAssistant) -> None:
    """Test the issue of a border router fails."""
    _raise_insecure_thread(hass, stand_in_entry(hass, OTBR))

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == FAILED


async def test_a_border_router_on_a_default_secret_ignored(
    hass: HomeAssistant,
) -> None:
    """Test a default secret the user ignored is ignored, not open."""
    issue_id = _raise_insecure_thread(hass, stand_in_entry(hass, OTBR))
    ir.async_ignore_issue(hass, OTBR, issue_id, ignore=True)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == IGNORED


async def test_a_border_router_not_loaded_could_not_look(hass: HomeAssistant) -> None:
    """Test a border router that did not set up has not checked its network.

    Not even when another one did.
    """
    stand_in_entry(hass, OTBR)
    stand_in_entry(hass, OTBR, ConfigEntryState.SETUP_RETRY)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == COULD_NOT_LOOK


async def test_a_default_secret_found_stays_found(hass: HomeAssistant) -> None:
    """Test a border router retrying keeps the issue it raised in this run."""
    entry = stand_in_entry(hass, OTBR, ConfigEntryState.SETUP_RETRY)
    _raise_insecure_thread(hass, entry)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == FAILED


async def test_a_disabled_border_router_nothing_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a border router the user switched off is not looked at.

    Home Assistant hides the issues of a disabled entry, and so does Spook.
    """
    entry = stand_in_entry(
        hass,
        OTBR,
        ConfigEntryState.NOT_LOADED,
        disabled_by=ConfigEntryDisabler.USER,
    )
    _raise_insecure_thread(hass, entry)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == NOTHING_TO_LOOK_AT


async def test_a_default_secret_is_not_back_from_a_restart(
    hass: HomeAssistant, hass_storage: dict[str, Any]
) -> None:
    """Test the issue is not persistent: until the router set up again, no word."""
    entry = stand_in_entry(hass, OTBR, ConfigEntryState.NOT_LOADED)
    _raise_insecure_thread(hass, entry)
    await restart_the_issue_registry(hass, hass_storage)

    assert _read(hass)[THREAD_DEFAULT_PASSPHRASE] == COULD_NOT_LOOK


def test_the_border_router_raises_a_default_secret_this_way() -> None:
    """Test the ID, key, severity and persistence the border router uses.

    Checked as an entry sets up and as its network is changed, and taken
    down once the network is on a secret of its own.
    """
    util = _core("components/otbr/util.py")
    assert 'f"insecure_thread_network_{otbrdata.entry_id}",' in util
    assert "config_entry_id=otbrdata.entry_id," in util
    assert "is_persistent=False," in util
    assert "severity=ir.IssueSeverity.WARNING," in util
    assert 'translation_key="insecure_thread_network",' in util
    assert "ir.async_delete_issue(" in util
    assert "insecure_thread_network" in _issue_texts(OTBR)

    assert "await update_issues(hass, otbrdata, dataset_tlvs)" in _core(
        "components/otbr/__init__.py"
    )
    websocket_api = _core("components/otbr/websocket_api.py")
    assert websocket_api.count("await update_issues(") == 2  # noqa: PLR2004


# Outdated encryption.


def _web_server(hass: HomeAssistant, *, use_ssl: bool) -> None:
    """Have the web server set up, the way it tells the rest of Home Assistant."""
    hass.config.api = ApiConfig("192.168.1.2", "192.168.1.2", 8123, use_ssl)


def _raise_outdated_profile(hass: HomeAssistant) -> None:
    """Raise the issue, the way the web server does."""
    raise_issue(
        hass,
        "http",
        "ssl_profile_outdated",
        is_fixable=True,
        severity=ir.IssueSeverity.WARNING,
        translation_placeholders={"profile": "modern"},
    )


async def test_a_web_server_not_set_up_could_not_look(hass: HomeAssistant) -> None:
    """Test before the web server set up, nothing is known about its SSL."""
    assert hass.config.api is None

    assert _read(hass)[OUTDATED_ENCRYPTION] == COULD_NOT_LOOK


async def test_a_web_server_without_ssl_nothing_to_look_at(
    hass: HomeAssistant,
) -> None:
    """Test a web server without SSL has no encryption to be outdated."""
    _web_server(hass, use_ssl=False)

    assert _read(hass)[OUTDATED_ENCRYPTION] == NOTHING_TO_LOOK_AT


async def test_a_web_server_on_a_current_profile_passes(hass: HomeAssistant) -> None:
    """Test a web server with SSL that raised nothing passes."""
    _web_server(hass, use_ssl=True)

    assert _read(hass)[OUTDATED_ENCRYPTION] == PASSED


async def test_a_web_server_on_an_outdated_profile_fails(hass: HomeAssistant) -> None:
    """Test the issue of the web server fails."""
    _web_server(hass, use_ssl=True)
    _raise_outdated_profile(hass)

    assert _read(hass)[OUTDATED_ENCRYPTION] == FAILED


async def test_an_outdated_profile_kept_is_ignored(hass: HomeAssistant) -> None:
    """Test keeping the profile, which ignores the issue, reads as ignored."""
    _web_server(hass, use_ssl=True)
    _raise_outdated_profile(hass)
    ir.async_ignore_issue(hass, "http", "ssl_profile_outdated", ignore=True)

    assert _read(hass)[OUTDATED_ENCRYPTION] == IGNORED


async def test_an_ssl_issue_of_something_else_is_not_the_profile(
    hass: HomeAssistant,
) -> None:
    """Test another issue of the web server about SSL is not this check."""
    _web_server(hass, use_ssl=True)
    raise_issue(hass, "http", "ssl_configured_without_configured_urls")

    assert _read(hass)[OUTDATED_ENCRYPTION] == PASSED


def test_the_web_server_raises_an_outdated_profile_this_way() -> None:
    """Test the issue is raised as the server sets up, with SSL only.

    Before it says whether it uses SSL, and from the same configuration.
    Not persistent: every start decides it again.
    """
    http = _core("components/http/__init__.py")
    issue = http.partition("def _async_update_ssl_profile_issue(")[2].partition(
        "\n\n\n"
    )[0]
    assert "CONF_SSL_CERTIFICATE not in conf" in issue
    assert "ir.async_delete_issue(hass, DOMAIN, ISSUE_SSL_PROFILE_OUTDATED)" in issue
    assert "severity=ir.IssueSeverity.WARNING," in issue
    assert "translation_key=ISSUE_SSL_PROFILE_OUTDATED," in issue
    assert "is_persistent" not in issue

    setup = http.partition("async def async_setup(")[2]
    assert setup.index("_async_update_ssl_profile_issue(hass, conf)") < setup.index(
        "hass.config.api = ApiConfig("
    )
    assert "local_ip, host, server_port, ssl_certificate is not None" in setup
    assert "ssl_certificate = conf.get(CONF_SSL_CERTIFICATE)" in setup

    assert 'ISSUE_SSL_PROFILE_OUTDATED: Final = "ssl_profile_outdated"' in _core(
        "components/http/const.py"
    )
    assert "ssl_profile_outdated" in _issue_texts("http")
    assert "self.api: ApiConfig | None = None" in _core("core_config.py")
