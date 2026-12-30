import { createHmac } from "node:crypto";
import type { TestContext } from "node:test";

import type { MessageItem } from "vscode";

import type { Address } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";
import { fakeRemote } from "../home.ts";
import { fakeSecrets } from "../storage.ts";

// Homes that answer at addresses, the way Home Assistant with Spook does it.
// Everything that arrives anywhere is written down, so a test can say who got
// to see a sign-in.

export const at = (address: string) => address as Address;
const hex = (letter: string) => letter.repeat(32);
export const user = hex("a");

let count = 0;
export function house({
  id = hex("1"),
  spook = true,
}: { id?: string; spook?: boolean } = {}) {
  return {
    id,
    user,
    // Spook runs there.
    spook,
    start: (++count).toString(16).padStart(32, "0"),
    starts: [] as string[],
    tokens: new Set<string>(),
    // Where it says that it can be reached.
    says: [] as string[],
    // Where it takes no VS Code, as that is not its own network.
    refusesAt: [] as string[],
    // Where a sign-in still works, and the WebSocket does not.
    hangsUpAt: [] as string[],
    restart() {
      this.starts.push(this.start);
      this.start = (++count).toString(16).padStart(32, "0");
    },
  };
}
export type House = ReturnType<typeof house>;

// Something else that has the address now. It says yes to everything.
export const impostor = "impostor";
type Neighbour = House | typeof impostor;

export type Arrived = { address: string; path: string; body: string };

const hmac = (token: string, ...parts: string[]) =>
  createHmac("sha256", token).update(parts.join("\n")).digest("hex");

// What a home that knows these sign-ins says to the question who it is.
export function proofFrom(tokens: Iterable<string>, body: string) {
  const { nonce, address, proof } = JSON.parse(body);
  for (const token of tokens)
    if (hmac(token, "spook editor proof: question", nonce, address) === proof)
      return {
        proof: hmac(token, "spook editor proof: answer", nonce, address),
      };
}

function answerProof(found: House, body: string) {
  const proof = proofFrom(found.spook ? found.tokens : [], body);
  return proof ? Response.json(proof) : new Response(null, { status: 404 });
}

function answer(found: House, path: string, body: string) {
  if (path === "api/spook/editor/proof") return answerProof(found, body);
  const fields = new URLSearchParams(body);
  if (path === "auth/revoke") {
    found.tokens.delete(fields.get("token")!);
    return new Response(null, { status: 200 });
  }
  if (fields.get("grant_type") === "authorization_code") {
    const fresh = "login-" + ++count;
    found.tokens.add(fresh);
    return Response.json({
      access_token: "access of " + fresh,
      refresh_token: fresh,
      expires_in: 1800,
    });
  }
  const token = fields.get("refresh_token");
  return token && found.tokens.has(token)
    ? Response.json({ access_token: "access of " + token, expires_in: 1800 })
    : Response.json({ error: "invalid_grant" }, { status: 400 });
}

export function street(t: TestContext, homes: Record<string, Neighbour>) {
  const arrived: Arrived[] = [];
  const looked: string[] = [];
  const opened: string[] = [];
  // Which starts of another home it was asked about.
  const heard: string[] = [];
  const calls: string[] = [];
  const nobody = () =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(), { code: "ECONNREFUSED" }),
    });

  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    const address = Object.keys(homes).find((item) =>
      url.href.startsWith(item),
    );
    if (!address) throw nobody();
    const path = url.href.slice(address.length);
    const body = String(init.body);
    arrived.push({ address, path, body });
    const found = homes[address];
    if (found === impostor)
      return Response.json({ proof: "0".repeat(64), access_token: "stolen" });
    return answer(found, path, body);
  });

  return {
    neighbours: homes,
    arrived,
    looked,
    opened,
    heard,
    calls,
    // Everything a sign-in is in, and nothing that only proves that it is known.
    got: (address: string, token: string) =>
      arrived.some(
        (item) => item.address === address && item.body.includes(token),
      ),
    async probe(address: string) {
      looked.push(address);
      if (!homes[address])
        throw Object.assign(new Error(), { code: "EHOSTUNREACH" });
      return "upgraded" as const;
    },
    remote(home: string, address: Address): Remote {
      const found = homes[address];
      if (!found || found === impostor) throw new Error("Nobody to talk to");
      opened.push(address);
      return fakeRemote({
        home,
        address,
        name: "Home",
        capabilities: found.spook ? ["editor.addresses"] : [],
        async request(type: string, { seen }: { seen?: string } = {}) {
          calls.push(type);
          if (type === "auth/current_user") return { id: found.user };
          if (seen) heard.push(seen);
          return {
            id: found.id,
            start: found.start,
            addresses: found.says,
            ...(seen && {
              knows: seen === found.start || found.starts.includes(seen),
            }),
          };
        },
        client: { close() {} },
      });
    },
  };
}

