/**
 * The integrations in trouble, followed once per page.
 *
 * The card and the badge on one dashboard share one subscription per
 * connection to Home Assistant: the first one starts it, the last one to go
 * ends it. The same way the held automations do it.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  isFailedIntegrationsNotLoaded,
  subscribeFailedIntegrations,
  type FailedIntegration,
} from "@spook/shared/websocket/failed-integrations-subscribe";

type Connection = HomeAssistant["connection"];

/**
 * How much the list can be trusted.
 *
 * - `waiting`: not read yet, Home Assistant is still starting, or Spook is
 *   away and asked again soon. Empty.
 * - `known`: what is in trouble right now.
 * - `refused`: Home Assistant said no, and nobody asks again. Empty.
 */
export type FailedStatus = "waiting" | "known" | "refused";

type Listener = (entries: FailedIntegration[], status: FailedStatus) => void;

/** How long to wait before asking a Spook that is not there (yet) again. */
export const RETRY_AFTER = 5_000;

/** How long the subscription outlives the last card, for a view switch. */
export const LINGER = 5_000;

// What Home Assistant answers while Spook has not registered its commands
// yet, like right after Home Assistant started.
const isUnknownCommand = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "unknown_command";

class SharedSubscription {
  private _entries: FailedIntegration[] = [];

  private _status: FailedStatus = "waiting";

  private readonly _listeners = new Set<Listener>();

  private _unsubscribe?: Promise<(() => Promise<void>) | undefined>;

  // Counts up for every subscription, so the answer of an old one that
  // arrives late is recognised and ignored.
  private _generation = 0;

  private _retryTimer?: ReturnType<typeof setTimeout>;

  private _lingerTimer?: ReturnType<typeof setTimeout>;

  public constructor(
    private _hass: HomeAssistant,
    private readonly _forget: () => void,
  ) {
    _hass.connection.addEventListener("ready", this._reconnected);
  }

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._entries, this._status);

    if (this._unsubscribe === undefined && this._retryTimer === undefined) {
      this._subscribe();
    }
  }

  public remove(listener: Listener): void {
    if (!this._listeners.delete(listener) || this._listeners.size) {
      return;
    }

    this._lingerTimer = setTimeout(() => this._stop(), LINGER);
  }

  private _subscribe(): void {
    const generation = ++this._generation;

    this._unsubscribe = subscribeFailedIntegrations(this._hass, (event) => {
      if (generation !== this._generation) {
        return;
      }

      if (isFailedIntegrationsNotLoaded(event)) {
        this._drop();
        this._publish([], "waiting");
        this._retryLater();
        return;
      }

      this._publish(event.entries, "known");
    }).catch((error: unknown) => {
      if (generation === this._generation) {
        this._unsubscribe = undefined;

        if (isNotLoaded(error) || isUnknownCommand(error)) {
          this._publish([], "waiting");
          this._retryLater();
        } else {
          this._publish([], "refused");
          console.error(
            "Spook could not follow the failed integrations",
            error,
          );
        }
      }

      return undefined;
    });
  }

  private _retryLater(): void {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = undefined;

      if (this._listeners.size) {
        this._subscribe();
      }
    }, RETRY_AFTER);
  }

  /** Let go of the subscription there is, if any. */
  private _drop(): void {
    this._generation++;
    const unsubscribe = this._unsubscribe;
    this._unsubscribe = undefined;

    unsubscribe
      ?.then((unsub) => unsub?.())
      .catch(() => {
        // One Spook ended itself, or lost with the connection: nothing left.
      });
  }

  /**
   * The connection is back, after Home Assistant restarted or the network
   * dropped. The list from before is nobody's to keep up to date, so the
   * rows go until Spook says again, after Home Assistant has started.
   */
  private readonly _reconnected = (): void => {
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._drop();
    this._publish([], "waiting");
    this._subscribe();
  };

  private _publish(entries: FailedIntegration[], status: FailedStatus): void {
    this._entries = entries;
    this._status = status;
    for (const listener of this._listeners) {
      listener(entries, status);
    }
  }

  private _stop(): void {
    clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
    this._lingerTimer = undefined;
    this._drop();
    this._hass.connection.removeEventListener("ready", this._reconnected);
    this._forget();
  }
}

const shared = new WeakMap<Connection, SharedSubscription>();

/**
 * Calls back with the integrations in trouble, and how far that can be
 * trusted, right away and on every change. Returns what stops it.
 */
export const watchFailedIntegrations = (
  hass: HomeAssistant,
  listener: Listener,
): (() => void) => {
  const { connection } = hass;
  let subscription = shared.get(connection);

  if (!subscription) {
    subscription = new SharedSubscription(hass, () =>
      shared.delete(connection),
    );
    shared.set(connection, subscription);
  }

  subscription.add(hass, listener);

  const watching = subscription;
  return () => watching.remove(listener);
};

