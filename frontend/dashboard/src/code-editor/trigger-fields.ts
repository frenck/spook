/**
 * What Home Assistant puts in the variables a template of an automation or
 * a script reads: `trigger`, `this`, `repeat` and `wait`, field by field.
 *
 * Copied from Home Assistant's core, 2026.12.1, the version Spook tests
 * against (the same as core's `dev` at d7c0bca0899, 2026-12-07). Each block
 * says the file it comes from. The canary, `scripts/check-code-editor.ts`,
 * reads these tables as text and checks every field against core's `dev`
 * branch. A field core dropped is a completion that lies: the canary fails
 * on it. A field core added is one Spook does not offer yet: no harm.
 *
 * Only what core sets plainly, every time the trigger fires. Never a guess:
 * a wrong completion is worse than none.
 */

// What every trigger has: `TriggerData` of `helpers/trigger/__init__.py`
// (`id`, `idx`, `alias`), spread into the variables by every trigger below,
// and the `platform` each of them sets. A device trigger, a custom one, or
// one of the new kind of an integration (like `light.turned_on`) has these
// for sure, and no more that Spook can tell.
export const COMMON_TRIGGER_FIELDS = ["id", "idx", "alias", "platform"];

// The fields of `trigger` per trigger type, on top of the common ones.
export const TRIGGER_FIELDS: Record<string, string[]> = {
  // components/homeassistant/triggers/state.py
  state: [
    "entity_id",
    "from_state",
    "to_state",
    "for",
    "attribute",
    "description",
  ],
  // components/homeassistant/triggers/numeric_state.py
  numeric_state: [
    "entity_id",
    "below",
    "above",
    "from_state",
    "to_state",
    "for",
    "description",
  ],
  // components/homeassistant/triggers/event.py
  event: ["event", "description"],
  // components/homeassistant/triggers/homeassistant.py
  homeassistant: ["event", "description"],
  // components/homeassistant/triggers/time.py
  time: ["now", "description", "entity_id"],
  // components/homeassistant/triggers/time_pattern.py
  time_pattern: ["now", "description"],
  // components/template/trigger.py
  template: ["entity_id", "from_state", "to_state", "for", "description"],
  // components/mqtt/trigger.py: `payload_json` only when the payload is
  // JSON.
  mqtt: ["topic", "payload", "payload_json", "qos", "description"],
  // components/webhook/trigger.py: `json` when the request says it sends
  // JSON, `data` when it does not.
  webhook: ["webhook_id", "json", "data", "query", "description"],
  // components/sun/trigger.py, `LegacySunTrigger`: what `trigger: sun`
  // runs. Its `description` comes from `helpers/trigger/__init__.py`.
  sun: ["event", "offset", "description"],
  // components/zone/trigger.py, `LegacyZoneTrigger`, the same way.
  zone: ["entity_id", "from_state", "to_state", "zone", "event", "description"],
  // components/calendar/trigger.py, `SingleEntityEventTrigger`, the same
  // way.
  calendar: ["event", "offset", "entity_id", "calendar_event", "description"],
  // components/tag/trigger.py
  tag: ["event", "description"],
  // components/persistent_notification/trigger.py
  persistent_notification: ["update_type", "notification"],
  // components/conversation/trigger.py
  conversation: [
    "sentence",
    "details",
    "slots",
    "device_id",
    "satellite_id",
    "user_input",
  ],
  // components/geo_location/trigger.py
  geo_location: [
    "source",
    "entity_id",
    "from_state",
    "to_state",
    "zone",
    "event",
    "description",
  ],
};

// The fields of `trigger` above that are a state object, everywhere they
// are set: a `State` of `core.py`, or None.
export const STATE_OBJECT_TRIGGER_FIELDS = new Set([
  "from_state",
  "to_state",
  "zone",
]);

export const OBJECT_FIELDS: Record<string, string[]> = {
  // A state object as a trigger hands it over: `State` of `core.py`, not
  // the template wrapper of `helpers/template/states.py`. So no
  // `state_with_unit`: only the wrapper has that.
  state: [
    "state",
    "attributes",
    "entity_id",
    "domain",
    "object_id",
    "name",
    "last_changed",
    "last_updated",
    "last_reported",
    "context",
  ],
  // `this` of an automation or a script: `state.as_dict()`, in
  // `components/automation/entity.py` and `components/script/entity.py`.
  // The keys of `State._as_dict` in `core.py`: no `domain`, `object_id` or
  // `name`, and the moments are text.
  state_dict: [
    "state",
    "attributes",
    "entity_id",
    "last_changed",
    "last_updated",
    "last_reported",
    "context",
  ],
  // The `context` of either: `Context` of `core.py`, or its `_as_dict`.
  context: ["id", "parent_id", "user_id"],
};

// The fields of `repeat` per kind of repeat: `set_repeat_var` of
// `helpers/script.py`. `last` only where the count is known up front,
// `item` only for a list.
export const REPEAT_FIELDS: Record<string, string[]> = {
  count: ["index", "first", "last"],
  for_each: ["index", "first", "last", "item"],
  while: ["index", "first"],
  until: ["index", "first"],
};

// The fields of `wait` per kind of wait: `_async_step_wait_template` and
// `_async_step_wait_for_trigger` of `helpers/script.py`.
export const WAIT_FIELDS: Record<string, string[]> = {
  wait_template: ["completed", "remaining"],
  wait_for_trigger: ["completed", "remaining", "trigger"],
};
