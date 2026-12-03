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

# Version 2 adds Home Assistant's own integrations, heard over infrared.
# An entry of version 1 is still read as it always was.
SCHEMA_VERSION: Final = 2

# The protocols the catalog knows. One more is a listener, its own checks,
# and its own rule here.
PROTOCOL_BLUETOOTH: Final = "bluetooth"
PROTOCOL_ZEROCONF: Final = "zeroconf"
PROTOCOL_SSDP: Final = "ssdp"
PROTOCOL_APPS: Final = "apps"
PROTOCOL_DHCP: Final = "dhcp"
PROTOCOL_INFRARED: Final = "infrared"

# What one card stands for. Per device is the default: a card for each one
# that announces itself. Per integration is for an integration whose own
# setup takes them all in one go, like a mesh or an account: one card,
# however many announce themselves, gone once the integration has an entry.
CARD_DEVICE: Final = "device"
CARD_INTEGRATION: Final = "integration"

# How sure a rule is, from the research behind the catalog: (a) the matcher
# alone is exact, (b) one of the checks below makes it exact. The other two
# classes, a device that has to be asked and a rule that is not safe, never
# make it into the catalog.
CLASS_EXACT: Final = "a"
CLASS_CHECKED: Final = "b"

# The checks a zeroconf rule can add to its matcher. Each one only reads the
# announcement, it never asks the device anything. Exact, unlike the matcher:
# capitals count, except in a host name, where DNS ignores them.
CHECK_NAME_EQUALS: Final = "name_equals"
CHECK_NAME_STARTS_WITH: Final = "name_starts_with"
CHECK_PROPERTY_EQUALS: Final = "property_equals"
CHECK_PROPERTY_PRESENT: Final = "property_present"
CHECK_PROPERTY_PART: Final = "property_part"
CHECK_PROPERTY_SHAPE: Final = "property_shape"
CHECK_HOSTNAME_STARTS_WITH: Final = "hostname_starts_with"
CHECK_ADDRESS: Final = "address"

# The checks an SSDP rule can add, on a field of the device's description.
CHECK_FIELD_SHAPE: Final = "field_shape"

# The checks a Bluetooth rule can add. They run once Home Assistant's own
# Bluetooth matched the advertisement, on what it advertised.
CHECK_ADDRESS_STARTS_WITH: Final = "address_starts_with"
CHECK_NAME_ENDS_WITH_ADDRESS: Final = "name_ends_with_address"
CHECK_SERVICE_DATA_BYTE: Final = "service_data_byte"
CHECK_RSSI_AT_LEAST: Final = "rssi_at_least"

# What a value can be made of, for the shape checks. A closed list instead of
# a pattern: a pattern is a program, and one written badly can keep Home
# Assistant busy for seconds on a single announcement. `digits` is one or
# more of 0 to 9, a `mac` twelve hex digits, bare or in six pairs with `:` or
# `-` between them.
SHAPE_DIGITS: Final = "digits"
SHAPE_MAC: Final = "mac"

# What the address check asks of the address Home Assistant hands the flow.
ADDRESS_IPV4: Final = "ipv4"

# The checks an apps rule can add. They read the message an app left with
# the Supervisor, never ask the app anything. The values of its config are
# often secrets, a token for one: a check only looks whether a key has one.
CHECK_APP_SLUG: Final = "app_slug"
CHECK_CONFIG_PRESENT: Final = "config_present"

# The kinds of an infrared rule, from the research behind them. F: an air
# conditioner sends its whole state with a checksum on every press, so one
# frame its integration decodes is enough. A: an address only one maker
# uses, and a few distinct commands from its code table. B: an address more
# makers use, so more commands, one of them a command only that maker has.
# Any of them can have a `device`, for a rule that finds something else than
# the entry's other rules do: an LG air conditioner, or an LG TV. And
# `emitter` false, for a device its integration sets up with the receiver
# alone, like LG's TV, whose buttons it hears as events. Left out, the
# integration needs an emitter to send its commands through.
KIND_FRAME: Final = "F"
KIND_ADDRESS: Final = "A"
KIND_EXCLUSIVE: Final = "B"

