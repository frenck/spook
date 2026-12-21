import { t } from "../../i18n.ts";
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
    throw new Error(
      t("Choose a single-line watch name of up to 64 characters."),
    );
  const { template } = value;
  if (
    typeof template !== "string" ||
    template.length > 4096 ||
    !/\{[{%#]/.test(template) ||
    /!secret\b/i.test(template)
  )
    throw new Error(
      t("Choose a template of up to 4096 characters without secrets."),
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
    throw new Error(t("The saved template watches could not be read."));
  }

  // Sign-out and Watch may have separate stores backed by the same secrets.
  // Queue before hashing so a later clear cannot overtake a pending save.
  function change<T>(home: string, mutate: (key: string) => PromiseLike<T>) {
    const pending = writes.get(secrets) ?? Promise.resolve();
    const result = pending.then(() => storageKey(home)).then(mutate);
    writes.set(
      secrets,
      result.then(
        () => {},
        () => {},
      ),
    );
    return result;
  }

  async function list(home: string) {
    await writes.get(secrets);
    return read(await storageKey(home));
  }

  // Compare against the name the user saw, then return the stored name.
  // Another window may have removed or renamed this watch during the prompt.
  async function save(home: string, pin: TemplatePin, previous?: string) {
    const next = checked(pin);
    return change(home, async (key) => {
      const pins = await read(key);
      const index = pins.findIndex((item) => item.template === next.template);
      const current = pins[index]?.name;
      if (current !== previous || current === next.name) return current;
      if (index >= 0) {
        pins[index] = next;
      } else {
        if (pins.length >= limit)
          throw new Error(
            t("Remove a saved template before saving more than 10."),
          );
        pins.push(next);
      }
      await secrets.store(key, JSON.stringify(pins));
      return next.name;
    });
  }

  async function remove(home: string, pin: TemplatePin) {
    const target = checked(pin);
    return change(home, async (key) => {
      const pins = await read(key);
      const index = pins.findIndex((item) => item.template === target.template);
      if (pins[index]?.name !== target.name) return pins[index]?.name;
      pins.splice(index, 1);
      if (pins.length) await secrets.store(key, JSON.stringify(pins));
      else await secrets.delete(key);
    });
  }

  function move(
    home: string,
    template: string,
    direction: -1 | 1,
    expected: readonly string[],
  ): Promise<boolean> {
    const order = [...expected];
    return change(home, async (key) => {
      const pins = await read(key);
      if (
        pins.length !== order.length ||
        pins.some((pin, index) => pin.template !== order[index])
      )
        return false;
      const index = order.indexOf(template);
      const next = index + direction;
      if (index < 0 || !pins[next]) return false;
      [pins[index], pins[next]] = [pins[next], pins[index]];
      await secrets.store(key, JSON.stringify(pins));
      return true;
    });
  }

  function clear(home: string) {
    return change(home, (key) => secrets.delete(key));
  }
  return { list, save, remove, move, clear };
}