/** The integration's name, like "Philips Hue". Needs the `title` strings. */
export const integrationName = (hass: HomeAssistant, domain: string): string =>
  hass.localize(`component.${domain}.title`) || domain;

/**
 * Loads what the rows need in words: the integrations' names, the reasons
 * they raised with a translation, and the error strings of their config
 * flows. Exactly what Home Assistant's integrations page loads for it.
 */
export const loadEntryTranslations = async (
  hass: HomeAssistant,
  entries: FailedIntegration[],
): Promise<void> => {
  const domains = [...new Set(entries.map((entry) => entry.domain))];
  const errorDomains = [
    ...new Set(
      entries
        .filter((entry) => entry.error_reason_translation_key)
        .map((entry) => entry.error_reason_translation_domain || entry.domain),
    ),
  ];

  await Promise.all([
    hass.loadBackendTranslation("title", domains),
    hass.loadBackendTranslation("config", domains),
    errorDomains.length
      ? hass.loadBackendTranslation("exceptions", errorDomains)
      : undefined,
  ]);
};

/**
 * What `loadEntryTranslations` loads for these entries, as one string: the
 * same for two lists that need the same strings. An entry that starts to
 * raise a translated reason, of its own or another integration, needs
 * more than its name.
 */
export const translationsKey = (entries: FailedIntegration[]): string =>
  [
    ...new Set(
      entries.map((entry) =>
        entry.error_reason_translation_key
          ? `${entry.domain}>${entry.error_reason_translation_domain || entry.domain}`
          : entry.domain,
      ),
    ),
  ]
    .sort()
    .join(",");

/**
 * Why it failed, the way Home Assistant's integrations page says it
 * (`ha-config-integration-page.ts`, `renderConfigEntryError`): the
 * translated message of what was raised, else the integration's own words
 * for that error, else what it said. Nothing when it said nothing: the page
 * says "check the logs" then, which a dashboard has no business sending
 * everybody to.
 */
export const entryReason = (
  hass: HomeAssistant,
  entry: FailedIntegration,
): string => {
  if (!entry.reason) {
    return "";
  }

  if (entry.error_reason_translation_key) {
    const domain = entry.error_reason_translation_domain || entry.domain;
    return (
      hass.localize(
        `component.${domain}.exceptions.${entry.error_reason_translation_key}.message`,
        entry.error_reason_translation_placeholders ?? undefined,
      ) || entry.reason
    );
  }

  return (
    hass.localize(`component.${entry.domain}.config.error.${entry.reason}`) ||
    entry.reason
  );
};

/**
 * Whether reloading can help. Home Assistant refuses to reload an entry in
 * a state that is not recoverable (`ConfigEntryState`), and only a restart
 * clears it.
 */
export const canReload = (entry: FailedIntegration): boolean =>
  entry.state === "setup_error" || entry.state === "setup_retry";

/** Where the integration is in Settings. */
export const integrationPath = (entry: FailedIntegration): string =>
  `/config/integrations/integration/${entry.domain}`;

/** Sorted by integration name, then by title. */
export const sortEntries = (
  hass: HomeAssistant,
  entries: FailedIntegration[],
): FailedIntegration[] =>
  [...entries].sort(
    (a, b) =>
      integrationName(hass, a.domain).localeCompare(
        integrationName(hass, b.domain),
        hass.language,
      ) || a.title.localeCompare(b.title, hass.language),
  );

/**
 * What a reload did:
 *
 * - `working`: it set up.
 * - `still_failing`: Home Assistant reloaded it, and it is in trouble still.
 * - `restart`: Home Assistant says it only finishes after a restart.
 * - `refused`: Home Assistant would not reload it, or could not be asked.
 */
export type ReloadOutcome = "working" | "still_failing" | "restart" | "refused";

/**
 * Reloads an entry the way the integrations page does, with Home
 * Assistant's REST API (`reloadConfigEntry` in the frontend), and says what
 * came of it. Home Assistant answers once the entry set up again, or
 * failed to. Its state then is read back from `config_entries/get`, which
 * every user may call.
 */
export const reloadEntry = async (
  hass: HomeAssistant,
  entry: FailedIntegration,
): Promise<ReloadOutcome> => {
  try {
    const { require_restart: requireRestart } = await hass.callApi<{
      require_restart: boolean;
    }>("POST", `config/config_entries/entry/${entry.entry_id}/reload`);
    if (requireRestart) {
      return "restart";
    }

    const entries = await hass.callWS<{ entry_id: string; state: string }[]>({
      type: "config_entries/get",
      domain: entry.domain,
    });
    const after = entries.find((found) => found.entry_id === entry.entry_id);
    return after?.state === "loaded" ? "working" : "still_failing";
  } catch (error: unknown) {
    console.error("Spook could not reload the integration", error);
    return "refused";
  }
};