# The decoders of `infrared-protocols`, the library Home Assistant ships,
# that a rule can name: a class in a module of its `commands` package. A
# closed list, by name: an entry never names code to run, only picks from
# what Spook knows. A decoder the running Home Assistant does not have
# turns its rule off.
INFRARED_FRAME_DECODERS: Final = {
    "DaikinAcFrames": "daikin_ac",
    "FujitsuAcCommand": "fujitsu_ac",
    "FujitsuAcFixedCommand": "fujitsu_ac",
    "GreeAcCommand": "gree_ac",
    "LgAcCommand": "lg_ac",
    "LgAcFixedCommand": "lg_ac",
}
INFRARED_ADDRESS_DECODERS: Final = {
    "NECCommand": "nec",
    "RC6Command": "rc6",
    "Samsung32Command": "samsung",
    "SonyCommand": "sony",
}

# The code tables of `infrared-protocols` a rule can take its commands from:
# a class in a module of its `codes` package, as `<module>.<class>`. The same
# tables the integrations send their commands from.
INFRARED_CODE_TABLES: Final = (
    "benq.projector.BenQProjectorCode",
    "edifier.r1280db.EdifierR1280DBCode",
    "edifier.r1280t.EdifierR1280TCode",
    "edifier.r1380db.EdifierR1380DBCode",
    "edifier.r1700bt_2017.EdifierR1700BT2017Code",
    "edifier.r1700bt_pre_2017.EdifierR1700BTPre2017Code",
    "edifier.r1700bts.EdifierR1700BTsCode",
    "edifier.r2000db.EdifierR2000DBCode",
    "edifier.r2600.EdifierR2600Code",
    "edifier.r2730db.EdifierR2730DBCode",
    "edifier.rc20g.EdifierRC20GCode",
    "edifier.rc80b.EdifierRC80BCode",
    "edifier.s3000pro.EdifierS3000ProCode",
    "edifier.s360db.EdifierS360DBCode",
    "lg.tv.LGTVCode",
    "nad.amplifier.NADAmplifierCode",
    "nad.cd.NADCDCode",
    "nad.tape.NADTapeCode",
    "nad.tuner.NADTunerCode",
    "philips.tv.PhilipsTVCode",
    "samsung.tv.SamsungTVCode",
)

_TEXT = probatio.All(str, probatio.Length(min=1))

# The keys Home Assistant's SSDP discovery looks a matcher up by. A matcher
# without one of them never matches anything there, so it never does here.
SSDP_PRIMARY_KEYS: Final = (
    "manufacturer",
    "st",
    "deviceType",
    "nt",
    "manufacturerURL",
)

# Home Assistant compares names and property values in lower case, and so
# does Spook. A pattern with a capital in it can never match.
_LOWER_CASE_PATTERN = probatio.All(str, probatio.Match(r"^[^A-Z]+$"))

_SHAPE = probatio.In([SHAPE_DIGITS, SHAPE_MAC])

_ZEROCONF_CHECK = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_NAME_EQUALS,
            probatio.Required("value"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_NAME_STARTS_WITH,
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
    # The value split on a separator: the part at an index has to be there,
    # and be more than spaces.
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_PROPERTY_PART,
            probatio.Required("key"): _TEXT,
            probatio.Required("separator"): _TEXT,
            probatio.Required("index"): probatio.All(int, probatio.Range(min=0)),
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_PROPERTY_SHAPE,
            probatio.Required("key"): _TEXT,
            probatio.Required("shape"): _SHAPE,
        }
    ),
    # Home Assistant hands a host name over as the device announced it, DNS
    # ignores capitals in it, so Spook does too.
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_HOSTNAME_STARTS_WITH,
            probatio.Required("value"): probatio.All(
                _TEXT, probatio.Match(r"^[^A-Z]+$")
            ),
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_ADDRESS,
            probatio.Required("value"): ADDRESS_IPV4,
        }
    ),
)

