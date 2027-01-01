"""Spook - Your homie. What the recorder knows about its own database.

Three questions: what fills the database, which long-term statistics are
broken, and how much it holds of a few of them. All asked of the recorder
in its own threads, through `recorder_database/questions.py`, so a big database never
holds up the event loop, and a slow one is given up on rather than waited
for forever.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from functools import partial
from typing import TYPE_CHECKING, Any, Final

from sqlalchemy import func, select, text

from homeassistant.components.recorder.const import SupportedDialect
from homeassistant.components.recorder.db_schema import (
    States,
    StatesMeta,
    Statistics,
    StatisticsMeta,
    StatisticsShortTerm,
)
from homeassistant.components.recorder.statistics import validate_statistics
from homeassistant.core import split_entity_id
from homeassistant.helpers.recorder import get_instance, session_scope
from homeassistant.util import dt as dt_util

from .questions import (
    RECORDER_ANSWERS_WITHIN,
    RecorderDidNotAnswer,
    async_ask_in_time,
    stop_reading_at_shutdown,
)
from .statistics_sources import async_known_to_home_assistant

# Home Assistant Core 2026.12 reports what fills the database itself, with
# the bytes each entity takes, and keeps the last report for a minute so a
# full walk of the database is not run for every question. Before, Spook
# counts the rows itself, and has no sizes per entity. Can go once Spook
# requires Core 2026.12 or later.
try:
    from homeassistant.components.recorder.database_usage import (
        DATA_DATABASE_USAGE,
    )
except ImportError:
    DATA_DATABASE_USAGE = None

if TYPE_CHECKING:
    from collections.abc import Mapping

    from sqlalchemy import Executable, Result
    from sqlalchemy.orm import Session

    from homeassistant.components.recorder import Recorder
    from homeassistant.components.recorder.statistics import ValidationIssue
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType

# What each problem is, and what to do about it, in the words Home
# Assistant's Statistics page uses for them (the frontend's English strings,
# under the Statistics page of Settings > Tools). Fixed on that page.
STATISTICS_PAGE: Final = "/config/tools/statistics"
STATISTICS_PROBLEMS: Final[dict[str, dict[str, str]]] = {
    "units_changed": {
        "problem": "The unit of this entity changed, to one the old "
        "statistics cannot be converted from.",
        "fix": "If the historic statistic values have a wrong unit, you can "
        "update the units of the old values. The values will not be updated. "
        "Otherwise you can choose to delete all historic statistic values, "
        "and start over.",
    },
    "mean_type_changed": {
        "problem": "The mean type of this entity changed.",
        "fix": "Statistics cannot be generated until the old statistics are "
        "deleted, or the mean type matches the old statistics data again.",
    },
    "state_class_removed": {
        "problem": "This entity no longer has a state class.",
        "fix": "Statistics cannot be generated until this entity has a "
        "supported state class. If you previously set the state class "
        "yourself, please correct it. If the state class has permanently "
        "been removed, you may want to delete the long term statistics of it "
        "from your database.",
    },
    "entity_not_recorded": {
        "problem": "This entity is excluded from being recorded.",
        "fix": "You probably excluded this entity, or have just included some "
        "entities.",
    },
    "entity_no_longer_recorded": {
        "problem": "This entity is no longer being recorded.",
        "fix": "You probably excluded this entity, or have just included some "
        "entities. If you no longer wish to keep the long term statistics "
        "recorded in the past, you may delete them now.",
    },
    "no_state": {
        "problem": "There is no state available for this entity.",
        "fix": "If this is an orphaned entity, you may want to delete the "
        "long term statistics of it from your database.",
    },
}


# What fills the database.


@dataclass(slots=True)
class DatabaseUsage:
    """What fills the database, per entity and per statistic.

    Bytes are None where they are not known: always per entity before Home
    Assistant reports them itself, and on a database that cannot say.
    """

    counted_by: str
    #: The engine, its size, free space and write-ahead log, and how many
    #: days the recorder keeps.
    database: JsonObjectType
    tables: list[JsonObjectType] | None = None
    #: Entity ID, states, bytes.
    entities: list[tuple[str | None, int, int | None]] = field(default_factory=list)
    #: Statistic ID, rows long and short term together, bytes.
    statistics: list[tuple[str | None, int, int | None]] = field(default_factory=list)


def _database(
    instance: Recorder,
    size: int | None = None,
    free: int | None = None,
    write_ahead_log: int | None = None,
) -> JsonObjectType:
    """Return what there is to say about the database as a whole."""
    return {
        "engine": instance.dialect_name,
        "bytes": size,
        "free_bytes": free,
        "wal_bytes": write_ahead_log,
        "keep_days": instance.keep_days,
    }


def _sum_or_none(*parts: int | None) -> int | None:
    """Return the sum, or None when any part is not known."""
    if any(part is None for part in parts):
        return None
    return sum(part or 0 for part in parts)


def _from_core(instance: Recorder, report: Mapping[str, Any]) -> DatabaseUsage:
    """Return Home Assistant's own report, in Spook's shape."""
    return DatabaseUsage(
        counted_by="home_assistant",
        database=_database(
            instance, report["total_bytes"], report["free_bytes"], report["wal_bytes"]
        ),
        tables=report["tables"],
        entities=[
            (
                row["entity_id"],
                row["states"],
                _sum_or_none(row["states_bytes"], row["attributes_bytes"]),
            )
            for row in report["entities"]
        ],
        statistics=[
            (
                row["statistic_id"],
                row["statistics"] + row["statistics_short_term"],
                _sum_or_none(
                    row["statistics_bytes"], row["statistics_short_term_bytes"]
                ),
            )
            for row in report["statistics"]
        ],
    )


def _execute_unless_stopping(
    hass: HomeAssistant, session: Session, query: Executable
) -> Result[Any]:
    """Ask one of several questions in a row, unless Home Assistant stops."""
    stop_reading_at_shutdown(hass)
    return session.execute(query)


def _counted(instance: Recorder) -> DatabaseUsage:
    """Return the rows per entity and statistic, counted. In the recorder.

    For a Home Assistant that has no report of its own. Rows only: how many
    bytes a row takes differs too much to guess, so it is not guessed.
    """
    usage = DatabaseUsage(counted_by="spook", database=_database(instance))

    with session_scope(session=instance.get_session(), read_only=True) as session:
        ask = partial(_execute_unless_stopping, instance.hass, session)
        states = dict(
            ask(
                select(States.metadata_id, func.count()).group_by(States.metadata_id)
            ).all()
        )
        entity_ids = dict(
            ask(select(StatesMeta.metadata_id, StatesMeta.entity_id)).all()
        )

        statistics: Counter[int | None] = Counter()
        for table in (Statistics, StatisticsShortTerm):
            statistics.update(
                dict(
                    ask(
                        select(table.metadata_id, func.count()).group_by(
                            table.metadata_id
                        )
                    ).all()
                )
            )
        statistic_ids = dict(
            ask(select(StatisticsMeta.id, StatisticsMeta.statistic_id)).all()
        )

        if instance.dialect_name == SupportedDialect.SQLITE:
            page_size = ask(text("PRAGMA page_size")).scalar_one()
            pages = ask(text("PRAGMA page_count")).scalar_one()
            free_pages = ask(text("PRAGMA freelist_count")).scalar_one()
            usage.database["bytes"] = pages * page_size
            usage.database["free_bytes"] = free_pages * page_size

    usage.entities = [
        (entity_ids.get(metadata_id), count, None)
        for metadata_id, count in states.items()
    ]
    usage.statistics = [
        (statistic_ids.get(metadata_id), count, None)
        for metadata_id, count in statistics.items()
    ]
    return usage


async def async_database_usage(hass: HomeAssistant) -> DatabaseUsage:
    """Return what fills the database, Home Assistant's report if it has one.

    Raises `RecorderDidNotAnswer` when the recorder did not answer in time.
    """
    instance = get_instance(hass)
    if (
        DATA_DATABASE_USAGE is None
        or (cache := hass.data.get(DATA_DATABASE_USAGE)) is None
    ):
        return await async_ask_in_time(hass, _counted, instance)

    # Through Home Assistant's own cache, which runs one report at a time and
    # hands a recent one back. The run itself is shielded there, so giving up
    # on the wait leaves it to finish for whoever asks next.
    try:
        async with asyncio.timeout(RECORDER_ANSWERS_WITHIN):
            report = await cache.async_refresh(instance)
    except TimeoutError:
        msg = f"The recorder did not answer within {RECORDER_ANSWERS_WITHIN} seconds"
        raise RecorderDidNotAnswer(msg) from None

    return _from_core(instance, report)


def biggest(
    rows: list[tuple[str | None, int, int | None]],
) -> list[tuple[str | None, int, int | None]]:
    """Return the rows biggest first: by bytes when known, by rows when not."""
    return sorted(rows, key=lambda row: (row[2] or 0, row[1]), reverse=True)


@dataclass(slots=True)
class _DomainTotal:
    """The states of the entities of one domain, added up."""

    entities: int = 0
    states: int = 0
    #: None once any entity of the domain has no size.
    size: int | None = 0


def per_domain(
    entities: list[tuple[str | None, int, int | None]],
) -> list[JsonObjectType]:
    """Return the entities' states added up per domain, biggest first."""
    domains: dict[str, _DomainTotal] = {}
    for entity_id, states, size in entities:
        if entity_id is None:
            continue

        total = domains.setdefault(split_entity_id(entity_id)[0], _DomainTotal())
        total.entities += 1
        total.states += states
        total.size = None if size is None or total.size is None else total.size + size

    ordered = sorted(
        domains.items(),
        key=lambda item: (item[1].size or 0, item[1].states),
        reverse=True,
    )
    return [
        {
            "domain": domain,
            "entities": total.entities,
            "states": total.states,
            "bytes": total.size,
        }
        for domain, total in ordered
    ]


