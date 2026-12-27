# Design behavior

Describe the input, intended outcome and release condition. Ask only when different answers would materially change behavior. For an existing automation, identify which branches and manual overrides should survive.

## State or event?

- **Maintain a state.** Derive the desired output from current inputs. Reevaluate when any decisive input changes and on recovery where appropriate. Make repeated evaluation harmless. Avoid toggles and repeated notifications. See [idempotence](../references/guide-idempotent.md).
- **React once.** Preserve the edge, payload or trigger ID. A doorbell ring cannot be reconstructed at startup from the last recorded state. Avoid replaying an event on reload. Check [triggers](../references/guide-triggers.md) and [conditions](../references/guide-conditions.md).

For example, “light the hall after dark and turn it off after five clear minutes” has two decisions. Darkness can gate turning on. Putting darkness in a global condition may also block turning off after dawn. If the light should come on at dusk while occupied, include dusk as an input. Check renewed motion at minute four, a sensor dropping offline, a manual override and a restart during the countdown.

A pending `for` resets on restart or automation reload. Sensor recovery may start a fresh interval. Don't infer pre-restart time from `last_changed`. Persist durable deadlines when the interval starts. On startup, recheck conditions and handle overdue and pending deadlines separately. Timers need `restore: true` for restoration. Offline expiries won't trigger actions on startup.

## Choose the simplest expression that fits

- Prefer a supported purpose-specific trigger or condition, then state or numeric tests where their transition semantics fit. A threshold crossing differs from a value already above a limit. Check [targets](../references/guide-targets.md) before broadening a single device to an area.
- For a reusable value, check existing [helpers](../references/guide-helpers.md) before writing a [template entity](../references/guide-template_entities.md). For [Jinja](../references/guide-templates.md), test missing attributes, zero, unknown and unavailable separately. A fabricated zero can start heating or trigger an alert.
- Use a [scene](../references/guide-scenes.md) for a set of desired states, a [script](../references/guide-scripts.md) for reusable steps, and a [blueprint](../references/guide-blueprints.md) for a reusable design with explicit inputs. Check blueprint consumers before changing their shared definition.
- Walk through a second trigger while the first run is active. Choose [mode](../references/guide-modes.md) according to whether to ignore, replace, serialize or overlap runs. Check [waits](../references/guide-waits.md) for timeouts and cancellation. A condition checked before waiting may be false when the action finally runs.

Use [verification](verify.md) on the actual draft. For an example with unknown IDs, make substitutions obvious.
