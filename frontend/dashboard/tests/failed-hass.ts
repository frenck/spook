/**
 * A Home Assistant with integrations in trouble, for the failed
 * integrations card and badge: `spook/failed_integrations/subscribe`
 * answers, and a test sends it what Spook would.
 */
import { vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  FailedIntegration,
  SpookFailedIntegrationsEvent,
} from "@spook/shared/websocket/failed-integrations-subscribe";
import { fakeHass } from "../../shared/tests/fake-hass";

/** One entry in trouble, the way Spook sends it. */
export const failed = (
  overrides: Partial<FailedIntegration> = {},
): FailedIntegration => ({
  entry_id: "abc",
  domain: "hue",
  title: "Hue Bridge",
  only_entry: true,
  state: "setup_retry",
  reason: null,
  error_reason_translation_domain: null,
  error_reason_translation_key: null,
  error_reason_translation_placeholders: null,
  since: null,
  trying: false,
  ...overrides,
});

export const failedHass = ({
  admin = true,
  strings = {},
  token = "secret",
  entryStateAfterReload = "loaded",
}: {
  admin?: boolean;
  strings?: Record<string, string>;
  token?: string | null;
  entryStateAfterReload?: string;
} = {}) => {
  let send: ((event: SpookFailedIntegrationsEvent) => void) | undefined;
  let currentToken = token;
  const ready = new Set<() => void>();

  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Frenck", is_admin: admin },
    connection: {
      ...fakeHass().connection,
      subscribeMessage: vi.fn(async (callback) => {
        const mine = callback as (event: SpookFailedIntegrationsEvent) => void;
        send = mine;
        return async () => {
          // Ended late, after a new subscription took over: leave that one.
          if (send === mine) {
            send = undefined;
          }
        };
      }) as HomeAssistant["connection"]["subscribeMessage"],
      addEventListener: vi.fn((type: string, callback: () => void) => {
        if (type === "ready") {
          ready.add(callback);
        }
      }),
      removeEventListener: vi.fn((_: string, callback: () => void) => {
        ready.delete(callback);
      }),
    },
    callWS: vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === "brands/access_token") {
        if (currentToken === null) {
          throw { code: "unknown_command", message: "Unknown command." };
        }
        return { token: currentToken };
      }
      if (message.type === "config_entries/get") {
        return [{ entry_id: "abc", state: entryStateAfterReload }];
      }
      throw new Error(`Unexpected ${message.type}`);
    }) as HomeAssistant["callWS"],
    callApi: vi.fn(async () => ({
      require_restart: false,
    })) as HomeAssistant["callApi"],
    localize: vi.fn(
      (key: string, values?: Record<string, unknown>) =>
        strings[key] ??
        (key.startsWith("component.spook.")
          ? values
            ? `<${key} ${JSON.stringify(values)}>`
            : `<${key}>`
          : ""),
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    /** Spook says what is in trouble now. */
    report: (entries: FailedIntegration[]) => send?.({ entries }),
    /** Spook unloads. */
    unload: () => send?.({ not_loaded: true }),
    /** Home Assistant hands out another token from now on. */
    setToken: (next: string | null) => {
      currentToken = next;
    },
    /** The connection comes back, after Home Assistant restarted. */
    reconnect: () => {
      for (const callback of ready) {
        callback();
      }
    },
  };
};
