import { describe, expect, it, vi } from "vitest";
import {
  fetchSpookExclusions,
  type SpookExclusions,
} from "../src/websocket/exclusions-list";
import {
  ERR_NO_LABEL_NAME,
  makeSpookExclusionLabel,
} from "../src/websocket/exclusions-make-label";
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

describe("makeSpookExclusionLabel", () => {
  it("asks spook/exclusions/make_label", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue({ label_id: "excluded_from_spook" }),
    });

    await expect(makeSpookExclusionLabel(hass)).resolves.toEqual({
      label_id: "excluded_from_spook",
    });
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/make_label",
    });
  });

  it("names the error of a label Spook has no name for", () => {
    expect(ERR_NO_LABEL_NAME).toBe("no_label_name");
  });
});
