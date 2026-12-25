import type { SecretStorage } from "vscode";
import { mapping } from "../../protocol/values.ts";

export type TemplatePin = {
  template: string;
  name?: string;
  paused?: boolean;
  // Fingerprints of the accounts that agreed to send this template.
  accounts?: string[];
};

// With trouble, these are not what is stored. They last as long as the window.
export type Kept = { pins: TemplatePin[]; trouble?: "read" | "store" };

export const limit = 10;
const prefix = "spook.templatePins:";

// Signing out and Watch have a store of their own, on top of the same secrets.
type Shared = { writes: Promise<void>; seen: Map<string, Kept> };
const shared = new WeakMap<SecretStorage, Shared>();

async function storageKey(home: string) {
  const bytes = new TextEncoder().encode(home);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    prefix +
    Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export function plainName(name: string) {
  return (
    !!name.trim() &&
    name.trim().length <= 64 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\$\(/u.test(name)
  );
}

export function canWatch(template: unknown): template is string {
  return (
    typeof template === "string" &&
    template.length <= 4096 &&
    /\{[{%#]/.test(template) &&
    !/!secret\b/i.test(template)
  );
}

function checked(value: unknown): TemplatePin {
  if (!mapping(value)) throw new Error("Not a template watch");
  const { template, name, paused, accounts = [] } = value;
  if (
    !canWatch(template) ||
    (name !== undefined && (typeof name !== "string" || !plainName(name))) ||
    (paused !== undefined && typeof paused !== "boolean") ||
    !Array.isArray(accounts) ||
    !accounts.every((id) => typeof id === "string" && /^\w{1,64}$/.test(id))
  )
    throw new Error("Not a template watch");
  // A Watch row can also hold a rendered value. Never persist that value.
  return {
    template,
    ...(name && { name: name.trim() }),
    ...(paused && { paused }),
    ...(accounts.length && { accounts }),
  };
}

function checkedList(values: unknown) {
  if (!Array.isArray(values) || values.length > limit)
    throw new Error("Not a list of template watches");
  const pins = values.map(checked);
  if (new Set(pins.map((pin) => pin.template)).size !== pins.length)
    throw new Error("The same template twice");
  return pins;
}

export function templatePins(secrets: SecretStorage) {
  let known = shared.get(secrets);
  if (!known) {
    known = { writes: Promise.resolve(), seen: new Map() };
    shared.set(secrets, known);
  }
  const state = known;

  async function read(key: string): Promise<Kept> {
    const before = state.seen.get(key);
    // This window has changes that are not stored.
    if (before?.trouble) return before;
    try {
      const raw = await secrets.get(key);
      const pins = raw === undefined ? [] : checkedList(JSON.parse(raw));
      state.seen.set(key, { pins });
      return { pins };
    } catch {
      // The error can contain private template fragments.
      return { pins: before?.pins ?? [], trouble: "read" };
    }
  }

  // Queue before hashing so a later clear cannot overtake a pending save.
  function enqueue<T>(home: string, work: (key: string) => PromiseLike<T>) {
    const result = state.writes.then(() => storageKey(home)).then(work);
    state.writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  // In the same queue: a read that is late would bring back what was cleared.
  function list(home: string) {
    return enqueue(home, read);
  }

  // Another window can have changed the list, so `edit` gets what is stored
  // now, and changes only what it is about. Without a return value, nothing
  // changes. What cannot be read is never written over.
  function change(
    home: string,
    edit: (pins: readonly TemplatePin[]) => TemplatePin[] | undefined,
    current: () => boolean = () => true,
  ): Promise<Kept | undefined> {
    return enqueue(home, async (key) => {
      const kept = await read(key);
      if (!current()) return;
      const edited = edit(kept.pins);
      if (!edited) return kept;

      const pins = checkedList(edited);
      let { trouble } = kept;
      if (!trouble)
        try {
          if (pins.length) await secrets.store(key, JSON.stringify(pins));
          else await secrets.delete(key);
        } catch {
          trouble = "store";
        }
      const next = { pins, ...(trouble && { trouble }) };
      state.seen.set(key, next);
      return next;
    });
  }

  function clear(home: string) {
    return enqueue(home, (key) => {
      state.seen.delete(key);
      return secrets.delete(key);
    });
  }

  // Two homes that become one, the one that stays first. Somebody agreed to
  // send a template to the home it was for, so that is asked again.
  async function together(from: string, into: string) {
    const [kept, more] = await Promise.all([list(into), list(from)]);
    if (kept.trouble || more.trouble)
      throw new Error("The template watches cannot be read");
    return [
      ...kept.pins,
      ...more.pins
        .filter(
          ({ template }) => !kept.pins.some((pin) => pin.template === template),
        )
        .map(({ accounts: _, ...pin }) => pin),
    ];
  }

  async function tooMany(from: string, into: string) {
    return Math.max(0, (await together(from, into)).length - limit);
  }

  async function adopt(from: string, into: string) {
    const pins = await together(from, into);
    const kept = await change(into, () => pins);
    if (kept?.trouble) throw new Error("The template watches were not stored");
  }

  // Also hears this window itself.
  function onChange(run: () => void) {
    return secrets.onDidChange(({ key }) => {
      if (key.startsWith(prefix)) run();
    });
  }

  return { list, change, clear, onChange, tooMany, adopt };
}
