import { mapping } from "../../../protocol/values.ts";
import { helperDomains } from "./helpers.ts";

export function definitionSource(id: string, integrations?: string[]) {
  const domain = id.split(".")[0];
  if (domain === "automation" || domain === "script") return "managed";
  if (integrations?.length !== 1) return;
  const [platform] = integrations;
  if (platform === "template") return "template";
  if (domain === platform && helperDomains.has(domain)) return "helper";
  if (domain === "scene" && platform === "homeassistant") return "scene";
}

// config/entity_registry/get returns the registry entry directly. Its id is
// the registry row ID, distinct from the integration's opaque unique_id.
export function registryIdentity(
  response: unknown,
  entityId: string,
  platform: string,
): { domain: string; uniqueId: string } | undefined {
  if (
    !mapping(response) ||
    !Object.hasOwn(response, "platform") ||
    response.platform !== platform ||
    !Object.hasOwn(response, "config_entry_id") ||
    response.config_entry_id !== null ||
    !Object.hasOwn(response, "entity_id") ||
    response.entity_id !== entityId ||
    !Object.hasOwn(response, "unique_id")
  )
    return;
  const domain = /^([a-z0-9]+(?:_[a-z0-9]+)*)\.[a-z0-9]+(?:_[a-z0-9]+)*$/.exec(
    entityId,
  )?.[1];
  const uniqueId = response.unique_id;
  if (domain && typeof uniqueId === "string" && uniqueId.trim())
    return { domain, uniqueId };
}
