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
    floors: ["attic"],
    dashboards: ["ghost-house", "lovelace"],
    config_entries: ["01JGHOSTMINMAXXXXXXXXXXXXX"],
    blueprints: ["automation:spooky/motion_light.yaml"],
    assist_pipelines: [],
    labels: ["haunted"],
    notify_services: ["everyone"],
    dashboard_resources: ["module|/local/card.js"],
    www_folders: ["."],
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

describe("addSpookExclusion and removeSpookExclusion", () => {
  it("put a dashboard on the list by its URL path", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await addSpookExclusion(hass, "dashboard", "lovelace");
    await removeSpookExclusion(hass, "dashboard", "lovelace");

    expect(hass.callWS).toHaveBeenNthCalledWith(1, {
      type: "spook/exclusions/add",
      kind: "dashboard",
      thing_id: "lovelace",
    });
    expect(hass.callWS).toHaveBeenNthCalledWith(2, {
      type: "spook/exclusions/remove",
      kind: "dashboard",
      thing_id: "lovelace",
    });
  });

  it("put a config entry on the list by its ID", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await expect(
      addSpookExclusion(hass, "config_entry", "01JGHOSTMINMAXXXXXXXXXXXXX"),
    ).resolves.toEqual(exclusions);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/add",
      kind: "config_entry",
      thing_id: "01JGHOSTMINMAXXXXXXXXXXXXX",
    });
  });
});

describe("addSpookExclusion and removeSpookExclusion, the other kinds", () => {
  it("put a blueprint on the list as domain:path", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await expect(
      addSpookExclusion(
        hass,
        "blueprint",
        "automation:spooky/motion_light.yaml",
      ),
    ).resolves.toEqual(exclusions);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/add",
      kind: "blueprint",
      thing_id: "automation:spooky/motion_light.yaml",
    });
  });

  it("put the files straight in www on the list as a dot", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await addSpookExclusion(hass, "www_folder", ".");

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/add",
      kind: "www_folder",
      thing_id: ".",
    });
  });

  it("take a floor off the list by its ID", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(exclusions),
    });

    await removeSpookExclusion(hass, "floor", "attic");

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/exclusions/remove",
      kind: "floor",
      thing_id: "attic",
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
