"""Change the runs Home Assistant kept, on every version Spook runs on.

Home Assistant 2027.1 keeps the runs in a bucket per way they ended, where
2026.12 has one bucket for all of them.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from homeassistant.components.trace.models import (
        BaseTrace,
        RestoredTrace,
        TraceBuckets,
    )


def _buckets(kept: TraceBuckets) -> list[dict[str, BaseTrace]]:
    """Return every bucket that holds runs."""
    if hasattr(kept, "buckets"):
        return list(kept.buckets.values())
    return [kept.runs]


def throw_away(kept: TraceBuckets) -> None:
    """Forget every run, the way newer ones push them out."""
    for bucket in _buckets(kept):
        bucket.clear()


def put_back(kept: TraceBuckets, restored: RestoredTrace) -> None:
    """Replace a run with what Home Assistant reads from disk."""
    (bucket,) = [bucket for bucket in _buckets(kept) if restored.run_id in bucket]
    bucket[restored.run_id] = restored