# Home Assistant's own matcher for zeroconf, the one a manifest has.
# Underscores inside the service name are fine: Home Assistant browses
# those as well (`_philipstv_rpc._tcp.local.`), zeroconf only rejects
# them in strict mode, which browsing does not use.
_ZEROCONF_MATCH = probatio.Schema(
    {
        probatio.Required("type"): probatio.All(
            str, probatio.Match(r"^_[A-Za-z0-9-][A-Za-z0-9_-]*\._(tcp|udp)\.local\.$")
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

# Home Assistant's own matcher for SSDP, the one a manifest has: a header of
# the announcement or a field of the device's description, and the value it
# must have, exactly. With at least one of the keys it is looked up by,
# spelled the way Home Assistant spells it.
_SSDP_MATCH = probatio.All(
    {probatio.Match(r"^[A-Za-z_][A-Za-z0-9_.-]*$"): _TEXT},
    probatio.Any(
        *(
            probatio.Schema({probatio.Required(key): str}, extra=probatio.ALLOW_EXTRA)
            for key in SSDP_PRIMARY_KEYS
        )
    ),
)

# The shape of a field of the device's description, by its key exactly as
# written: a flow reads the description as a plain mapping.
_SSDP_CHECK = probatio.Schema(
    {
        probatio.Required("check"): CHECK_FIELD_SHAPE,
        probatio.Required("key"): _TEXT,
        probatio.Required("shape"): _SHAPE,
    }
)

# Exact on its matcher, or exact with its checks. `device` is for a rule that
# finds something else than the entry's other rules do.
_SSDP_RULE = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_SSDP,
            probatio.Required("match"): _SSDP_MATCH,
            probatio.Required("class"): CLASS_EXACT,
            probatio.Optional("device"): _TEXT,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_SSDP,
            probatio.Required("match"): _SSDP_MATCH,
            probatio.Required("require"): probatio.All(
                [_SSDP_CHECK], probatio.Length(min=1)
            ),
            probatio.Required("class"): CLASS_CHECKED,
            probatio.Optional("device"): _TEXT,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
)

# Home Assistant's own matcher for Bluetooth, the one a manifest has, matched
# by Home Assistant's own code. Names are matched as they are, capitals and
# all. Bluetooth turns away a name pattern with a wildcard in its first three
# characters, as too broad, and so does Spook.
_BLUETOOTH_LOCAL_NAME = probatio.All(str, probatio.Match(r"^[^*?\[]{3}"))
_BLUETOOTH_UUID = probatio.All(
    str,
    probatio.Match(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"),
)
_BLUETOOTH_MANUFACTURER_ID = probatio.All(int, probatio.Range(min=0, max=0xFFFF))
_BLUETOOTH_DATA_START = probatio.All(
    [probatio.All(int, probatio.Range(min=0, max=0xFF))], probatio.Length(min=1)
)

# A matcher with nothing but `connectable` in it matches every device in
# range. So each one names at least one thing the device advertises: four
# shapes for that. The start of the manufacturer data only means something
# next to the manufacturer it belongs to, so only the first shape has it.
_BLUETOOTH_MATCH = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("manufacturer_id"): _BLUETOOTH_MANUFACTURER_ID,
            probatio.Optional("manufacturer_data_start"): _BLUETOOTH_DATA_START,
            probatio.Optional("local_name"): _BLUETOOTH_LOCAL_NAME,
            probatio.Optional("service_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("service_data_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("connectable"): bool,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("local_name"): _BLUETOOTH_LOCAL_NAME,
            probatio.Optional("service_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("service_data_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("connectable"): bool,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("service_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("service_data_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("connectable"): bool,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("service_data_uuid"): _BLUETOOTH_UUID,
            probatio.Optional("connectable"): bool,
        }
    ),
)

_BLUETOOTH_BYTE = probatio.All(int, probatio.Range(min=0, max=0xFF))

_BLUETOOTH_CHECK = probatio.Any(
    # The start of the address, the way Home Assistant writes one: capitals,
    # with colons, like `E2:15:`.
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_ADDRESS_STARTS_WITH,
            probatio.Required("value"): probatio.All(
                str, probatio.Match(r"^([0-9A-F]{2}:){1,5}([0-9A-F]{2})?$")
            ),
        }
    ),
    # The name ends with the device's own address, without its colons, in
    # any case. A name copied over to another device does not.
    probatio.Schema({probatio.Required("check"): CHECK_NAME_ENDS_WITH_ADDRESS}),
    # The service data of a UUID has one of the values at an index, and is
    # at least `min_length` bytes long.
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_SERVICE_DATA_BYTE,
            probatio.Required("uuid"): _BLUETOOTH_UUID,
            probatio.Required("index"): probatio.All(
                int, probatio.Range(min=0, max=0xFF)
            ),
            probatio.Required("values"): probatio.All(
                [_BLUETOOTH_BYTE], probatio.Length(min=1)
            ),
            probatio.Optional("min_length"): probatio.All(
                int, probatio.Range(min=1, max=0xFF)
            ),
        }
    ),
    # A signal at least this strong, in dBm, like a flow that takes a weak
    # one for a neighbour's device.
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_RSSI_AT_LEAST,
            probatio.Required("value"): probatio.All(
                int, probatio.Range(min=-127, max=20)
            ),
        }
    ),
)

