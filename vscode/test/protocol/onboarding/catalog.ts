import assert from "node:assert/strict";

import type { EditorClient } from "../../../src/protocol/client.ts";

export const summary = {
  id: "123",
  full_name: "frenck/spook",
  domain: "spook",
  category: "integration",
  custom: false,
  installed: false,
  installed_version: "",
  status: "default",
  can_install: true,
  available_version: "v6.1.0",
};
export const version = "6.1.0";
export const homeassistant = "2026.12.1";

// Home Assistant keeps for each user whether they accepted what the Marketplace
// says about custom integrations. The apps are all the same user, and nobody can
// accept anything as that one.
export function marketplace({ accepted = true } = {}) {
  const calls: unknown[] = [];
  const info = {
    warning_accepted: accepted,
    stage: "running",
    disabled_reason: null,
  };
  const items = [{ ...summary }];
  const detail = {
    ...summary,
    config_flow: true,
    homeassistant,
    beta: false,
    selected_tag: null,
    replaces_built_in: false,
    version_or_commit: "version",
    releases: ["v6.1.0"],
    ref: "v6.1.0",
    default_branch: "main",
  };
  const responses: Record<string, unknown> = {
    "marketplace/info": info,
    "marketplace/repositories/list": items,
    "marketplace/repository/info": detail,
    "marketplace/repository/install": null,
  };
  const request: EditorClient["request"] = async <T>(
    type: string,
    fields?: Record<string, unknown>,
  ) => {
    assert.notEqual(type, "marketplace/warning/accept", "that is for a person");
    calls.push({ type, ...fields });
    return responses[type] as T;
  };
  return { calls, request, info, items, detail, responses };
}
