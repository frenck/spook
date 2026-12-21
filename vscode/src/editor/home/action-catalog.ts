import { compareText } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

type Action = {
  id: string;
  name?: string;
  description?: string;
};

const identifier = /^[a-z0-9_]+$/;

// Completion can use a partial response. A missing ID is only evidence
// for a warning when every domain and service could be read.
function* registrations(services: unknown) {
  if (!mapping(services)) return;
  for (const [domain, entries] of Object.entries(services)) {
    if (!identifier.test(domain) || !mapping(entries)) {
      yield undefined;
      continue;
    }
    for (const [service, metadata] of Object.entries(entries)) {
      if (!identifier.test(service) || !mapping(metadata)) yield undefined;
      else yield { id: `${domain}.${service}`, metadata };
    }
  }
}

export function knownActions(
  services: unknown,
): ReadonlySet<string> | undefined {
  const ids = new Set<string>();
  for (const entry of registrations(services)) {
    if (!entry) return;
    ids.add(entry.id);
  }
  return ids.size ? ids : undefined;
}

export function actionCatalog(services: unknown): Action[] {
  const actions: Action[] = [];
  for (const entry of registrations(services)) {
    if (!entry) continue;
    const action: Action = { id: entry.id };
    for (const key of ["name", "description"] as const) {
      const value = entry.metadata[key];
      if (typeof value === "string" && value.trim()) action[key] = value.trim();
    }
    actions.push(action);
  }
  return actions.sort((a, b) => compareText(a.id, b.id));
}

export function actionMetadata(services: unknown, action: string) {
  const [domain, service, extra] = action.split(".");
  if (!domain || !service || extra !== undefined || !mapping(services)) return;
  const entries = services[domain];
  if (!mapping(entries)) return;
  const metadata = entries[service];
  if (mapping(metadata)) return metadata;
}
