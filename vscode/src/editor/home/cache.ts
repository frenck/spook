import { inputFields, type InputField } from "../validation/input-schema.ts";

// Share requests across editors and keystrokes, but never across connections.
export function cached<T>(load: () => Promise<T>, lifetime: number) {
  let pending: Promise<T> | undefined;
  let expires = 0;
  return () => {
    if (!pending || Date.now() >= expires) {
      expires = Infinity;
      pending = load().then(
        (result) => {
          expires = Date.now() + lifetime;
          return result;
        },
        (error) => {
          pending = undefined;
          throw error;
        },
      );
    }
    return pending;
  };
}

// Each connection owns separate caches for actions, triggers and conditions.
export function schemaCache(
  request: (name: string) => Promise<{ schema: unknown }>,
) {
  const entries = new Map<string, () => Promise<Map<string, InputField>>>();
  return {
    clear: () => entries.clear(),
    delete: (name: string) => entries.delete(name),
    async get(name: string) {
      let load = entries.get(name);
      if (!load) {
        load = cached(
          async () => inputFields((await request(name))?.schema),
          30_000,
        );
        if (entries.size >= 128) entries.delete(entries.keys().next().value!);
        entries.set(name, load);
      }
      return load().catch(() => new Map<string, InputField>());
    },
  };
}
