import { type InputField, inputFields } from "../validation/input-schema.ts";

// The age of the states for what runs all the time while the person types. That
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

// One answer per key, for half a minute. The oldest key makes room.
export function cachedByKey<T>() {
  const answers = new Map<string, () => Promise<T>>();
  return {
    clear: () => answers.clear(),
    delete: (key: string) => answers.delete(key),
    get(key: string, load: () => Promise<T>) {
      let answer = answers.get(key);
      if (!answer) {
        answer = cached(load, 30_000);
        const [oldest] = answers.keys();
        if (answers.size >= 128) answers.delete(oldest);
        answers.set(key, answer);
      }
      return answer();
    },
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
  const schemas = cachedByKey<Map<string, InputField>>();
  return {
    ...schemas,
    get: (name: string) =>
      schemas
        .get(name, async () => inputFields((await request(name))?.schema))
        .catch(nothingKnown),
  };
}
