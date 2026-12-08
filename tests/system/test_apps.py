"""Tests for what Spook's app tools share: finding an app, and its secrets."""

from __future__ import annotations

from typing import Any

from aiohasupervisor import SupervisorError
from aiohasupervisor.models import StoreAddon
import pytest

from custom_components.spook.system.apps import (
    MASK,
    app_translations,
    close_matches,
    contains_mask,
    describe_options,
    find_app,
    human_bytes,
    mask_options,
    secret_values,
    supervisor_failure,
    supervisor_message,
)

# A schema the way the Supervisor turns an app's own into one for the UI.
SCHEMA: list[dict[str, Any]] = [
    {"name": "username", "required": True, "type": "string"},
    {"name": "password", "required": True, "type": "string", "format": "password"},
    {"name": "api_token", "optional": True, "type": "string"},
    {
        "name": "port",
        "required": True,
        "type": "integer",
        "lengthMin": 1.0,
        "lengthMax": 65535.0,
    },
    {
        "name": "log_level",
        "optional": True,
        "type": "select",
        "options": ["debug", "info", "warning"],
    },
    {
        "name": "pin",
        "optional": True,
        "type": "string",
        "lengthMin": 4.0,
        "lengthMax": 8.0,
    },
    {
        "name": "logins",
        "type": "schema",
        "optional": True,
        "multiple": True,
        "schema": [
            {"name": "username", "required": True, "type": "string"},
            {
                "name": "password",
                "required": True,
                "type": "string",
                "format": "password",
            },
        ],
    },
    {
        "name": "mqtt",
        "type": "schema",
        "optional": True,
        "multiple": False,
        "schema": [
            {"name": "server", "optional": True, "type": "string", "format": "url"},
            {
                "name": "secret_phrase",
                "required": True,
                "type": "string",
            },
        ],
    },
    {
        "name": "passwords",
        "required": True,
        "multiple": True,
        "type": "string",
        "format": "password",
    },
]

VALUES: dict[str, Any] = {
    "username": "frenck",
    "password": "hunter2",
    "api_token": "abc123",
    "port": 1883,
    "log_level": "info",
    "pin": "!secret door_pin",
    "logins": [
        {"username": "one", "password": "first"},
        {"username": "two", "password": ""},
    ],
    "mqtt": {"server": "mqtt://broker", "secret_phrase": "open sesame"},
    "passwords": ["a", "b"],
    "leftover": {"key": "not in the schema"},
}


def _store_app(slug: str, name: str) -> StoreAddon:
    """Return an app in the store."""
    return StoreAddon.from_dict(
        {
            "advanced": False,
            "available": True,
            "build": False,
            "description": "",
            "homeassistant": None,
            "icon": False,
            "logo": False,
            "name": name,
            "repository": "core",
            "slug": slug,
            "stage": "stable",
            "update_available": False,
            "url": None,
            "version_latest": "1.0.0",
            "version": None,
            "arch": [],
            "documentation": False,
            "installed": False,
        }
    )


APPS = [
    _store_app("core_mosquitto", "Mosquitto broker"),
    _store_app("core_ssh", "Terminal & SSH"),
    _store_app("a0d7b954_ssh", "Advanced SSH & Web Terminal"),
]


def test_masking_hides_every_secret() -> None:
    """Test passwords, nested and in lists, and named secrets are masked."""
    masked = mask_options(VALUES, SCHEMA)

    assert masked == {
        "username": "frenck",
        "password": MASK,
        "api_token": MASK,
        "port": 1883,
        "log_level": "info",
        # A reference into secrets.yaml is a name, not the secret.
        "pin": "!secret door_pin",
        "logins": [
            {"username": "one", "password": MASK},
            {"username": "two", "password": ""},
        ],
        "mqtt": {"server": "mqtt://broker", "secret_phrase": MASK},
        "passwords": [MASK, MASK],
        "leftover": {"key": MASK},
    }


def test_masking_leaves_what_was_read_alone() -> None:
    """Test the values read stay as they were, for writing them back."""
    before = repr(VALUES)

    mask_options(VALUES, SCHEMA)

    assert repr(VALUES) == before


def test_a_mask_is_found_anywhere() -> None:
    """Test a masked value sent back is caught, however deep it is."""
    assert contains_mask(mask_options(VALUES, SCHEMA))
    assert contains_mask({"logins": [{"password": MASK}]})
    assert not contains_mask(VALUES)


