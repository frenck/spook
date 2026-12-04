"""Spook - Your homie."""

from __future__ import annotations

from ..copying import AbstractCopyService


class SpookService(AbstractCopyService):
    """To-do list service that copies items to another list.

    The lists it reads from can be any to-do list: copying changes nothing
    there.
    """

    service = "copy_items"
