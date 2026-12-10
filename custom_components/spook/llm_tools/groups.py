"""Spook - Your homie. The groups and kinds of Spook's tools for AI agents.

Apart from `llm_tools/base.py` on purpose: that one only imports on a Home
Assistant new enough for the tools, and Spook's settings and the panel know
the groups on any.
"""

from __future__ import annotations

from enum import StrEnum


class ToolGroup(StrEnum):
    """What a tool is about, for somebody to switch a whole group off at once.

    Forever once shipped, each of them: Spook's settings keep the groups
    that are off by these keys, and the panel asks for them by name.
    """

    REPAIRS_AND_IDEAS = "repairs_and_ideas"
    HOME_AT_A_GLANCE = "home_at_a_glance"
    XRAY = "xray"
    ORGANIZING = "organizing"
    AUTOMATIONS = "automations"
    DASHBOARDS = "dashboards"
    ENERGY = "energy"
    APPS_AND_UPDATES = "apps_and_updates"
    PEOPLE_AND_ACCESS = "people_and_access"
    VOICE_AND_AI = "voice_and_ai"
    TROUBLESHOOTING = "troubleshooting"


class ToolKind(StrEnum):
    """What a tool does to the house, as its annotations say.

    Forever once shipped, each of them: the panel shows them by name.
    """

    #: Only reads.
    LOOKS = "looks"
    #: Changes something, or adds to it, but never removes or overwrites.
    CHANGES = "changes"
    #: Can remove or overwrite what is there.
    REMOVES = "removes"
