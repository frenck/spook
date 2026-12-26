# Review, migrate or clean up

## Review

Identify the intended behavior and review the actual diff or requested scope. Report concrete failures first, with the location, a triggering example, likely impact and smallest correction. Separate deprecated behavior from style advice. A broad review can use [maintenance](../references/guide-maintenance.md) and [outdated constructs](../references/guide-outdated.md). A targeted review should stay focused.

## Replace or rename

1. Establish identity. A friendly name change often suffices. Preserve entity IDs by default. Never rename an entity just to silence a repair.
2. Map consumers before changing a shared object. Check scripts, groups, dashboards, scenes, template strings, blueprint inputs and external clients. Search for dynamic construction as well as exact IDs. If offered, use `spook__find_usages` and `spook__rename_impact`. Record which consumers will follow automatically and which need edits.
3. For a replacement, compare units, states, attributes, device class and capabilities. A sensor reporting watts cannot directly replace one reporting kilowatts in a threshold test. Device triggers can still point at the old hardware after an entity reference changes.
4. Plan the reversible sequence with the owner. For an explicitly requested ID change, show impact before proceeding and respect the available registry controls. Keep the previous mapping for recovery. Check consumers again after the change.

## Repairs and upgrades

Match the exact [repair](../references/repairs.md) before recommending a fix. An apparently unused entity can have external consumers. Statistics without a current entity are a separate finding. Investigate missing integrations and stale readings before dismissing either warning.

Treat retiring a sensor and deleting its history as separate decisions. Keep an active source until its consumers have switched and a fresh reading reaches each one. Before removing historical data, confirm retention needs and verify that a recoverable copy covers the required dates. Check a representative old interval as well as the latest report. Avoid bulk ignores or deletion based solely on a search returning no matches.

For upgrades, identify source and target versions, check applicable release notes and verify a restorable backup before installation. If available, `spook__migration_check` examines saved configuration. Check pending edits separately. Stage changes in small groups and [verify](verify.md) each before continuing. See [changing and removing](../references/guide-changing.md).
