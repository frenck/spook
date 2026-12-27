import { EventEmitter } from "./vscode.ts";

// What VS Code keeps for an extension, in a map that a test can look into. As
// in VS Code, a value that becomes undefined is gone.
export function fakeMemento(values = new Map<string, unknown>()) {
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) =>
      (values.has(key) ? values.get(key) : fallback) as T,
    async update(key: string, value: unknown) {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
    },
  };
}

// The keychain. Every window with the same map hears of a change when it also
// gets the same `changes`.
export function fakeSecrets(
  values = new Map<string, string>(),
  changes = new EventEmitter<{ key: string }>(),
) {
  return {
    get: async (key: string) => values.get(key),
    async store(key: string, value: string) {
      values.set(key, value);
      changes.fire({ key });
    },
    async delete(key: string) {
      values.delete(key);
      changes.fire({ key });
    },
    onDidChange: changes.event,
  };
}
