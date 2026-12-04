"""Spook - Your homie."""

from __future__ import annotations

from homeassistant.components.todo import TodoListEntityFeature

from ..copying import AbstractCopyService


class SpookService(AbstractCopyService):
    """To-do list service that moves items to another list.

    A copy first, then removed where it came from: the items are on the
    other list before they are gone from this one.
    """

    service = "move_items"
    required_features = [TodoListEntityFeature.DELETE_TODO_ITEM]
    remove = True
