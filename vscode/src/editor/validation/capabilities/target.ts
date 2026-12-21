import { t } from "../../../i18n.ts";
import { domainName } from "../../home/domain-names.ts";
import { entityDomains } from "../../home/entities.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Entity } from "../../home/entities.ts";
import { entityMatch } from "../../targets/entity-filter.ts";
import type { Target } from "../../targets/target-registry.ts";

const reasons = {
  device_class:
    "The device class of “{0}” does not match the target filter for “{1}”.",
  integration:
    "The integration of “{0}” does not match the target filter for “{1}”.",
  supported_features:
    "The reported features of “{0}” do not match the target filter for “{1}”.",
};

export function targetMismatch(
  action: string,
  selector: unknown,
  state: Entity,
  entry?: Target,
): string | undefined {
  if (
    !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(action) ||
    action.startsWith("homeassistant.") ||
    !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(state.id) ||
    state.id.startsWith("group.") ||
    !state.state ||
    state.state === "unknown" ||
    state.state === "unavailable" ||
    entry?.disabled ||
    (entry && entry.id !== state.id) ||
    !mapping(selector) ||
    Object.hasOwn(selector, "device") ||
    entityMatch(selector, state, entry) !== "no"
  )
    return;

  const { entity } = selector;
  const filters = Array.isArray(entity) ? entity : [entity];
  // Feature masks are specific to a domain. Ignore branches for other
  // domains before explaining a device class, integration or feature mismatch.
  const possible: Record<string, unknown>[] = [];
  for (const filter of filters) {
    if (
      !mapping(filter) ||
      Object.keys(filter).some(
        (key) => key !== "domain" && !Object.hasOwn(reasons, key),
      )
    )
      return;
    if (Object.hasOwn(filter, "domain")) {
      const match = entityMatch({ entity: { domain: filter.domain } }, state);
      if (match === "unknown") return;
      if (match === "no") continue;
    } else if (
      Object.hasOwn(filter, "supported_features") &&
      action.split(".")[0] !== state.id.split(".")[0]
    ) {
      return;
    }
    possible.push(filter);
  }
  if (!possible.length) {
    const domains = entityDomains(selector);
    if (!domains?.length) return;
    const names = domains
      .slice(0, 4)
      .map((domain) => domainName(domain))
      .join(", ");
    return t(
      "“{0}” cannot target “{1}”. Choose from {2}.",
      action,
      state.id,
      names + (domains.length > 4 ? "…" : ""),
    );
  }

  // Only explain a constraint if it rules out every remaining alternative.
  for (const key of [
    "device_class",
    "integration",
    "supported_features",
  ] as const) {
    if (
      possible.every(
        (filter) =>
          entityMatch({ entity: { [key]: filter[key] } }, state, entry) ===
          "no",
      )
    )
      return t(reasons[key], state.id, action);
  }
}
