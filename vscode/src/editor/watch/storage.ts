import type { SecretStorage } from "vscode";
import { mapping } from "../../protocol/values.ts";

export type TemplatePin = { name: string; template: string };

const limit = 10;
const writes = new WeakMap<SecretStorage, Promise<void>>();

async function storageKey(home: string) {
  const bytes = new TextEncoder().encode(home);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "spook.templatePins:" +
    Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")
  );
}

function checked(value: unknown): TemplatePin {
  if (
    !mapping(value) ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    value.name.length > 64 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\$\(/u.test(value.name)
  )
    throw new Error("Choose a single-line watch name of up to 64 characters.");
  const { template } = value;
  if (
    typeof template !== "string" ||
    template.length > 4096 ||
    !/\{[{%#]/.test(template) ||
    /!secret\b/i.test(template)
  )
    throw new Error(
      "Choose a template of up to 4096 characters without secrets.",
    );
  // A Watch row can also hold a rendered value. Never persist that value.
  return { name: value.name.trim(), template };
}

export function templatePins(secrets: SecretStorage) {
  async function read(key: string): Promise<TemplatePin[]> {
    const raw = await secrets.get(key);
    if (raw === undefined) return [];
    try {
      const values: unknown = JSON.parse(raw);
      if (Array.isArray(values) && values.length <= limit) {
        const pins = values.map(checked);
        if (new Set(pins.map((pin) => pin.template)).size === pins.length)
          return pins;
      }
    } catch {
      // JSON parse errors can contain private template fragments.
    }
    throw new Error("The saved template watches could not be read.");
  }

  // Sign-out and Watch may have separate stores backed by the same secrets.
  // Queue before hashing so a later clear cannot overtake a pending save.
  function change(home: string, mutate: (key: string) => PromiseLike<void>) {
    const pending = writes.get(secrets) ?? Promise.resolve();
    const result = pending.then(() => storageKey(home)).then(mutate);
    writes.set(
      secrets,
      result.catch(() => {}),
    );
    return result;
  }

  async function list(home: string) {
    await writes.get(secrets);
    return read(await storageKey(home));
  }

  async function save(home: string, pin: TemplatePin) {
    const next = checked(pin);
    return change(home, async (key) => {
      const pins = await read(key);
      const index = pins.findIndex((item) => item.template === next.template);
      if (index >= 0) {
        if (pins[index].name === next.name) return;
        pins[index] = next;
      } else {
        if (pins.length >= limit)
          throw new Error(
            "Remove a saved template before saving more than 10.",
          );
        pins.push(next);
      }
      await secrets.store(key, JSON.stringify(pins));
    });
  }

  async function remove(home: string, pin: TemplatePin) {
    const target = checked(pin);
    return change(home, async (key) => {
      const pins = await read(key);
      const remaining = pins.filter(
        (item) =>
          item.template !== target.template || item.name !== target.name,
      );
      if (remaining.length === pins.length) return;
      if (remaining.length) await secrets.store(key, JSON.stringify(remaining));
      else await secrets.delete(key);
    });
  }

  function clear(home: string) {
    return change(home, (key) => secrets.delete(key));
  }
  return { list, save, remove, clear };
}