# Exact on Home Assistant's matcher alone, or exact with Spook's checks on
# top of it.
_BLUETOOTH_RULE = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_BLUETOOTH,
            probatio.Required("match"): _BLUETOOTH_MATCH,
            probatio.Required("class"): CLASS_EXACT,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_BLUETOOTH,
            probatio.Required("match"): _BLUETOOTH_MATCH,
            probatio.Required("require"): probatio.All(
                [_BLUETOOTH_CHECK], probatio.Length(min=1)
            ),
            probatio.Required("class"): CLASS_CHECKED,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
)

_APPS_CHECK = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_APP_SLUG,
            probatio.Required("value"): probatio.All(
                str, probatio.Match(r"^[a-z0-9_]+$")
            ),
        }
    ),
    probatio.Schema(
        {
            probatio.Required("check"): CHECK_CONFIG_PRESENT,
            probatio.Required("key"): _TEXT,
        }
    ),
)

# What an app names when it tells the Supervisor about itself: the service,
# which is the domain of the integration it wants. The schema cannot say it
# equals the entry's own domain; loading the entry does.
_APPS_MATCH = probatio.Schema(
    {probatio.Required("service"): probatio.All(str, probatio.Match(r"^[a-z0-9_]+$"))}
)

# The app names the integration itself, so the service alone is exact. A
# rule that needs more, like the app it must come from, has its checks.
_APPS_RULE = probatio.Any(
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_APPS,
            probatio.Required("match"): _APPS_MATCH,
            probatio.Required("class"): CLASS_EXACT,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
    probatio.Schema(
        {
            probatio.Required("protocol"): PROTOCOL_APPS,
            probatio.Required("match"): _APPS_MATCH,
            probatio.Required("require"): probatio.All(
                [_APPS_CHECK], probatio.Length(min=1)
            ),
            probatio.Required("class"): CLASS_CHECKED,
            probatio.Optional("evidence"): _TEXT,
        }
    ),
)

# Only ever false: needing an emitter is what a rule says by leaving it out.
_NO_EMITTER = probatio.All(bool, False)  # noqa: FBT003

_INFRARED_FRAME_RULE = probatio.Schema(
    {
        probatio.Required("protocol"): PROTOCOL_INFRARED,
        probatio.Required("kind"): KIND_FRAME,
        probatio.Required("match"): {
            probatio.Required("decoders"): probatio.All(
                [probatio.In(sorted(INFRARED_FRAME_DECODERS))],
                probatio.Length(min=1),
            ),
        },
        probatio.Optional("device"): _TEXT,
        probatio.Optional("emitter"): _NO_EMITTER,
        probatio.Required("evidence"): _TEXT,
    }
)

# An address as the decoder hands it over, in hex: `0x7C87` for NAD, `0x07`
# for a Samsung television. Not the bytes on the air: Samsung sends `07 07`.
_INFRARED_ADDRESS = probatio.All(str, probatio.Match(r"^0x[0-9A-F]{1,4}$"))

_INFRARED_ADDRESS_MATCH = {
    probatio.Required("decoder"): probatio.In(sorted(INFRARED_ADDRESS_DECODERS)),
    probatio.Required("address"): _INFRARED_ADDRESS,
    probatio.Required("codes"): probatio.All(
        [probatio.In(INFRARED_CODE_TABLES)], probatio.Length(min=1)
    ),
}

