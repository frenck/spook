"""Spook - Your homie. What an entry of the discovery catalog may say.

One schema, for two readers. Spook validates every entry with it when it
loads the catalog, and `script/generate_discovery_schema.py` turns it into
`catalog.schema.json`, for editors to check an entry while it is written.

Closed everywhere: a key the schema does not know is an error, not ignored.
That includes anything that would run code or ask a device. Adding that is a
new `schema_version`, on purpose, never a field that crept in.

Only probatio here, no Home Assistant: the script loads this file on its own.
"""

from __future__ import annotations

from typing import Final

import probatio

SCHEMA_VERSION: Final = 1

# The protocols the catalog knows. One more is a listener, its own checks,
# and its own rule here.
PROTOCOL_ZEROCONF: Final = "zeroconf"
PROTOCOL_DHCP: Final = "dhcp"

# How sure a rule is, from the research behind the catalog: (a) the matcher
# alone is exact, (b) one of the checks below makes it exact. The other two
# classes, a device that has to be asked and a rule that is not safe, never
# make it into the catalog.
CLASS_EXACT: Final = "a"
CLASS_CHECKED: Final = "b"

# The checks a zeroconf rule can add to its matcher. Each one only reads the
# announcement, it never asks the device anything.
CHECK_NAME_EQUALS: Final = "name_equals"
CHECK_PROPERTY_EQUALS: Final = "property_equals"
CHECK_PROPERTY_PRESENT: Final = "property_present"

_TEXT = probatio.All(str, probatio.Length(min=1))

# Home Assistant compares names and property values in lower case, and so
# does Spook. A pattern with a capital in it can never match.
_LOWER_CASE_PATTERN = probatio.All(str, probatio.Match(r"^[^A-Z]+$"))

_ZEROCONF_CHECK = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_NAME_EQUALS,
            probatio.Required("value"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_PROPERTY_EQUALS,
            probatio.Required("key"): _TEXT,
            probatio.Required("value"): str,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_PROPERTY_PRESENT,
            probatio.Required("key"): _TEXT,
        }
    ),
)

# Home Assistant's own matcher for zeroconf, the one a manifest has.
_ZEROCONF_MATCH = probatio.Schema(
    {
        probatio.Required("type"): probatio.All(
            str, probatio.Match(r"^_[A-Za-z0-9-]+\._(tcp|udp)\.local\.$")
        ),
        probatio.Optional("name"): _LOWER_CASE_PATTERN,
        probatio.Optional("properties"): probatio.All(
            {_TEXT: _LOWER_CASE_PATTERN}, probatio.Length(min=1)
        ),
    }
)

# A rule that is exact on its matcher has no checks, one that is not has at
# least one. Two shapes, so a rule cannot claim to be one and look like the
# other.
_ZEROCONF_RULE = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_ZEROCONF,
            probatio.Required("match"): _ZEROCONF_MATCH,
            probatio.Required("class"): CLASS_EXACT,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_ZEROCONF,
            probatio.Required("match"): _ZEROCONF_MATCH,
            probatio.Required("require"): probatio.All(
                [_ZEROCONF_CHECK], probatio.Length(min=1)
            ),
            probatio.Required("class"): CLASS_CHECKED,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
)

# Home Assistant's own matcher for DHCP, the one a manifest has, with one
# difference: the MAC address is not optional. A host name is whatever the
# device, or the person who set it up, wants it to be. Only the address block
# a maker registered says who made the device, so a rule starts from that: at
# least the whole block, never part of it. Home Assistant writes addresses in
# capitals without separators, and so does a rule.
_DHCP_MATCH = probatio.Schema(
    {
        probatio.Required("macaddress"): probatio.All(
            str, probatio.Match(r"^[0-9A-F]{12}$|^[0-9A-F]{6,11}\*$")
        ),
        probatio.Optional("hostname"): _LOWER_CASE_PATTERN,
    }
)

# Nothing to check on top of a DHCP matcher yet: what a device asks for an
# address with is its address and its name, and the matcher reads both
# already. So a DHCP rule is exact on its matcher, or it is not in the catalog.
_DHCP_RULE = probatio.Schema(
    {
        probatio.Required("protocol"): PROTOCOL_DHCP,
        probatio.Required("match"): _DHCP_MATCH,
        probatio.Required("class"): CLASS_EXACT,
        probatio.Optional("evidence"): _TEXT,
    }
)

# What was read upstream to decide the entry is right, so the nightly check
# can tell when it changed.
_REVIEWED = probatio.Schema(
    {
        probatio.Required("ref"): _TEXT,
        probatio.Required("manifest_sha256"): probatio.All(
            str, probatio.Match(r"^[0-9a-f]{64}$")
        ),
        probatio.Required("config_flow_sha256"): probatio.All(
            str, probatio.Match(r"^[0-9a-f]{64}$")
        ),
        probatio.Required("date"): probatio.All(
            str, probatio.Match(r"^\d{4}-\d{2}-\d{2}$")
        ),
        probatio.Required("by"): _TEXT,
        probatio.Required("evidence"): _TEXT,
    }
)

CATALOG_ENTRY: Final = probatio.Schema(
    {
        probatio.Optional("$schema"): str,
        probatio.Required("schema_version"): SCHEMA_VERSION,
        probatio.Required("domain"): probatio.All(
            str, probatio.Match(r"^[a-z0-9]+(_[a-z0-9]+)*$")
        ),
        probatio.Required("repository"): probatio.All(
            str, probatio.Match(r"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$")
        ),
        probatio.Required("name"): _TEXT,
        probatio.Required("device"): _TEXT,
        probatio.Required("reviewed"): _REVIEWED,
        probatio.Required("rules"): probatio.All(
            [probatio.Any(_ZEROCONF_RULE, _DHCP_RULE)], probatio.Length(min=1)
        ),
        probatio.Optional("left_out"): [_TEXT],
    }
)
