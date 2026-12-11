/**
 * `spook/failed_integrations/subscribe`: follows the integrations that
 * failed to set up, keep retrying, or would not unload. Open to everybody:
 * Home Assistant hands every user the config entries already.
 *
 * Nothing until Home Assistant has started. Then every event holds the
 * whole list, the first one too, so one event on its own is always the full
 * picture. A retry or a setup error is in it once it lasted a quarter of an
 * hour, counted over restarts. When Spook unloads, a last event says so,
 * and the subscription ends: subscribe again once it is back.
 */
import type { HomeAssistant } from "../hass";

/**
 * What is wrong, in Home Assistant's own words for a config entry. Not
 * loaded is an entry whose integration did not load at all, like a custom
 * integration that breaks on import: Home Assistant leaves it at that.
 */
export type FailedState =
  | "setup_error"
  | "setup_retry"
  | "migration_error"
  | "failed_unload"
  | "not_loaded";

/** One config entry in trouble. */
export interface FailedIntegration {
  entry_id: string;
  /** The integration, like `hue`. */
  domain: string;
  /** The entry's own title, like the name of the bridge. */
  title: string;
  /** Whether it is the integration's only entry, so the title tells nothing. */
  only_entry: boolean;
  state: FailedState;
  /** What the integration said, untranslated. None when it said nothing. */
  reason: string | null;
  error_reason_translation_domain: string | null;
  error_reason_translation_key: string | null;
  error_reason_translation_placeholders: Record<string, string> | null;
  /** Since when, as an ISO 8601 time in UTC. None when it cannot be told. */
  since: string | null;
  /** Home Assistant is trying it again right now, or somebody reloads it. */
  trying: boolean;
}

/** An event with the integrations in trouble. */
export interface SpookFailedIntegrations {
  entries: FailedIntegration[];
}

/** The last event, when Spook unloads. */
export interface SpookFailedIntegrationsNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookFailedIntegrationsEvent =
  SpookFailedIntegrations | SpookFailedIntegrationsNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isFailedIntegrationsNotLoaded = (
  event: SpookFailedIntegrationsEvent,
): event is SpookFailedIntegrationsNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect, for the same reason as the
 * held automations: whoever subscribes listens for the connection to be
 * `ready` and subscribes again.
 */
export const subscribeFailedIntegrations = (
  hass: HomeAssistant,
  callback: (event: SpookFailedIntegrationsEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookFailedIntegrationsEvent>(
    callback,
    { type: "spook/failed_integrations/subscribe" },
    { resubscribe: false },
  );
