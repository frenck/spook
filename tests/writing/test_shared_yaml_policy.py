"""Tests for whether a YAML file is safe to share read only.

The fake secrets are glued together at run time, so no scanner mistakes this
file for one that leaks.
"""

# ruff: noqa: SLF001
# pylint: disable=protected-access
from __future__ import annotations

from unittest.mock import patch

import pytest

from custom_components.spook.writing import shared_yaml_policy
from custom_components.spook.writing.shared_yaml_policy import safe_to_share

BLUEPRINT = """\
blueprint:
  name: Motion light
  domain: automation
  source_url: https://github.com/home-assistant/core/blob/0123456789abcdef0123456789abcdef01234567/motion_light.yaml
  input:
    motion_entity:
      name: Motion sensor
      selector:
        entity:
          filter:
            - domain: binary_sensor
    api_key:
      name: API key
      selector:
        text:
          type: password
triggers:
  - trigger: state
    entity_id: !input motion_entity
    to: "on"
actions:
  - action: rest_command.notify
    data:
      api_key: !input api_key
      message: "{{ trigger.to_state.name }} saw motion"
"""

THEME = """\
midnight:
  primary-color: "#5294E2"
  token-color: "#ff0000"
  card-mod-theme: midnight
  modes:
    dark:
      secondary-text-color: "#a0a0a0"
"""

DASHBOARD = """\
title: Home
views:
  - title: Overview
    path: overview
    cards:
      - type: entities
        entities:
          - light.kitchen
          - entity: sensor.outside_temperature
            name: Outside
      - type: iframe
        url: https://www.home-assistant.io/
      - type: markdown
        content: >
          It is {{ states('sensor.outside_temperature') }} degrees, and the
          password for the guest Wi-Fi is on the fridge.
"""


@pytest.mark.parametrize(
    "text",
    [
        pytest.param(BLUEPRINT, id="blueprint"),
        pytest.param(THEME, id="theme"),
        pytest.param(DASHBOARD, id="dashboard"),
        pytest.param("\ufeffname: Start with a byte order mark\n", id="bom"),
        pytest.param("---\nname: explicit start\n...\n", id="explicit_document"),
        pytest.param("%YAML 1.1\n---\nname: version directive\n", id="yaml_directive"),
        pytest.param("password: !input password\n", id="password_from_input"),
        pytest.param("password:\n", id="empty_password"),
        pytest.param('token: ""\n', id="empty_token"),
        pytest.param("password: ~\n", id="null_password"),
        pytest.param("count: !!int 3\nname: !!str yes\n", id="core_tags"),
        pytest.param("tokens: 3\n", id="plural_token_word_is_a_count"),
        pytest.param("message: 'Use a token to sign in'\n", id="token_in_prose"),
        pytest.param("url: https://example.com/path@v2\n", id="at_in_path"),
    ],
)
def test_accepts(text: str) -> None:
    """Ordinary themes, dashboards and blueprints are fine to share."""
    assert safe_to_share(text)


def _github_token() -> str:
    return "ghp" + "_" + "A1b2C3d4" * 5


def _jwt() -> str:
    return ".".join(("eyJ" + "hbGciOiJIUzI1", "eyJ" + "zdWIiOiIxMjM0", "c2lnbmF0dXJl"))


