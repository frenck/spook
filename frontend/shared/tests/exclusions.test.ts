import { describe, expect, it, vi } from "vitest";
import { addSpookExclusion } from "../src/websocket/exclusions-add";
import {
  fetchSpookExclusions,
  type SpookExclusionsAnswer,
} from "../src/websocket/exclusions-list";
import {
  ERR_NO_LABEL_NAME,
  makeSpookExclusionLabel,
} from "../src/websocket/exclusions-make-label";
import { removeSpookExclusion } from "../src/websocket/exclusions-remove";
import { fakeHass } from "./fake-hass";

const exclusions: SpookExclusionsAnswer = {
  label_id: "excluded_from_spook",
  entities: ["automation.haunted"],
  devices: [],
  areas: ["attic"],
  excluded: {
    entities: ["alert.haunted"],
    devices: ["a_device"],
    areas: [],
  },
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

describe("addSpookExclusion", () => {
  it("asks spook/exclusions/add, with the kind and the ID", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await expect(
      addSpookExclusion(hass, "entity", "alert.haunted"),
    ).resolves.toEqual(exclusions);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/add",
      kind: "entity",
      thing_id: "alert.haunted",
    });
  });
});

describe("removeSpookExclusion", () => {
  it("asks spook/exclusions/remove, with the kind and the ID", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await expect(
      removeSpookExclusion(hass, "device", "a_device"),
    ).resolves.toEqual(exclusions);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/remove",
      kind: "device",
      thing_id: "a_device",
    });
  });
});