@pytest.mark.parametrize(
    "name",
    [
        "apiToken",
        "accessToken",
        "privateKey",
        "networkKey",
        "APIKey",
        "api_key",
        "pass",
        "user_pass",
        "pwd",
        "pin",
        "tokens",
        "passwords",
        "secrets",
        "keys",
        "credentials",
        "mqttpassword",
        "client-secret",
    ],
)
def test_masking_finds_secrets_by_name(name: str) -> None:
    """Test an option named like a secret is masked, however it is spelled."""
    assert mask_options({name: "hunter2"}, None) == {name: MASK}


@pytest.mark.parametrize(
    ("name", "value"),
    [
        # About a secret, not one.
        ("password_length", 12),
        ("password_length", "12"),
        ("key_layout", "us"),
        ("token_file", "/ssl/token"),
        # A switch, or a number: nothing to hide.
        ("require_password", True),
        ("gpio_pin", 17),
        # Meant to be handed out.
        ("authorized_keys", ["ssh-ed25519 AAAA"]),
        ("public_key", "ssh-ed25519 AAAA"),
        # Nothing like a secret in it.
        ("keyboard", "us"),
        ("bypass", "yes"),
    ],
)
def test_masking_leaves_what_is_no_secret(name: str, value: Any) -> None:
    """Test an option only near a secret by name is shown as it is."""
    assert mask_options({name: value}, None) == {name: value}


def test_schema_password_is_masked_whatever_its_value() -> None:
    """Test the schema's word wins over the value: a password is a password."""
    schema = [{"name": "code", "type": "integer", "format": "password"}]

    assert mask_options({"code": 1234}, schema) == {"code": MASK}


def test_masking_a_secret_group_whole() -> None:
    """Test everything under a group named like a secret is masked."""
    masked = mask_options(
        {
            "credentials": {"user": "frenck", "pass": "hunter2", "enabled": True},
            "tokens": [{"name": "laptop", "value": "abc123"}],
            "logins": [{"username": "one", "password": "first"}],
        },
        None,
    )

    assert masked == {
        "credentials": {"user": MASK, "pass": MASK, "enabled": True},
        "tokens": [{"name": MASK, "value": MASK}],
        # Not named like a secret itself: only its password is one.
        "logins": [{"username": "one", "password": MASK}],
    }


def test_a_secret_group_is_described_masked() -> None:
    """Test the fields of a group named like a secret are masked in its rows."""
    schema = [
        {
            "name": "credentials",
            "type": "schema",
            "optional": True,
            "schema": [
                {"name": "user", "required": True, "type": "string"},
                {"name": "pass", "required": True, "type": "string"},
            ],
        }
    ]

    rows = describe_options(
        {"credentials": {"user": "frenck", "pass": "hunter2"}}, schema, {}
    )

    fields = rows[0]["fields"]
    assert [(row["name"], row["value"], row["secret"]) for row in fields] == [
        ("user", MASK, True),
        ("pass", MASK, True),
    ]


@pytest.mark.parametrize(
    ("message", "said"),
    [
        (
            (
                "App core_x has invalid options: Missing option 'keyfile' in root "
                "in X (core_x). Got {'password': 'hunter2', 'keyfile': None}"
            ),
            (
                "App core_x has invalid options: Missing option 'keyfile' in root "
                "in X (core_x)"
            ),
        ),
        # More than one reason: one per line, each with what it checked.
        (
            (
                "expected int @ data['port']. Got 'hunter2'\n"
                "not a valid value @ data['mode']. Got {'password': 'hunter2'}"
            ),
            "expected int @ data['port']; not a valid value @ data['mode']",
        ),
        # Cut at 500 by voluptuous: nothing of it stays.
        (
            "bad. Got {'password': 'hunter2', 'filler': '" + "x" * 500 + "...",
            "bad",
        ),
        ("Disk full", "Disk full"),
    ],
)
def test_supervisor_message_cuts_what_it_checked(message: str, said: str) -> None:
    """Test what the Supervisor quotes of the options never comes through."""
    assert supervisor_message(message) == said


def test_supervisor_message_masks_a_known_secret() -> None:
    """Test a secret still in what is left is masked, the second line."""
    assert (
        supervisor_message("Unknown user hunter2 in X", {"hunter2", "ab"})
        == f"Unknown user {MASK} in X"
    )


