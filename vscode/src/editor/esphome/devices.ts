import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { nodeNamePattern } from "./identity.ts";

export async function devices(remote: Remote) {
  const result = await remote.client
    .request("spook/editor/esphome_nodes", {})
    .catch(() => undefined);
  if (!mapping(result) || !mapping(result.nodes)) return;
  const nodes = new Map<string, string>();
  const names = new Set<string>();
  for (const [id, name] of Object.entries(result.nodes)) {
    if (
      !validLinkId("device", id) ||
      typeof name !== "string" ||
      !nodeNamePattern.test(name) ||
      names.has(name)
    )
      return;
    names.add(name);
    nodes.set(id, name);
  }
  const builders = new Map<string, string>();
  if (mapping(result.builders)) {
    for (const [id, slug] of Object.entries(result.builders))
      if (
        nodes.has(id) &&
        typeof slug === "string" &&
        /^[a-z0-9]+_[a-z0-9_-]+$/.test(slug)
      )
        builders.set(id, slug);
  }
  return { nodes, builders };
}
