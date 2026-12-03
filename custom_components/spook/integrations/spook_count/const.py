"""Spook - Your homie."""

DOMAIN = "spook_count"

# What to count: entities, devices, areas, floors and labels, the way an
# action targets them.
CONF_TARGET = "target"

# Narrow down what the target found. Given without a target, the domains are
# the selection themselves: every light in the home.
CONF_DOMAINS = "domains"
CONF_DEVICE_CLASSES = "device_classes"

# When an entity in the selection counts.
CONF_RULE = "rule"
CONF_STATES = "states"
CONF_NUMBER = "number"

RULE_STATE = "state"
RULE_ABOVE = "above"
RULE_BELOW = "below"
RULE_UNAVAILABLE = "unavailable"
RULES = [RULE_STATE, RULE_ABOVE, RULE_BELOW, RULE_UNAVAILABLE]

# The entities that count right now. Not `entity_id`: that one says "I am a
# group of these", and a count is not.
ATTR_ENTITIES = "entities"
