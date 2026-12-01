"""Spook - Your homie."""

DOMAIN = "spook_read_only"

# Something that is either secured or not: locked, or closed. Every other
# state it reports, jammed and opening included, is not secured, and the copy
# says so by being on.
SECURED_STATES = {
    "cover": "closed",
    "lock": "locked",
    "valve": "closed",
}

# Something that is on or off, and nothing in between.
ON_OFF_DOMAINS = (
    "fan",
    "humidifier",
    "input_boolean",
    "light",
    "siren",
    "switch",
)

SOURCE_DOMAINS = [*SECURED_STATES, *ON_OFF_DOMAINS]

# The source's own state, as it said it: the in-between ones, like jammed or
# opening, that a binary sensor cannot show by itself.
ATTR_SOURCE_STATE = "source_state"
