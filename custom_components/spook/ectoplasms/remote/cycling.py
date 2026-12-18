"""Spook - Your homie. Stepping a remote to its next or previous activity."""

from __future__ import annotations

from homeassistant.components.remote import (
    DOMAIN,
    RemoteEntity,
    RemoteEntityFeature,
    RemoteServiceArgument,
)

from ...controls.cycling import AbstractCycleService, Setting

# Home Assistant has no action of its own to pick an activity: choosing one
# is `remote.turn_on` with an `activity`, which hands it to the remote's
# `async_turn_on` without a look at its list. The check on the options is
# the only one an activity gets on the way. It also turns the remote on:
# on a hub, choosing an activity is how you start it.
#
# `remote.turn_on` itself takes any remote. The feature is what makes a
# remote say which activities it has and which one is running, and without
# those there is nothing to step.
ACTIVITY = Setting(
    current="current_activity",
    values="activity_list",
    method="async_turn_on",
    argument=RemoteServiceArgument.ACTIVITY,
    features=(RemoteEntityFeature.ACTIVITY,),
)


class AbstractRemoteCycleService(AbstractCycleService[RemoteEntity]):
    """Shared half of stepping a remote through its activities."""

    domain = DOMAIN
    setting = ACTIVITY