# Broken long-term statistics.


async def async_statistics_problems(
    hass: HomeAssistant,
) -> dict[str, list[JsonObjectType]]:
    """Return the problems Home Assistant finds with statistics, per kind.

    The same check the Statistics page runs. A statistic without a state can
    still belong to an entity Home Assistant knows, one that is disabled or
    not set up yet, or that an integration imports on its own: its history
    is waiting, not abandoned. Said per statistic, so nobody deletes it.

    Raises `RecorderDidNotAnswer` when the recorder did not answer in time.
    """
    validation = await async_ask_in_time(hass, validate_statistics, hass)
    known = await async_known_to_home_assistant(hass, without_state(validation))
    return problems_by_kind(validation, known)


async def async_validate_statistics(
    hass: HomeAssistant,
) -> dict[str, list[ValidationIssue]]:
    """Return what Home Assistant's own check of the statistics finds, raw.

    Raises `RecorderDidNotAnswer` when the recorder did not answer in time.
    """
    return await async_ask_in_time(hass, validate_statistics, hass)


def without_state(validation: Mapping[str, list[ValidationIssue]]) -> set[str]:
    """Return the statistics the check finds without a state."""
    return {
        statistic_id
        for statistic_id, issues in validation.items()
        if any(issue.type == "no_state" for issue in issues)
    }