@pytest.mark.parametrize(
    "text",
    [
        # Secrets and environment variables are never expanded, only refused.
        pytest.param("password: !secret wifi_password\n", id="secret_tag"),
        pytest.param("home: !env_var HOME\n", id="env_var_tag"),
        pytest.param("cards: !include cards.yaml\n", id="include"),
        pytest.param("views: !include_dir_list views\n", id="include_dir_list"),
        pytest.param("data: !include_dir_merge_named data\n", id="include_dir_merge"),
        pytest.param("blob: !!binary aGVsbG8=\n", id="binary"),
        pytest.param("x: !!python/object/apply:os.system [ls]\n", id="python_tag"),
        pytest.param("x: !custom thing\n", id="unknown_tag"),
        pytest.param("x: ! thing\n", id="non_specific_tag"),
        pytest.param("%TAG !e! !\n---\nx: !e!secret pw\n", id="tag_directive"),
        pytest.param("x: !input {a: 1}\n", id="input_on_mapping"),
        # Aliases and anchors.
        pytest.param("a: &one 1\nb: *one\n", id="alias"),
        pytest.param("a: &one 1\n", id="anchor"),
        pytest.param("a: &x [1]\nb: [*x, *x]\n", id="alias_bomb"),
        # Literal credentials under a credential key.
        pytest.param("password: hunter2\n", id="password"),
        pytest.param("db_password: hunter2\n", id="suffixed_password"),
        pytest.param("accessToken: abc123\n", id="camel_case_token"),
        pytest.param("api-key: abc123\n", id="api_key"),
        pytest.param("client_secret: abc\n", id="client_secret"),
        pytest.param("webhook_id: kitchen-motion\n", id="webhook_id"),
        pytest.param("tokens:\n  token: [abc]\n", id="credentials_in_sequence"),
        pytest.param("password: '{{ states(\"x\") }}'\n", id="templated_password"),
        # Recognizable secrets anywhere, comments included.
        pytest.param(f"note: {_github_token()}\n", id="github_token"),
        pytest.param(f"# {_github_token()}\nname: x\n", id="token_in_comment"),
        pytest.param(f"header: {_jwt()}\n", id="jwt"),
        pytest.param(
            "key: |\n  -----BEGIN OPENSSH " + "PRIVATE KEY-----\n  abc\n",
            id="private_key",
        ),
        pytest.param("id: AKIA" + "ABCDEFGHIJKLMNOP\n", id="aws"),
        pytest.param("x: Bearer " + "abcdefghijklmnop1234\n", id="bearer"),
        pytest.param("x: sk-" + "ant-" + "a" * 24 + "\n", id="llm_key"),
        pytest.param("url: mqtt://user:pass@broker.local\n", id="url_userinfo"),
        pytest.param("url: https://x.io/?access_token=abcd1234\n", id="url_token"),
        pytest.param(
            "url: http://homeassistant.local:8123/api/webhook/abcdefgh1234\n",
            id="webhook_url",
        ),
        pytest.param(
            "url: https://hooks.slack.com/services/T0/B0/x\n", id="slack_webhook"
        ),
        # Characters that do not belong in a text file.
        pytest.param("name: a\x00b\n", id="nul"),
        pytest.param("name: a\x1bb\n", id="escape"),
        pytest.param("name: a\u202eb\n", id="bidi_override"),
        pytest.param("name: a\ufeffb\n", id="bom_in_the_middle"),
        # Malformed or odd structure.
        pytest.param("a: [1, 2\n", id="unclosed_flow"),
        pytest.param("a: b: c\n", id="bad_mapping"),
        pytest.param("a: 1\n---\nb: 2\n", id="two_documents"),
        pytest.param("? [a, b]\n: c\n", id="complex_key"),
        pytest.param("!!str a: b\n", id="tagged_key"),
        pytest.param("", id="empty"),
        pytest.param("  \n# only a comment\n", id="only_a_comment"),
    ],
)
def test_refuses(text: str) -> None:
    """Anything that may carry a secret, or is too odd, is not shared."""
    assert not safe_to_share(text)


def test_refuses_what_is_not_text() -> None:
    """Bytes and other objects are not text to judge."""
    assert not safe_to_share(b"name: x\n")  # type: ignore[arg-type]
    assert not safe_to_share(None)  # type: ignore[arg-type]


def test_refuses_too_large() -> None:
    """Past the size cap, nothing is parsed."""
    text = "a: " + "x" * shared_yaml_policy._MAX_CHARACTERS + "\n"
    with patch.object(shared_yaml_policy.yaml, "parse") as parse:
        assert not safe_to_share(text)
    parse.assert_not_called()


def test_refuses_too_deep() -> None:
    """Nesting past the depth cap is refused."""
    depth = shared_yaml_policy._MAX_DEPTH + 1
    assert not safe_to_share("[" * depth + "]" * depth + "\n")
    assert safe_to_share("[" * 8 + "]" * 8 + "\n")


def test_refuses_too_many_events() -> None:
    """A file with more nodes than the cap is refused."""
    with patch.object(shared_yaml_policy, "_MAX_EVENTS", 20):
        assert not safe_to_share("".join(f"- {index}\n" for index in range(30)))
        assert safe_to_share("- 1\n- 2\n")


def test_says_nothing(caplog: pytest.LogCaptureFixture) -> None:
    """Refusing logs nothing, so a secret is never echoed."""
    secret = "hunter2-very-" + "secret"
    assert not safe_to_share(f"password: {secret}\n")
    assert not safe_to_share(f"a: [{secret}\n")
    assert secret not in caplog.text
    assert not caplog.records


@pytest.mark.parametrize(
    "text",
    [
        "blueprint:\n  input:\n    api_key:\n      default: sensitive\n",
        "password: {value: sensitive}",
        "name: example\n# password = sensitive",
    ],
)
def test_indirect_credentials(text: str) -> None:
    """Refuse credentials in blueprint defaults, value wrappers and comments."""
    assert not safe_to_share(text)
