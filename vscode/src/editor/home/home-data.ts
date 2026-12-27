import type { EditorClient } from "../../protocol/client.ts";
import { listenTo } from "../../protocol/events.ts";
import { type BlueprintKind, blueprints } from "../blueprints/catalog.ts";
import { structureCatalog } from "../completion/structure.ts";
import { dashboardData } from "../dashboards/dashboard-data.ts";
import {
  domainIcons,
  loadCatalog,
  operationIcons,
} from "../icons/icon-catalog.ts";
import { iconPaths } from "../icons/icon-drawings.ts";
import { scriptIdentities } from "../scripts/identities.ts";
import { targetRegistry } from "../targets/target-registry.ts";
import { functionCatalog } from "../templates/template-functions.ts";
import type { InputField } from "../validation/input-schema.ts";
import { actionCatalog, knownActions } from "./action-catalog.ts";
import { cached, schemaCache } from "./cache.ts";
import { configEntries } from "./config-entries.ts";
import { actionDocumentation, platformPage } from "./documentation.ts";
import { entityCatalog } from "./entities.ts";
import { migrationImports } from "./migration-evidence.ts";
import { platformData } from "./platform-data.ts";
import { noteReader } from "./thing-notes.ts";
import {
  stateLabels,
  translatedServices,
  translations,
} from "./translations.ts";

export function homeData(
  client: Pick<EditorClient, "request"> &
    Partial<Pick<EditorClient, "subscribe" | "homeassistant">>,
  capabilities: string[] = [],
  language?: string,
) {
  const installed = {
    automation: cached(() => blueprints(client, "automation"), 30_000),
    script: cached(() => blueprints(client, "script"), 30_000),
  };
  const schemas = schemaCache((action) =>
    client.request("spook/editor/action_schema", { action }),
  );
  const documentation = actionDocumentation(client);
  let labels = translations(client, language, "services");
  function loadActions() {
    return cached(async () => {
      const [raw, resources] = await Promise.all([
        client.request("get_services"),
        labels(),
      ]);
      const services = translatedServices(raw, resources);
      return {
        services,
        actions: actionCatalog(services),
        known: knownActions(raw),
      };
    }, 15_000);
  }
  const supportsScriptIdentities = capabilities.includes("editor.ownership");
  function loadScripts() {
    return cached(
      async () =>
        scriptIdentities(
          supportsScriptIdentities
            ? await client.request("spook/editor/ownership")
            : undefined,
        ),
      15_000,
    );
  }
  let scripts = loadScripts();
  function loadTargets() {
    return cached(
      async () =>
        targetRegistry(await client.request("spook/editor/target_registry")),
      60_000,
    );
  }
  function loadEntities() {
    return cached(async () => {
      const raw = await client.request("get_states");
      const list = entityCatalog(raw);
      const byId = new Map(list.map((state) => [state.id, state]));
      return {
        list,
        byId,
        complete: Array.isArray(raw) && byId.size === raw.length,
      };
    }, 5_000);
  }
  const catalog = capabilities.includes("icons.catalog");
  const supportsTargets = capabilities.includes("target.registry");
  let targets = loadTargets();
  const platforms = platformData(client, capabilities, language, async (id) => {
    // Linked files may contain arbitrary text. Only forward registry IDs.
    if (!supportsTargets) return;
    const registry = await targets();
    const device = registry.lookup("device", id);
    if (registry.complete && !device?.disabled) return device?.id;
  });
  let entities = loadEntities();
  let actionCache = loadActions();

  // The home can change while it answers, and then a part of the answer is old.
  // Ask once more, and after that say nothing over something old.
  async function unchanged<T>(current: () => () => Promise<T>) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const asked = current();
      const answer = await asked();
      if (asked === current()) return answer;
    }
  }

  async function actions(): Promise<
    Awaited<ReturnType<typeof actionCache>> & {
      draftScripts?: ReadonlySet<string>;
      removedScriptFields?: ReadonlyMap<string, ReadonlySet<string>>;
    }
  > {
    // Without an answer there are no suggestions and no warnings.
    const answer = await unchanged(() => actionCache);
    return answer ?? { services: undefined, actions: [], known: undefined };
  }

  const supportsSchemas = capabilities.includes("action.schema");
  return {
    homeAssistantVersion: client.homeassistant,
    ...migrationImports(client),
    // Shared by linked and managed document views of this session.
    attributeLinks: new Map<string, string>(),
    answersWhy: capabilities.includes("entity.why"),
    answersWhyNot: capabilities.includes("automation.why_not"),
    canTry: capabilities.includes("editor.dry_run"),
    knowsIgnored: capabilities.includes("editor.ignored"),
    blueprints: (kind: BlueprintKind, age?: number) => installed[kind](age),
    stateLabels: stateLabels(client, language),
    domainTitles: translations(client, language ?? "en", "title"),
    entityKinds: translations(client, language ?? "en", "entity_component"),
    dashboard: dashboardData(client, capabilities),
    icons:
      catalog || capabilities.includes("mdi.paths")
        ? iconPaths(client, catalog)
        : undefined,
    domainIcon: domainIcons(client),
    operationIcon: operationIcons(client),
    iconCatalog: catalog ? loadCatalog(client) : undefined,
    platforms,
    supportsPlatforms: capabilities.includes("platform.schema"),
    supportsSchemas,
    supportsScriptIdentities,
    supportsSearch: capabilities.includes("editor.search"),
    supportsEntityRuns: capabilities.includes("entity.runs"),
    async scripts() {
      const current = scripts;
      const result = await current();
      // A reload or registry rename can reassign an action while ownership
      // is loading. Do not navigate or rewrite a call using the old identity.
      return current === scripts ? result : scriptIdentities(undefined);
    },
    invalidateActions(registered = false) {
      if (registered) labels = translations(client, language, "services");
      scripts = loadScripts();
      schemas.clear();
      actionCache = loadActions();
    },
    async schema(action: string) {
      if (!supportsSchemas) return new Map<string, InputField>();
      const current = actionCache;
      const fields = await schemas.get(action);
      return current === actionCache ? fields : new Map<string, InputField>();
    },
    structure: cached(
      async () =>
        capabilities.includes("yaml.structure")
          ? structureCatalog(await client.request("spook/editor/structure"))
          : undefined,
      300_000,
    ),
    configEntries: cached(
      async () => configEntries(await client.request("config_entries/get")),
      30000,
    ),
    functions: cached(
      async () =>
        capabilities.includes("template.functions")
          ? functionCatalog(
              await client.request("spook/editor/template_functions"),
            )
          : [],
      30_000,
    ),
    actions,
    async platformDocs(scope: "trigger" | "condition", id: string) {
      return platformPage(
        scope,
        id,
        id.includes(".") ? await documentation(id, false) : undefined,
      );
    },
    async actionDocs(id: string) {
      const catalog = await actions();
      if (!catalog.actions.some((action) => action.id === id)) return;
      const [domain, service] = id.split(".");
      const resources = await labels();
      const name = resources?.[`component.${domain}.services.${service}.name`];
      return documentation(id, typeof name === "string" && !!name.trim());
    },
    entities: async (age?: number) => (await entities(age)).list,
    // What people wrote down in Spook about an entity, a device or a place.
    notesOn: capabilities.includes("editor.notes")
      ? noteReader(client)
      : undefined,
    async inventory(age?: number) {
      if (!supportsTargets) return;
      // The home can change while it answers, and a repair relies on this. Ask
      // once more, then say nothing over something old.
      for (let attempt = 0; attempt < 2; attempt++) {
        const asked = [targets, entities];
        const [registry, states] = await Promise.all([
          targets(),
          entities(age),
        ]);
        if (asked[0] !== targets || asked[1] !== entities) continue;
        if (!registry.complete || !states.complete) return;
        return { registry, states: states.byId };
      }
    },
    supportsTargets,
    async targets() {
      if (!supportsTargets) return;
      return unchanged(() => targets).catch(() => undefined);
    },
    invalidateEntities() {
      entities = loadEntities();
    },
    invalidateTargets() {
      platforms.invalidateDevices();
      scripts = loadScripts();
      targets = loadTargets();
      entities = loadEntities();
    },
  };
}