def problems_by_kind(
    validation: Mapping[str, list[ValidationIssue]], known: set[str]
) -> dict[str, list[JsonObjectType]]:
    """Return what the check found, per kind, in Spook's shape.

    `known` holds the statistics Home Assistant still knows, state or not.
    """
    problems: dict[str, list[JsonObjectType]] = {}
    for statistic_id in sorted(validation):
        for issue in validation[statistic_id]:
            row: JsonObjectType = {"statistic_id": statistic_id}
            row.update(
                {
                    key: value
                    for key, value in (issue.data or {}).items()
                    if key != "statistic_id" and value is not None
                }
            )
            if issue.type == "no_state" and statistic_id in known:
                row["known_to_home_assistant"] = True

            problems.setdefault(issue.type, []).append(row)

    return problems


def _moment(timestamp: float | None) -> str | None:
    """Return a moment the database keeps as a timestamp, readable."""
    if timestamp is None:
        return None
    return dt_util.utc_from_timestamp(timestamp).isoformat()


def _held(instance: Recorder, statistic_ids: list[str]) -> dict[str, JsonObjectType]:
    """Return what the database holds of each statistic. In the recorder.

    Counted per statistic, which the index on its rows makes quick. A
    statistic the database does not hold is left out.
    """
    held: dict[str, JsonObjectType] = {}
    with session_scope(session=instance.get_session(), read_only=True) as session:
        ask = partial(_execute_unless_stopping, instance.hass, session)
        metadata = ask(
            select(
                StatisticsMeta.statistic_id,
                StatisticsMeta.id,
                StatisticsMeta.unit_of_measurement,
            ).where(StatisticsMeta.statistic_id.in_(statistic_ids))
        ).all()

        for statistic_id, metadata_id, unit in metadata:
            rows, first, last = ask(
                select(
                    func.count(),
                    func.min(Statistics.start_ts),
                    func.max(Statistics.start_ts),
                ).where(Statistics.metadata_id == metadata_id)
            ).one()
            short_term = ask(
                select(func.count()).where(
                    StatisticsShortTerm.metadata_id == metadata_id
                )
            ).scalar_one()

            held[statistic_id] = {
                "unit": unit,
                "hours": rows,
                "five_minutes": short_term,
                "from": _moment(first),
                "to": _moment(last),
            }
    return held


async def async_statistics_held(
    hass: HomeAssistant, statistic_ids: list[str]
) -> dict[str, JsonObjectType]:
    """Return what the database holds of each statistic: unit, rows and span.

    Hourly rows and five-minute rows apart, as the recorder keeps them.
    Raises `RecorderDidNotAnswer` when the recorder did not answer in time.
    """
    return await async_ask_in_time(hass, _held, get_instance(hass), statistic_ids)


def problem_words(kind: str) -> dict[str, Any]:
    """Return what a kind of problem is and how to fix it, in Home Assistant's words.

    A kind Home Assistant added after this was written has no words here,
    and says so rather than getting made-up ones.
    """
    words = STATISTICS_PROBLEMS.get(kind, {"problem": None, "fix": None})
    return {**words, "where": STATISTICS_PAGE}
