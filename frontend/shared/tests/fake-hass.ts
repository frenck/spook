/** A `hass` object for tests, with every call it gets written down. */
import { vi } from "vitest";
import type { HomeAssistant } from "../src/hass";

export const fakeHass = (overrides: Partial<HomeAssistant> = {}) => {
  const hass: HomeAssistant = {
    language: "en",
    states: {},
    themes: { darkMode: false },
    connection: {
      subscribeEvents: vi.fn(async () => async () => {}),
      subscribeMessage: vi.fn(async () => async () => {}),
    },
    callWS: vi.fn(),
    callService: vi.fn(),
    localize: vi.fn((key: string) => `<${key}>`),
    loadBackendTranslation: vi.fn(),
    ...overrides,
  };
  return hass;
};
