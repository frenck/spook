type Action = {
  id: string;
  name?: string;
  description?: string;
};

const identifier = /^[a-z0-9_]+$/;

function mapping(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function actionCatalog(services: unknown): Action[] {
  if (!mapping(services)) return [];
  const actions: Action[] = [];
  for (const [domain, entries] of Object.entries(services)) {
    if (!identifier.test(domain) || !mapping(entries)) continue;
    for (const [service, metadata] of Object.entries(entries)) {
      if (!identifier.test(service) || !mapping(metadata)) continue;
      const action: Action = { id: `${domain}.${service}` };
      for (const key of ["name", "description"] as const) {
        const value = metadata[key];
        if (typeof value === "string" && value.trim())
          action[key] = value.trim();
      }
      actions.push(action);
    }
  }
  return actions.sort((a, b) => a.id.localeCompare(b.id));
}
