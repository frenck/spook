# Build or fix a dashboard

Identify who uses the view, on which device, and the most important glance or action. Inspect the existing view type, paths and storage mode. Preserve navigation, visibility rules and surrounding layout. A generated strategy may own the view. Change its inputs where possible.

Start with [dashboard guidance](../references/guide-dashboards.md). Choose native cards when they fit. For custom cards, confirm the frontend resource is loaded and check the installed version against the [card index](../references/guide.md) or [Spook elements](../references/spook-cards.md). An installed integration alone does not establish that the browser loaded a card.

For “Custom element doesn't exist”, compare the exact card type with the registered resource, load errors and client cache before proposing installation. For a blank card, check the entity, visibility conditions and template result. For a broken link, resolve both the dashboard URL and view path. A title can change independently of either.

Return the right shape for the card editor, view editor or complete dashboard. Check narrow screens, empty states and tap versus hold actions. Hiding a control is no access restriction. Validate individual cards where supported and report separately whether the dashboard was rendered. Avoid activating live controls during a visual check.
