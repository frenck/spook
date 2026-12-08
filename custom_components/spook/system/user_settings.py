"""Spook - Your homie. Changing a user's settings, for an administrator.

What the users dialog changes, one user at a time, by hand: a user's name,
whether they are an administrator, and whether they can only sign in from
the home network. And the language they see Home Assistant in, which only
they could pick, on their own profile.

The actions and the tool for assistants change them through here, so they
refuse the same things: a user Home Assistant made for itself, taking the
owner's administrator flag away, and anything that leaves Home Assistant
without an administrator to sign in with. Every user is looked up and every
refusal checked before anything changes.

Renaming a user leaves the person linked to them alone, like the users
dialog does.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Any, Final

from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.frontend.storage import async_user_store
from homeassistant.exceptions import ServiceValidationError
from homeassistant.generated.languages import LANGUAGES

from ..base.errors import user_not_found
from ..const import DOMAIN

if TYPE_CHECKING:
    from collections.abc import Iterable

    from homeassistant.auth.models import User
    from homeassistant.core import HomeAssistant

# The key of a user's frontend data the profile keeps the language under,
# with the number, date and time formats next to it in the same value.
FRONTEND_LOCALE_KEY: Final = "language"


@dataclass(frozen=True, slots=True, kw_only=True)
class UserSettings:
    """The settings of the users dialog to change. None leaves one as it is."""

    name: str | None = None
    administrator: bool | None = None
    local_only: bool | None = None

    @property
    def changes_anything(self) -> bool:
        """Return whether there is anything to change at all."""
        return any(
            value is not None
            for value in (self.name, self.administrator, self.local_only)
        )


async def async_users_to_change(
    hass: HomeAssistant, user_ids: Iterable[str]
) -> list[User]:
    """Return the users, every one looked up before any of them changes.

    A bad one late in the list should not leave the first ones changed
    behind an error. A user named twice is changed once.
    """
    users: list[User] = []
    for user_id in dict.fromkeys(user_ids):
        user = await hass.auth.async_get_user(user_id)
        if user is None:
            raise user_not_found(user_id)

        # The Supervisor and the cloud sign in with these. Home Assistant
        # refuses to change them, and so does its users dialog.
        if user.system_generated:
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="cannot_change_system_user",
                translation_placeholders={"user_id": user_id},
            )

        users.append(user)

    return users


async def async_check_settings(
    hass: HomeAssistant, users: list[User], settings: UserSettings
) -> UserSettings:
    """Refuse what the users dialog refuses, return the settings to write.

    Home Assistant takes any name, the users dialog takes none that is
    empty, and trims the one it gets.
    """
    if settings.name is not None:
        if not (name := settings.name.strip()):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="user_name_empty",
            )
        settings = replace(settings, name=name)

    if settings.administrator is not False:
        return settings

    # The owner is an administrator whatever their groups say. The users
    # dialog does not offer the switch for them, so a call that asks for it
    # cannot have meant what it says.
    if owner := next((user for user in users if user.is_owner), None):
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="cannot_demote_owner",
            translation_placeholders={"user_id": owner.id},
        )

    # Home Assistant itself lets the last one go. Without the owner, that
    # leaves nobody who can change anything, this included. The owner counts
    # as an administrator even when disabled, which only an edit of the
    # storage can do, so being active is checked on its own.
    if any(user.is_admin for user in users):
        changed = {user.id for user in users}
        if not any(
            user.is_active and user.is_admin
            for user in await hass.auth.async_get_users()
            if not user.system_generated and user.id not in changed
        ):
            raise ServiceValidationError(
                translation_domain=DOMAIN,
                translation_key="would_leave_no_administrator",
            )

    return settings


def _group_ids(user: User, *, administrator: bool) -> list[str] | None:
    """Return the groups of the user, as administrator or not, None to keep them.

    Groups give whatever the most permissive of them gives, so a group the
    users dialog does not show, like read-only, stays, and Users is only
    added where nothing else is left. A read-only user next to Users would
    control everything.
    """
    groups = [group.id for group in user.groups]

    if administrator:
        if GROUP_ID_ADMIN in groups:
            return None
        return [group for group in groups if group != GROUP_ID_USER] + [GROUP_ID_ADMIN]

    if GROUP_ID_ADMIN not in groups:
        return None
    others = [group for group in groups if group != GROUP_ID_ADMIN]
    return others or [GROUP_ID_USER]


async def async_apply_settings(
    hass: HomeAssistant, users: list[User], settings: UserSettings
) -> None:
    """Change the users, the way the users dialog does, after the checks."""
    for user in users:
        changes: dict[str, Any] = {
            "name": settings.name,
            "local_only": settings.local_only,
        }
        # The owner is an administrator already, whatever their groups say.
        if settings.administrator is not None and not user.is_owner:
            changes["group_ids"] = _group_ids(
                user, administrator=settings.administrator
            )

        await hass.auth.async_update_user(user, **changes)


def check_language(language: str) -> str:
    """Return the language, or refuse one the frontend does not offer.

    Home Assistant keeps the list of the frontend's languages, the one its
    language picker shows, and checks the language of the house against it.
    """
    if language not in LANGUAGES:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="unknown_language",
            translation_placeholders={"language": language},
        )
    return language


async def async_set_language(
    hass: HomeAssistant, users: list[User], language: str
) -> None:
    """Set the language of the users, where their profile keeps it.

    Their number, date and time formats sit in the same value, and stay.
    The frontend of the user listens to this value, so a dashboard they have
    open switches right away.
    """
    stores = [await async_user_store(hass, user.id) for user in users]

    for store in stores:
        locale = store.data.get(FRONTEND_LOCALE_KEY)
        if not isinstance(locale, dict):
            locale = {}

        await store.async_set_item(
            FRONTEND_LOCALE_KEY, {**locale, "language": language}
        )
