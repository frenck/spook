/**
 * A Home Assistant with automations Spook holds, for the held automations
 * card and badge: `spook/held_automations/subscribe` answers, and a test
 * sends it what Spook would.
 */
import { vi } from "vitest";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type {
  HeldAutomations,
  SpookHeldAutomationsEvent,
} from "@spook/shared/websocket/held-automations-subscribe";
import { fakeHass } from "../../shared/tests/fake-hass";

export const automation = (
  entityId: string,
  state: string,
  name?: string,
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: name ? { friendly_name: name } : {},
  last_changed: "2026-11-29T08:00:00+00:00",
  last_updated: "2026-11-29T08:00:00+00:00",
});

export const heldHass = (
  states: HassEntity[] = [],
  { refuse }: { refuse?: unknown } = {},
) => {
  let send: ((event: SpookHeldAutomationsEvent) => void) | undefined;

  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Frenck", is_admin: true },
    states: Object.fromEntries(states.map((item) => [item.entity_id, item])),
    connection: {
      ...fakeHass().connection,
      subscribeMessage: vi.fn(async (callback) => {
        if (refuse !== undefined) {
          throw refuse;
        }
        send = callback as (event: SpookHeldAutomationsEvent) => void;
        return async () => {
          send = undefined;
        };
      }) as HomeAssistant["connection"]["subscribeMessage"],
    },
    callService: vi.fn(async () => undefined),
    localize: vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });

  return {
    hass,
    /** Spook says what it holds now. */
    hold: (held: HeldAutomations) => send?.({ held }),
    /** Spook unloads. */
    unload: () => send?.({ not_loaded: true }),
  };
};
