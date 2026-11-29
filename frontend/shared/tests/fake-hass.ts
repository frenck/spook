/** A `hass` object for tests, with every call it gets written down. */
import { vi } from "vitest";
import type { HomeAssistant } from "../src/hass";

export const fakeHass = (overrides: Partial<HomeAssistant> = {}) => {
  const hass: HomeAssistant = {
    language: "en",
    states: {},
    entities: {},
    devices: {},
    areas: {},
    locale: { language: "en", time_format: "24", time_zone: "server" },
    config: { time_zone: "Europe/Amsterdam" },
    themes: { darkMode: false },
    connection: {
      subscribeEvents: vi.fn(async () => async () => {}),
      subscribeMessage: vi.fn(async () => async () => {}),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    callWS: vi.fn(),
    callService: vi.fn(),
    localize: vi.fn((key: string) => `<${key}>`),
    loadBackendTranslation: vi.fn(),
    formatEntityState: vi.fn((stateObj) => `${stateObj.state} (shown)`),
    formatEntityName: vi.fn((stateObj, name) =>
      typeof name === "string"
        ? name
        : String(stateObj.attributes.friendly_name ?? stateObj.entity_id),
    ),
    ...overrides,
  };
  return hass;
};
