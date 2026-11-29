import { describe, expect, it, vi } from "vitest";
import {
  fetchSpookExclusions,
  type SpookExclusions,
} from "../src/websocket/exclusions-list";
import { fakeHass } from "./fake-hass";

const exclusions: SpookExclusions = {
  label_id: "excluded_from_spook",
  entities: ["automation.haunted"],
  devices: [],
  areas: ["attic"],
};

describe("fetchSpookExclusions", () => {
  it("asks spook/exclusions/list", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await expect(fetchSpookExclusions(hass)).resolves.toEqual(exclusions);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/list",
    });
  });
});
