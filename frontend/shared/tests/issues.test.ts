import { describe, expect, it, vi } from "vitest";
import {
  fetchSpookIssueOwners,
  type SpookIssueOwners,
} from "../src/websocket/issues-owners";
import { fakeHass } from "./fake-hass";

const owners: SpookIssueOwners = {
  owners: {
    "automation_unknown_entity_references_automation.hallway_0123456789ab": {
      kind: "entity",
      thing_id: "automation.hallway",
    },
    template_unknown_entity_references_01JGHOSTXXXXXXXXXXXXXXXXXX_ba9876543210:
      {
        kind: "config_entry",
        thing_id: "01JGHOSTXXXXXXXXXXXXXXXXXX",
      },
  },
};

describe("fetchSpookIssueOwners", () => {
  it("asks spook/issues/owners", async () => {
    const hass = fakeHass({
      callWS: vi.fn().mockResolvedValue(owners),
    });

    await expect(fetchSpookIssueOwners(hass)).resolves.toEqual(owners);
    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/issues/owners",
    });
  });
});
