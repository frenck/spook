import { mapping } from "../../../protocol/values.ts";

// config/entity_registry/get returns the registry entry directly. Its id is
// the registry row ID, distinct from the integration's opaque unique_id.
export function templateIdentity(
  response: unknown,
  entityId: string,
): { domain: string; uniqueId: string } | undefined {
  if (
    !mapping(response) ||
    !Object.hasOwn(response, "platform") ||
    response.platform !== "template" ||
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
