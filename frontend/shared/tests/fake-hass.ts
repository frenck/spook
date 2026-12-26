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
    floors: {},
    panels: {},
    locale: { language: "en", time_format: "24", time_zone: "server" },
    config: { time_zone: "Europe/Amsterdam" },
    themes: { darkMode: false },
    connection: {
      sendMessagePromise: vi.fn(),
      subscribeEvents: vi.fn(async () => async () => {}),
      subscribeMessage: vi.fn(async () => async () => {}),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    callWS: vi.fn(),
    callApi: vi.fn(),
    fetchWithAuth: vi.fn(),
    callService: vi.fn(),
    localize: vi.fn((key: string) => `<${key}>`),
    loadBackendTranslation: vi.fn(),
    loadFragmentTranslation: vi.fn(),
    formatEntityName: vi.fn((stateObj, name) =>
      typeof name === "string"
        ? name
        : String(stateObj.attributes.friendly_name ?? stateObj.entity_id),
    ),
    formatEntityState: vi.fn((stateObj) =>
      stateObj.attributes.unit_of_measurement
        ? `${stateObj.state}${String(stateObj.attributes.unit_of_measurement)}`
        : stateObj.state,
    ),
    ...overrides,
  };
  return hass;
};