export type HomeData = ReturnType<typeof homeData>;

// Short cache lifetimes also cover homes where event subscriptions fail.
export function watchHome(
  client: Pick<EditorClient, "subscribe">,
  data: HomeData,
  onChange?: (type: string, event: unknown) => void,
) {
  const stops: (() => void)[] = [];
  function watch(types: string[], invalidate?: (type: string) => void) {
    stops.push(
      listenTo(client, types, (type, event) => {
        invalidate?.(type);
        onChange?.(type, event);
      }),
    );
  }

  watch(["service_registered", "service_removed"], (type) =>
    data.invalidateActions(type === "service_registered"),
  );
  if (onChange) {
    watch(["automation_reloaded", "scene_reloaded"]);
    watch(["lovelace_updated", "panels_updated"], data.dashboard.invalidate);
  }
  // An ignore, one that ends, a rule that is switched off and an item that is
  // left out all change the issues of Home Assistant.
  if (onChange && data.knowsIgnored) watch(["repairs_issue_registry_updated"]);
  if (data.supportsTargets) {
    watch(
      ["entity", "device", "area", "floor", "label"].map(
        (kind) => kind + "_registry_updated",
      ),
      data.invalidateTargets,
    );
  } else if (data.supportsScriptIdentities) {
    // Ownership and the target registry are negotiated independently.
    watch(["entity_registry_updated"], data.invalidateTargets);
  }

  return () => {
    for (const stop of stops) stop();
  };
}