# How many distinct commands from the code table before a card. One pressed
# button never is enough: plenty of makers share a command or two.
_INFRARED_ADDRESS_RULE = probatio.Schema(
    {
        probatio.Required("protocol"): PROTOCOL_INFRARED,
        probatio.Required("kind"): KIND_ADDRESS,
        probatio.Required("match"): _INFRARED_ADDRESS_MATCH,
        probatio.Required("commands"): probatio.All(int, probatio.Range(min=2, max=3)),
        probatio.Optional("device"): _TEXT,
        probatio.Optional("emitter"): _NO_EMITTER,
        probatio.Required("evidence"): _TEXT,
    }
)

# `exclusive` names the commands of the table only this maker has, by their
# name in the table: at least one of them has to be among the ones heard.
_INFRARED_EXCLUSIVE_RULE = probatio.Schema(
    {
        probatio.Required("protocol"): PROTOCOL_INFRARED,
        probatio.Required("kind"): KIND_EXCLUSIVE,
        probatio.Required("match"): {
            **_INFRARED_ADDRESS_MATCH,
            probatio.Required("exclusive"): probatio.All(
                [probatio.All(str, probatio.Match(r"^[A-Z][A-Z0-9_]*$"))],
                probatio.Length(min=1),
            ),
        },
        probatio.Required("commands"): 3,
        probatio.Optional("device"): _TEXT,
        probatio.Optional("emitter"): _NO_EMITTER,
        probatio.Required("evidence"): _TEXT,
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
        # Any other file of the integration the evidence cites, like a helper
        # the discovery step calls, by its path next to `manifest.json`. Never
        # the two above: a second hash for them would take their place.
        probatio.Optional("other_files_sha256"): probatio.All(
            {
                probatio.All(
                    _TEXT, probatio.NotIn(["manifest.json", "config_flow.py"])
                ): probatio.All(str, probatio.Match(r"^[0-9a-f]{64}$"))
            },
            probatio.Length(min=1),
        ),
        probatio.Required("date"): probatio.All(
            str, probatio.Match(r"^\d{4}-\d{2}-\d{2}$")
        ),
        probatio.Required("by"): _TEXT,
        probatio.Required("evidence"): _TEXT,
    }
)

_DOMAIN = probatio.All(str, probatio.Match(r"^[a-z0-9]+(_[a-z0-9]+)*$"))

# An integration from the Marketplace, found the ways Home Assistant finds
# devices. Spook installs it once somebody asks.
_MARKETPLACE_ENTRY = probatio.Schema(
    {
        probatio.Optional("$schema"): str,
        probatio.Required("schema_version"): probatio.In([1, SCHEMA_VERSION]),
        probatio.Required("domain"): _DOMAIN,
        probatio.Required("repository"): probatio.All(
            str, probatio.Match(r"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$")
        ),
        probatio.Required("name"): _TEXT,
        probatio.Required("device"): _TEXT,
        probatio.Optional("card"): probatio.In([CARD_DEVICE, CARD_INTEGRATION]),
        probatio.Required("reviewed"): _REVIEWED,
        probatio.Required("rules"): probatio.All(
            [_ZEROCONF_RULE, _SSDP_RULE, _BLUETOOTH_RULE, _DHCP_RULE, _APPS_RULE],
            probatio.Length(min=1),
        ),
        probatio.Optional("left_out"): [_TEXT],
    }
)

# An integration Home Assistant has built in, for a device its own discovery
# cannot hear: over infrared, a remote control. Nothing to install, so no
# repository: `reviewed` is about Home Assistant's own code, at a release.
_BUILT_IN_ENTRY = probatio.Schema(
    {
        probatio.Optional("$schema"): str,
        probatio.Required("schema_version"): SCHEMA_VERSION,
        probatio.Required("domain"): _DOMAIN,
        probatio.Required("name"): _TEXT,
        probatio.Required("device"): _TEXT,
        probatio.Required("reviewed"): _REVIEWED,
        probatio.Required("rules"): probatio.All(
            [_INFRARED_FRAME_RULE, _INFRARED_ADDRESS_RULE, _INFRARED_EXCLUSIVE_RULE],
            probatio.Length(min=1),
        ),
        probatio.Optional("left_out"): [_TEXT],
    }
)

CATALOG_ENTRY: Final = probatio.Any(_MARKETPLACE_ENTRY, _BUILT_IN_ENTRY)