def test_supervisor_failure_leaks_no_secret() -> None:
    """Test a Supervisor failure that quotes the options shows none of them."""
    result = supervisor_failure(
        SupervisorError(
            "App core_x has invalid options: Missing option 'keyfile'. "
            "Got {'password': 'hunter2'}"
        ),
        "set the app's options",
    )

    assert result.error
    assert "Missing option 'keyfile'" in result.data["error"]
    assert "hunter2" not in repr(result.data)


def test_secret_values_are_what_masking_hides() -> None:
    """Test the raw secrets are the values masking hides, nothing else."""
    assert secret_values(VALUES, SCHEMA) == {
        "hunter2",
        "abc123",
        "first",
        "open sesame",
        "a",
        "b",
        "not in the schema",
    }


def test_options_are_described() -> None:
    """Test every option says what it is, what it may be, and its value."""
    required_but_empty: list[str] = []
    words = {
        "port": {"name": "Port", "description": "Where it listens."},
        "logins": {
            "name": "Logins",
            "fields": {"password": {"name": "Password"}},
        },
    }

    rows = {
        row["name"]: row
        for row in describe_options(
            {**VALUES, "username": ""},
            SCHEMA,
            words,
            required_but_empty=required_but_empty,
        )
    }

    assert rows["port"] == {
        "name": "port",
        "title": "Port",
        "description": "Where it listens.",
        "type": "integer",
        "required": True,
        "min": 1,
        "max": 65535,
        "value": 1883,
    }
    assert rows["pin"]["min_length"] == 4  # noqa: PLR2004
    assert rows["log_level"]["choices"] == ["debug", "info", "warning"]
    assert rows["password"]["secret"] is True
    assert rows["password"]["value"] == MASK
    assert rows["logins"]["fields"][0][1] == {
        "name": "password",
        "title": "Password",
        "type": "string",
        "required": True,
        "format": "password",
        "secret": True,
        "value": MASK,
    }
    assert rows["mqtt"]["fields"][1]["value"] == MASK
    assert rows["leftover"] == {
        "name": "leftover",
        "in_schema": False,
        "value": {"key": MASK},
    }
    assert required_but_empty == ["username", "logins[1].password"]


def test_translations_fall_back_to_english() -> None:
    """Test the house language, its base, then English, then nothing."""
    translations = {
        "en": {"configuration": {"port": {"name": "Port"}}},
        "nl": {"configuration": {"port": {"name": "Poort"}}},
    }

    assert app_translations(translations, "nl")["port"]["name"] == "Poort"
    assert app_translations(translations, "nl-BE")["port"]["name"] == "Poort"
    assert app_translations(translations, "de")["port"]["name"] == "Port"
    assert not app_translations({}, "de")
    assert not app_translations({"fr": {}}, "de")


@pytest.mark.parametrize(
    ("reference", "slug"),
    [
        ("core_ssh", "core_ssh"),
        ("CORE_SSH", "core_ssh"),
        ("  mosquitto broker ", "core_mosquitto"),
        ("Advanced SSH & Web Terminal", "a0d7b954_ssh"),
    ],
)
def test_find_app_by_slug_or_name(reference: str, slug: str) -> None:
    """Test an app is found by its slug, or by its name in any case."""
    found = find_app(APPS, reference)

    assert found is not None
    assert found.slug == slug


def test_unknown_app_has_close_matches() -> None:
    """Test an app not found is answered with what is named like it."""
    assert find_app(APPS, "mosquitto") is None
    assert close_matches(APPS, "mosquitto") == [
        {"slug": "core_mosquitto", "name": "Mosquitto broker"}
    ]
    assert close_matches(APPS, "core_shh") == [
        {"slug": "core_ssh", "name": "Terminal & SSH"}
    ]
    assert close_matches(APPS, "zigbee") == []


@pytest.mark.parametrize(
    ("count", "text"),
    [
        (0, "0 B"),
        (512, "512 B"),
        (1536, "1.5 KiB"),
        (10 * 1024**2, "10.0 MiB"),
        (3 * 1024**3 // 2, "1.5 GiB"),
        (2 * 1024**5, "2048.0 TiB"),
    ],
)
def test_human_bytes(count: int, text: str) -> None:
    """Test bytes are counted the way the Supervisor's panel counts them."""
    assert human_bytes(count) == text
