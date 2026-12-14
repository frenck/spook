import { describe, expect, it, vi } from "vitest";
import { updateSpookHappiness } from "../src/websocket/happiness-update";
import { fakeHass } from "./fake-hass";

describe("updateSpookHappiness", () => {
  it("asks spook/happiness/update with the switches", async () => {
    const hass = fakeHass({ callWS: vi.fn().mockResolvedValue(null) });

    await updateSpookHappiness(hass, { automatic_backup_on: false });

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/happiness/update",
      checks: { automatic_backup_on: false },
    });
  });
});
