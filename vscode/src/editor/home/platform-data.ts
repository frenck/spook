import { translatedMetadata, translations } from "./translations.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { cached, schemaCache, unanswered } from "./cache.ts";
import { inputFields, type InputField } from "../validation/input-schema.ts";

export type Scope = "trigger" | "condition";
type Client = Pick<EditorClient, "request"> &
  Partial<Pick<EditorClient, "subscribe">>;
type Catalog = Map<string, Record<string, unknown>>;

const command = "spook/editor/platform_schema";
const identifier = /^[a-z0-9_]+(?:\.[a-z0-9_]+)?$/;

function platforms(
  client: Client,
  kind: Scope,
  supported: boolean,
  language?: string,
) {
  const category = kind === "trigger" ? "triggers" : "conditions";
  const labels = translations(client, language, category);
  const descriptions: Catalog = new Map();
  const schemas = schemaCache((platform) =>
    client.request(command, { kind, platform }),
  );
  let disposed = false;
  let ready: Promise<void> | undefined;
  let finish: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;

  const classic = cached(async () => {
    if (!supported) return;
    const result = await client.request<{ platforms: unknown; base?: unknown }>(
      command,
      {
        kind,
      },
    );
    return {
      names: Array.isArray(result?.platforms) ? result.platforms : [],
      base: inputFields(result?.base),
    };
  }, 30_000);

  // The acknowledgement contains no data. Home Assistant sends an initial
  // snapshot as an event, then only newly registered platform descriptions.
  function subscribe() {
    return new Promise<void>((resolve) => {
      if (!client.subscribe) return resolve();
      const timer = setTimeout(resolve, 1500);
      finish = () => {
        clearTimeout(timer);
        resolve();
      };
      void client
        .subscribe(kind + "_platforms/subscribe", {}, (event) => {
          if (disposed || !mapping(event)) return;
          for (const [id, meta] of Object.entries(event)) {
            if (!identifier.test(id) || !mapping(meta)) continue;
            descriptions.set(id, meta);
            schemas.delete(id);
          }
          finish?.();
        })
        .then(
          (stop) => {
            if (disposed) stop();
            else unsubscribe = stop;
          },
          (error: unknown) => {
            finish?.();
            // A missing or denied stream won't become available by typing
            // another character. A new connection gets its own catalog.
            if (
              error instanceof Error &&
              "code" in error &&
              (error.code === "unknown_command" ||
                error.code === "unauthorized")
            )
              return;
            ready = undefined;
          },
        );
    });
  }

  return {
    async base(): Promise<Map<string, InputField>> {
      if (disposed) return new Map();
      const result = await classic().catch(() => undefined);
      return result?.base ?? new Map();
    },
    async catalog(): Promise<Catalog> {
      if (disposed) return new Map();
      const [info, resources] = await Promise.all([
        classic().catch(() => undefined),
        labels(),
        (ready ??= subscribe()),
      ]);
      const result: Catalog = new Map();
      if (disposed) return result;
      if (!info) unanswered.add(result);
      for (const name of info?.names ?? [])
        if (typeof name === "string" && identifier.test(name))
          result.set(name, {});
      for (const [id, meta] of descriptions) {
        const [domain, name] = id.split(".");
        result.set(
          id,
          resources && name
            ? translatedMetadata(
                meta,
                resources,
                `component.${domain}.${category}.${name}`,
              )
            : meta,
        );
      }
      return result;
    },
    async schema(platform: string): Promise<Map<string, InputField>> {
      if (disposed || !supported || !identifier.test(platform))
        return new Map();
      const result = await schemas.get(platform);
      return disposed ? new Map() : result;
    },
    dispose() {
      disposed = true;
      finish?.();
      unsubscribe?.();
      unsubscribe = undefined;
      schemas.clear();
      descriptions.clear();
    },
  };
}

export function platformData(
  client: Client,
  capabilities: string[],
  language?: string,
  knownDevice?: (id: string) => Promise<string | undefined>,
) {
  let disposed = false;
  let generation = 0;
  let last:
    { scope: Scope; id: string; load: () => Promise<unknown> } | undefined;
  function invalidateDevices() {
    generation++;
    last = undefined;
  }
  const supported = capabilities.includes("platform.schema");
  const sources = {
    trigger: platforms(client, "trigger", supported, language),
    condition: platforms(client, "condition", supported, language),
  };
  return {
    invalidateDevices,
    async device(scope: Scope, deviceId: string) {
      if (!knownDevice || disposed) return;
      const current = generation;
      const id = await knownDevice(deviceId).catch(() => undefined);
      if (!id || current !== generation) return;
      // Share a burst of keystrokes without retaining every device's list.
      if (last?.scope !== scope || last.id !== id) {
        last = {
          scope,
          id,
          load: cached(
            () =>
              client
                .request(`device_automation/${scope}/list`, { device_id: id })
                .catch(() => undefined),
            15_000,
          ),
        };
      }
      const result = await last.load();
      if (current === generation) return result;
    },
    base: (scope: Scope) => sources[scope].base(),
    catalog: (scope: Scope) => sources[scope].catalog(),
    schema: (scope: Scope, platform: string) => sources[scope].schema(platform),
    dispose() {
      disposed = true;
      invalidateDevices();
      sources.trigger.dispose();
      sources.condition.dispose();
    },
  };
}
