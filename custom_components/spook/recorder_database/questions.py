"""Spook - Your homie. Asking the recorder, and not waiting on it for good.

Repairs look one at a time, so a repair waiting on the database holds up
every other one behind it. A question the recorder never answers would stop
Spook from noticing anything at all, for as long as Home Assistant runs.

Giving up on the wait does not stop the question. It keeps running in one
of the few threads the recorder reads with, the same ones the history and
logbook of the frontend read with. So Spook asks one question at a time,
and while one it gave up on is still running, it asks nothing new: every
one more would take another of those threads, until nobody's history graphs
load any more.

A question still running when Home Assistant stops is worse. The recorder
closes its database connections then, also one a thread is reading from, and
that can crash Python. So once Home Assistant stops, Spook asks nothing new,
and a question that takes several queries ends at the next one.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import event

from homeassistant.components.recorder.tasks import SynchronizeTask
from homeassistant.core import CoreState, callback
from homeassistant.helpers.recorder import (
    DATA_INSTANCE,
    async_migration_in_progress,
    get_instance,
)
from homeassistant.util.hass_dict import HassKey

from ..const import LOGGER

if TYPE_CHECKING:
    from collections.abc import Callable

    from sqlalchemy import Connection
    from sqlalchemy.orm import Session, SessionTransaction

    from homeassistant.core import HomeAssistant

# How long Spook waits for the recorder to answer one question. Long enough
# for a big database on slow storage to get there, short enough that the
# repairs waiting their turn behind it are not held up for long.
RECORDER_ANSWERS_WITHIN: Final = 60

_IS_STOPPING: Final = "Home Assistant is stopping"

# Questions Spook stopped waiting for that are still running. Kept with Home
# Assistant rather than with Spook: a reload of Spook does not free the
# threads they hold.
DATA_UNANSWERED_QUESTIONS: HassKey[set[asyncio.Future[Any]]] = HassKey(
    "spook_unanswered_recorder_questions"
)

# Whose turn it is to ask. Repairs take turns looking already, but a fix
# flow asks whenever somebody presses its button, and after a reload of
# Spook a round of the setup before it can still be waiting for its answer.
DATA_ONE_QUESTION_AT_A_TIME: HassKey[asyncio.Lock] = HassKey(
    "spook_one_recorder_question_at_a_time"
)


class RecorderDidNotAnswer(Exception):  # noqa: N818
    """Raised when the recorder did not answer Spook in time.

    Also when an earlier question it did not answer in time is still
    running, or Home Assistant is stopping, and Spook did not ask at all. The
    reason is Spook's own words and never names anything a person chose.
    """


class _StopReadingError(BaseException):
    """Ends a job in the recorder's threads, as Home Assistant stops.

    Not an `Exception`: Home Assistant logs each of those that leaves a
    session as a failed query, with a traceback, and nothing failed here.
    """


@callback
def async_queue_barrier(hass: HomeAssistant) -> asyncio.Future[None]:
    """Queue a barrier in the recorder; return what is done once it passed.

    The recorder works its queue in order, one task at a time, so a barrier
    passes once everything queued before it is done. Done also when that
    is after anybody stopped waiting for it. Always queued: the recorder can
    have taken a task off its queue already while it still works on it, and
    an empty queue says nothing about that.
    """
    passed: asyncio.Future[None] = hass.loop.create_future()
    get_instance(hass).queue_task(SynchronizeTask(passed))
    return passed


def recorder_stopped(hass: HomeAssistant) -> bool:
    """Return whether the recorder stops working its queue, at shutdown.

    From the final write on: the recorder queues its stop then, and works
    nothing queued behind it. Not whether it runs: before it started, what
    is queued still gets done.
    """
    if hass.state in (CoreState.final_write, CoreState.stopped):
        return True
    return getattr(get_instance(hass), "stop_requested", False)


def _stopping(hass: HomeAssistant) -> bool:
    """Return whether Home Assistant stops.

    From the start of the stop on, not only from the final write: that leaves
    the query that is running now the time to finish, before the connections
    close.
    """
    # Not `hass.is_stopping`: that one is cached, and asked from a thread right
    # as the state changes, it can keep the old answer for everybody.
    return hass.state is CoreState.stopping or recorder_stopped(hass)


def refuse_while_stopping(hass: HomeAssistant) -> None:
    """Raise `RecorderDidNotAnswer` once Home Assistant stops."""
    if _stopping(hass):
        raise RecorderDidNotAnswer(_IS_STOPPING)


def recorder_can_answer(hass: HomeAssistant) -> bool:
    """Return whether there is a recorder to ask, and it is not busy migrating."""
    return DATA_INSTANCE in hass.data and not async_migration_in_progress(hass)


async def async_ask_in_time[AnswerT](
    hass: HomeAssistant, job: Callable[..., AnswerT], *args: Any
) -> AnswerT:
    """Run a job in the recorder's threads, and wait a limited time for it.

    What the job returns or raises comes back unchanged. Raises
    `RecorderDidNotAnswer` when it did not finish in time, or when it was
    not asked at all: an earlier question Spook gave up on is still running,
    another one took the whole time, or Home Assistant is stopping.
    """
    refuse_while_stopping(hass)
    _refuse_while_unanswered(hass)

    # The one limit covers waiting for the turn to ask as well.
    answer_by = hass.loop.time() + RECORDER_ANSWERS_WITHIN
    one_at_a_time = hass.data.setdefault(DATA_ONE_QUESTION_AT_A_TIME, asyncio.Lock())
    try:
        async with asyncio.timeout_at(answer_by):
            await one_at_a_time.acquire()
    except TimeoutError:
        msg = "The recorder was busy with an earlier question"
        raise RecorderDidNotAnswer(msg) from None

    try:
        # The one before this may have been given up on just now, or Home
        # Assistant started to stop meanwhile.
        refuse_while_stopping(hass)
        _refuse_while_unanswered(hass)

        # The turn can come with the time as good as gone. Asked then, the
        # question would be given up on before the recorder got to it.
        if hass.loop.time() >= answer_by:
            msg = "The recorder was busy with an earlier question"
            raise RecorderDidNotAnswer(msg)

        # The recorder hands back a future already, which this leaves as it
        # is. Kept under a name, as it is what says when the thread is done.
        question = asyncio.ensure_future(
            get_instance(hass).async_add_executor_job(
                _run_until_stopping, hass, job, *args
            )
        )

        # Waited for rather than awaited under a time limit: running out of
        # time then leaves the question itself alone. Cancelled, it would no
        # longer say when its thread is done.
        try:
            await asyncio.wait({question}, timeout=answer_by - hass.loop.time())
        except asyncio.CancelledError:
            # Spook stopped waiting, unloaded or Home Assistant stopping. The
            # question holds its thread all the same.
            if not question.done():
                _async_leave_unanswered(hass, question)

            # Done the moment the wait was called off, and nobody is left to
            # hear how it went. Its failure is taken, or it would be logged
            # as an error that was never retrieved.
            elif not question.cancelled():
                question.exception()

            raise

        if question.done():
            return question.result()

        _async_leave_unanswered(hass, question)
        LOGGER.warning(
            "The recorder did not answer Spook within %s seconds. Spook carries "
            "on without it, and asks again once it has answered",
            RECORDER_ANSWERS_WITHIN,
        )
        msg = f"The recorder did not answer within {RECORDER_ANSWERS_WITHIN} seconds"
        raise RecorderDidNotAnswer(msg)
    finally:
        one_at_a_time.release()


def _run_until_stopping[AnswerT](
    hass: HomeAssistant, job: Callable[..., AnswerT], *args: Any
) -> AnswerT:
    """Run the job, in the recorder's thread, until Home Assistant stops.

    Looks before each query the job makes, also the ones Home Assistant's own
    functions make for it. That works as the recorder has one session per
    thread, and hands the same one to everything that runs here. On the
    connections of that session, as some of those functions ask there.
    """
    # The recorder's threads can all be busy. The job then waited for one, and
    # Home Assistant can have started to stop meanwhile.
    refuse_while_stopping(hass)

    def _stop_at_shutdown(*_: Any) -> None:
        if _stopping(hass):
            raise _StopReadingError

    def _watch(
        _session: Session, _transaction: SessionTransaction, connection: Connection
    ) -> None:
        event.listen(connection, "before_execute", _stop_at_shutdown)

    session = get_instance(hass).get_session()
    event.listen(session, "after_begin", _watch)
    try:
        return job(*args)
    except _StopReadingError:
        raise RecorderDidNotAnswer(_IS_STOPPING) from None
    finally:
        # The connections it watched are gone with the sessions of the job.
        event.remove(session, "after_begin", _watch)


def _refuse_while_unanswered(hass: HomeAssistant) -> None:
    """Raise when a question Spook gave up on is still running.

    One that is done counts no more, also when its place in the list has
    not been cleared yet: that happens a moment after it finishes.
    """
    unanswered = hass.data.get(DATA_UNANSWERED_QUESTIONS, ())
    if all(question.done() for question in unanswered):
        return

    LOGGER.debug("Spook did not ask the recorder: an earlier question is still running")
    msg = "An earlier question to the recorder is still not answered"
    raise RecorderDidNotAnswer(msg)


def _async_leave_unanswered(hass: HomeAssistant, question: asyncio.Future[Any]) -> None:
    """Remember a question that is still running, until it is done."""
    unanswered = hass.data.setdefault(DATA_UNANSWERED_QUESTIONS, set())
    unanswered.add(question)

    def _answered_at_last(answered: asyncio.Future[Any]) -> None:
        unanswered.discard(answered)

        # Taken, so a failure nobody waits for any more is not logged as an
        # error that was never retrieved. Nobody acts on this answer either.
        failure = None if answered.cancelled() else answered.exception()
        LOGGER.debug(
            "The recorder answered a question Spook stopped waiting for",
            exc_info=failure,
        )

    question.add_done_callback(_answered_at_last)
