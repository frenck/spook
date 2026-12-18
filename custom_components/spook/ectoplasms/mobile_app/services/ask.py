"""Spook - Your homie."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import voluptuous as vol

from homeassistant.components.notify import (
    DOMAIN as NOTIFY_DOMAIN,
    NotifyServiceArgument,
)
from homeassistant.const import ATTR_DEVICE_ID
from homeassistant.core import SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv, device_registry as dr

from ....const import DOMAIN as SPOOK_DOMAIN, LOGGER
from ....services import AbstractSpookService

if TYPE_CHECKING:
    from homeassistant.core import Context, Event, ServiceCall, ServiceResponse

DOMAIN = "mobile_app"

# What the app fires when somebody taps a button on a notification.
EVENT_NOTIFICATION_ACTION = "mobile_app_notification_action"

CONF_ANSWERS = "answers"
CONF_TIMEOUT = "timeout"

# Android shows three buttons at most, and drops the rest without a word.
# The same limit everywhere, so a question asks the same on every phone.
MAX_ANSWERS = 3

# Spook writes these into the notification itself, to find the answer back
# and to take the question away again.
RESERVED_DATA = ("actions", "tag")

# The message that tells the app to take a notification away.
CLEAR_NOTIFICATION = "clear_notification"

ANSWER = vol.All(cv.string, vol.Strip, vol.Length(min=1))


@dataclass(frozen=True, slots=True)
class _Phone:
    """A device to ask, and how to reach it."""

    device_id: str
    webhook_id: str
    notify_service: str


@dataclass(frozen=True, slots=True)
class _Button:
    """One answer, on one phone."""

    phone: _Phone
    answer: str


class SpookService(AbstractSpookService):
    """Mobile app service that asks a question and waits for the answer.

    Home Assistant can send a notification with buttons on it, and fires an
    event when somebody taps one. Putting the two together takes a
    `wait_for_trigger` on that event, IDs for the buttons that no other run
    uses, and taking the notification away again on the phones nobody
    answered on. Core's confirmable notification blueprint does that for one
    phone and two buttons. This does it as one action, for any number of
    phones, and answers with what was tapped.

    A plain action, like the notify actions, so anybody may ask.
    """

    domain = DOMAIN
    service = "ask"
    supports_response = SupportsResponse.ONLY
    schema = {
        vol.Required(ATTR_DEVICE_ID): vol.All(
            cv.ensure_list, [cv.string], vol.Length(min=1)
        ),
        vol.Required(NotifyServiceArgument.MESSAGE): cv.string,
        vol.Optional(NotifyServiceArgument.TITLE): cv.string,
        vol.Required(CONF_ANSWERS): vol.All(
            cv.ensure_list, [ANSWER], vol.Length(min=1, max=MAX_ANSWERS)
        ),
        vol.Optional(CONF_TIMEOUT, default=timedelta(minutes=10)): vol.All(
            cv.time_period,
            vol.Range(min=timedelta(seconds=1), max=timedelta(days=1)),
        ),
        vol.Optional(NotifyServiceArgument.DATA, default=dict): dict,
    }

    async def async_handle_service(self, call: ServiceCall) -> ServiceResponse:
        """Ask every phone, and answer with the first button tapped."""
        answers: list[str] = call.data[CONF_ANSWERS]
        if len(set(answers)) != len(answers):
            # Two buttons saying the same thing leave no way to tell which
            # one was meant, and an automation acting on it can't either.
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="mobile_app_ask_duplicate_answers",
            )

        if reserved := [
            key for key in RESERVED_DATA if key in call.data[NotifyServiceArgument.DATA]
        ]:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="mobile_app_ask_reserved_data",
                translation_placeholders={"keys": ", ".join(reserved)},
            )

        phones = [
            self._async_phone(device_id)
            for device_id in dict.fromkeys(call.data[ATTR_DEVICE_ID])
        ]

        # Every button on every phone gets an ID of its own, with a nonce in
        # it that no other question uses. The ID says who answered, and what.
        nonce = uuid4().hex
        tag = f"spook_ask_{nonce}"
        buttons = {
            f"SPOOK_ASK_{nonce}_{phone_index}_{answer_index}": _Button(phone, answer)
            for phone_index, phone in enumerate(phones)
            for answer_index, answer in enumerate(answers)
        }

        tapped: asyncio.Future[_Button] = self.hass.loop.create_future()

        @callback
        def _async_is_ours(event_data: dict[str, Any]) -> bool:
            """Return whether the tap was on one of this question's buttons."""
            return event_data.get("action") in buttons

        @callback
        def _async_tapped(event: Event[dict[str, Any]]) -> None:
            """Take the first tap, and only the first."""
            if not tapped.done():
                tapped.set_result(buttons[event.data["action"]])

        # Listening before anything is sent: somebody with the phone in their
        # hand can tap before the send even returns.
        unsubscribe = self.hass.bus.async_listen(
            EVENT_NOTIFICATION_ACTION, _async_tapped, event_filter=_async_is_ours
        )
        try:
            await self._async_send(call, phones, buttons, tag)

            try:
                async with asyncio.timeout(call.data[CONF_TIMEOUT].total_seconds()):
                    button = await tapped
            except TimeoutError:
                self._async_clear(phones, tag, call.context)
                return {"answer": None, "device_id": None, "timed_out": True}

        except asyncio.CancelledError:
            # The automation was stopped, or restarted. Nobody is waiting for
            # the answer any more, so the question should not be waiting on
            # the phones either.
            self._async_clear(phones, tag, call.context)
            raise

        finally:
            unsubscribe()

        self._async_clear(
            [phone for phone in phones if phone != button.phone], tag, call.context
        )
        return {
            "answer": button.answer,
            "device_id": button.phone.device_id,
            "timed_out": False,
        }

    @callback
    def _async_phone(self, device_id: str) -> _Phone:
        """Return how to reach a device, or why it cannot be asked."""
        # Imported here: the mobile app integration needs its own
        # requirements, which are only there once it is set up. This action
        # is only registered once it is.
        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.mobile_app.const import (  # noqa: PLC0415
            DATA_NOTIFY,
        )

        # pylint: disable-next=import-outside-toplevel
        from homeassistant.components.mobile_app.util import (  # noqa: PLC0415
            get_notify_service,
            webhook_id_from_device_id,
        )

        if dr.async_get(self.hass).async_get(device_id) is None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="mobile_app_ask_unknown_device",
                translation_placeholders={"device_id": device_id},
            )

        if (webhook_id := webhook_id_from_device_id(self.hass, device_id)) is None:
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="mobile_app_ask_not_a_mobile_app",
                translation_placeholders={"device_id": device_id},
            )

        # Only an app that takes notifications gets a notify action. The
        # mobile app's notify actions show up a moment after the integration
        # does, so there may be none at all yet.
        if (
            DATA_NOTIFY not in self.hass.data[DOMAIN]
            or (notify_service := get_notify_service(self.hass, webhook_id)) is None
        ):
            raise ServiceValidationError(
                translation_domain=SPOOK_DOMAIN,
                translation_key="mobile_app_ask_no_push",
                translation_placeholders={"device_id": device_id},
            )

        return _Phone(device_id, webhook_id, notify_service)

    async def _async_send(
        self,
        call: ServiceCall,
        phones: list[_Phone],
        buttons: dict[str, _Button],
        tag: str,
    ) -> None:
        """Send the question to every phone at once.

        A phone it could not reach fails the action. The phones it did reach
        have the question taken away again: nobody is waiting for an answer.
        """
        outcomes = await asyncio.gather(
            *(
                self._async_send_to(
                    call,
                    phone,
                    {
                        **call.data[NotifyServiceArgument.DATA],
                        "tag": tag,
                        "actions": [
                            {"action": action, "title": button.answer}
                            for action, button in buttons.items()
                            if button.phone == phone
                        ],
                    },
                )
                for phone in phones
            ),
            return_exceptions=True,
        )

        failures = [
            outcome for outcome in outcomes if isinstance(outcome, BaseException)
        ]
        if not failures:
            return

        reached = [
            phone
            for phone, outcome in zip(phones, outcomes, strict=True)
            if not isinstance(outcome, BaseException)
        ]
        self._async_clear(reached, tag, call.context)

        raise failures[0]

    async def _async_send_to(
        self, call: ServiceCall, phone: _Phone, data: dict[str, Any]
    ) -> None:
        """Send the question to one phone."""
        service_data = {
            NotifyServiceArgument.MESSAGE: call.data[NotifyServiceArgument.MESSAGE],
            NotifyServiceArgument.TARGET: phone.webhook_id,
            NotifyServiceArgument.DATA: data,
        }
        if NotifyServiceArgument.TITLE in call.data:
            service_data[NotifyServiceArgument.TITLE] = call.data[
                NotifyServiceArgument.TITLE
            ]

        await self.hass.services.async_call(
            NOTIFY_DOMAIN,
            phone.notify_service,
            service_data,
            blocking=True,
            context=call.context,
        )

    @callback
    def _async_clear(self, phones: list[_Phone], tag: str, context: Context) -> None:
        """Take the question away from these phones, in the background.

        In a task of its own, so the answer does not wait for it, and so it
        still happens when the run that asked is being cancelled.
        """
        for phone in phones:
            self.hass.async_create_task(
                self._async_clear_on(phone, tag, context),
                f"Spook taking the question away from {phone.device_id}",
            )

    async def _async_clear_on(self, phone: _Phone, tag: str, context: Context) -> None:
        """Take the question away from one phone.

        The answer is in, or nobody is waiting for it any more. A phone that
        cannot be reached right now changes nothing about that, so it is
        logged and left.
        """
        try:
            await self.hass.services.async_call(
                NOTIFY_DOMAIN,
                phone.notify_service,
                {
                    NotifyServiceArgument.MESSAGE: CLEAR_NOTIFICATION,
                    NotifyServiceArgument.TARGET: phone.webhook_id,
                    NotifyServiceArgument.DATA: {"tag": tag},
                },
                blocking=True,
                context=context,
            )
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.warning(
                "Could not take the question away from device %s",
                phone.device_id,
                exc_info=True,
            )