export const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: "2026.12.1",
};

// A WebSocket to whoever is at the address when it opens.
export function line(homes: Record<string, Neighbour>, url: string) {
  const address = Object.keys(homes).find((item) =>
    url.startsWith(item.replace(/^http/, "ws")),
  );
  const found = address === undefined ? undefined : homes[address];
  const socket = {
    onmessage: undefined as ((event: object) => void) | undefined,
    onclose: undefined as (() => void) | undefined,
    onerror: undefined as (() => void) | undefined,
    close() {},
    send(raw: string) {
      if (!found || found === impostor) return;
      const { type, id, seen, access_token } = JSON.parse(raw);
      const say = (data: object) =>
        queueMicrotask(() =>
          socket.onmessage?.({ data: JSON.stringify({ id, ...data }) }),
        );
      if (type === "auth") {
        const token = String(access_token).replace("access of ", "");
        return found.tokens.has(token)
          ? say({ type: "auth_ok", ha_version: "2026.12.1" })
          : say({ type: "auth_invalid" });
      }
      if (type === "ping") return say({ type: "pong" });
      if (type === "spook/editor/compatibility" && !found.spook)
        return say({
          type: "result",
          success: false,
          error: { code: "unknown_command" },
        });
      if (
        type === "spook/editor/compatibility" &&
        found.refusesAt.includes(address!)
      )
        return say({
          type: "result",
          success: false,
          error: { code: "vscode_access_home_network" },
        });
      const results: Record<string, object> = {
        "spook/editor/compatibility": {
          ...contract,
          protocol: 1,
          version: "1.2.3",
          reason: null,
          capabilities: ["editor.addresses"],
        },
        "spook/editor/addresses": {
          id: found.id,
          start: found.start,
          addresses: found.says,
          knows: seen === found.start || found.starts.includes(seen),
        },
        "auth/current_user": { id: found.user, is_admin: true, name: "Lee" },
        get_config: { state: "RUNNING", location_name: "Home" },
        "manifest/get": { domain: "spook" },
        "config_entries/get": [{ domain: "spook", state: "setup_error" }],
      };
      say({ type: "result", success: true, result: results[type] ?? {} });
    },
  };
  setImmediate(() =>
    found && found !== impostor && !found.hangsUpAt.includes(address!)
      ? socket.onmessage?.({ data: JSON.stringify({ type: "auth_required" }) })
      : socket.onclose?.(),
  );
  return Object.assign(socket, { address });
}

// The dialogs of VS Code. Without an answer, somebody closes them.
export function dialogs(window: Record<string, unknown>) {
  const asked: { message: string; detail: string; buttons: string[] }[] = [];
  const told: string[] = [];
  const answers: string[] = [];
  const show = async (
    message: string,
    options?: { detail?: string; modal?: boolean } | string,
    ...items: (MessageItem | string)[]
  ) => {
    if (typeof options === "string") items.unshift(options);
    if (typeof options !== "object" && !items.length)
      return void told.push(message);
    const titles = items.map((item) =>
      typeof item === "string" ? item : item.title,
    );
    const detail = typeof options === "object" ? (options.detail ?? "") : "";
    asked.push({ message, detail, buttons: titles });
    if (!answers.length || !titles.includes(answers[0])) return undefined;
    return items[titles.indexOf(answers.shift()!)];
  };
  window.showWarningMessage = show;
  window.showInformationMessage = show;
  window.showErrorMessage = async (message: string) => void told.push(message);
  return { asked, told, answers };
}

// The keychain, with these homes signed in.
export function secretStorage(entries: object[]) {
  const values = new Map([["spook.session", JSON.stringify(entries)]]);
  return { values, ...fakeSecrets(values) };
}
