import { inputFields, type InputField } from "../validation/input-schema.ts";

// The age of the states for what runs all the time while somebody types. That
// asks which entities there are and what they can do, which hardly changes. All
// states of a large home are megabytes, so do not get them for every pause.
export const whileTyping = 60_000;

// Share requests across editors and keystrokes, but never across connections.
export function cached<T>(load: () => Promise<T>, lifetime: number) {
  let pending: Promise<T> | undefined;
  let loaded = 0;
  // Who can do with an older answer says how old it can be.
  return (age = lifetime) => {
    if (!pending || Date.now() >= loaded + age) {
      loaded = Infinity;
      pending = load().then(
        (result) => {
          loaded = Date.now();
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

// Fields and platforms that are missing because a request failed. Most callers
// make do with what is there. A check that wants to know the difference asks.
export const unanswered = new WeakSet<ReadonlyMap<string, unknown>>();

export function nothingKnown() {
  const fields = new Map<string, InputField>();
  unanswered.add(fields);
  return fields;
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
      return load().catch(nothingKnown);
    },
  };
}
