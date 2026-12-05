"""Spook - Your homie."""

from typing import Final

DOMAIN: Final = "spook_recurring_task"

CONF_INTERVAL: Final = "interval"
CONF_LAST_DONE: Final = "last_done"
CONF_REPEAT: Final = "repeat"
CONF_SOURCE: Final = "source"

# Keeps the rhythm: a task done late is due again on the day it would have
# been anyway. Bins out every Tuesday stays on Tuesday.
REPEAT_EVERY: Final = "every"
# Starts counting when done: change the filter 90 days after the last time.
REPEAT_AFTER_DONE: Final = "after_done"

ATTR_LAST_DONE: Final = "last_done"
