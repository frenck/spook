"""Spook - Your homie. What an automation or script would do right now, run nowhere.

A dry run walks the steps of an automation or script the way a run takes
them, and executes none of them. Per step it says what a run would see and
do: the conditions with the values they saw, the branch taken, the call
with its data rendered and the entities it reaches, and per entity whether
the call would change it. That is the idempotency check: run it in your
head, and see whether a second run would change anything.

Home Assistant has no mode that runs without acting. Its own script run
acts at every step, and the service registry is one object for the whole
house, so neither is borrowed or patched. Spook walks the configuration
itself and only uses the parts of Home Assistant that cannot act: config
validation, the condition checkers, template rendering,
`async_prepare_call_from_config`, target resolution, the schemas of the
actions and `ScriptRunVariables`.

What the walk cannot know, it says it cannot know, with why, and never
guesses. Every step kind the walk does not take yet ends the walk as
`cannot_tell`.

Safe by what it holds, not by a promise: nothing in this package imports
anything that acts. A test reads every module of it and fails on a name that
could, like `async_call` or `Script`.
"""

from __future__ import annotations

from .run import DryRunError, async_dry_run, kind_of

__all__ = ["DryRunError", "async_dry_run", "kind_of"]
