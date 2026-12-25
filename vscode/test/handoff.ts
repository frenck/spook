import assert from "node:assert/strict";
import type { TestContext } from "node:test";

import { fakeRemote } from "./home.ts";

export const ticket = "0123456789abcdef0123456789abcdef0123456789abcdef";
export const storageKey = "storage-key-7f3a9c";

type Fields = Record<string, unknown>;
type Listener = (event: unknown) => void;
type Options = {
  capabilities: string[];
  respond: (fields?: Fields) => unknown;
  subscribe?: () => Promise<void>;
};

// A connected home. It records each request and subscription, and hands the
// test the listener so it can push events like Home Assistant would.
export function handoffHome(
  name: string,
  { capabilities, respond, subscribe }: Options,
) {
  const requests: { type: string; fields?: Fields }[] = [];
  const subscriptions: { type: string; fields: Fields; listener: Listener }[] =
    [];
  const state = { unsubscribed: 0 };

  const remote = fakeRemote({
    name,
    home: "https://" + name.toLowerCase() + ".example/",
    client: {
      homeassistant: "2026.12.1",
      result: { reason: null, version: "4.0", protocol: 1, capabilities },
      async request(type: string, fields?: Fields) {
        requests.push({ type, fields });

        return respond(fields);
      },
      async subscribe(type: string, fields: Fields, listener: Listener) {
        subscriptions.push({ type, fields, listener });
        await subscribe?.();

        return () => {
          state.unsubscribed++;
        };
      },
      close() {},
    },
  });

  // Pushes an event through every listener the home was handed, the way a
  // late event from an old subscription would still arrive.
  const emit = (event: unknown) => {
    for (const subscription of subscriptions) subscription.listener(event);
  };

  return { remote, requests, subscriptions, state, emit };
}

// Everything that is written to the console from here on, until the test ends.
export function listenToConsole(t: TestContext) {
  const logged: string[] = [];
  const { log, info, warn, error, debug } = console;
  const write = (...parts: unknown[]) =>
    void logged.push(parts.map(textOf).join(" "));

  Object.assign(console, {
    log: write,
    info: write,
    warn: write,
    error: write,
    debug: write,
  });
  t.after(() => Object.assign(console, { log, info, warn, error, debug }));

  return logged;
}

export function textOf(value: unknown): string {
  if (value instanceof Error) return value.message + "\n" + value.stack;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// `places` are the texts a person or a log can see, by where they are.
export function assertNoSecrets(
  places: Record<string, string[]>,
  secrets: string[],
) {
  for (const [place, texts] of Object.entries(places))
    for (const text of texts)
      for (const secret of secrets)
        assert.ok(!text.includes(secret), place + " leaks: " + text);
}
