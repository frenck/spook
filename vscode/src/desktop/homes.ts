import type { SecretStorage } from "vscode";
import type { Home } from "../connection/home.ts";
import type { Session } from "./oauth.ts";

type Saved = Home & Session;
const key = "spook.session";

// Names show up in pickers and the status bar: one short line, nothing hidden.
export const maxNameLength = 64;

export function cleanName(name: string) {
  const cleaned = name
    .replace(/\p{Cc}|\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, maxNameLength) : undefined;
}

export class Homes {
  private readonly secrets: Pick<SecretStorage, "get" | "store" | "delete">;
  constructor(secrets: Pick<SecretStorage, "get" | "store" | "delete">) {
    this.secrets = secrets;
  }
  private async all(): Promise<Saved[]> {
    const raw = await this.secrets.get(key);
    if (!raw) return [];
    const data = JSON.parse(raw);
    // The first OAuth build stored a single session.
    return Array.isArray(data) ? data : [data];
  }
  private async save(entries: Saved[]) {
    if (entries.length) await this.secrets.store(key, JSON.stringify(entries));
    else await this.secrets.delete(key);
  }
  async list(): Promise<Home[]> {
    return (await this.all()).map(({ home, name }) => ({ home, name }));
  }
  async get(home: string) {
    return (await this.all()).find((entry) => entry.home === home);
  }
  async update(home: string, session?: Session & { name?: string }) {
    const others = (await this.all()).filter((entry) => entry.home !== home);
    if (session) others.unshift({ ...session, home });
    await this.save(others);
  }

  // Keeps the session and its place in the list. An empty name falls back to
  // the address. Returns false when the home is not remembered.
  async rename(home: string, name: string) {
    const entries = await this.all();
    const entry = entries.find((item) => item.home === home);
    if (!entry) return false;

    const cleaned = cleanName(name);
    if (cleaned) entry.name = cleaned;
    else delete entry.name;

    await this.save(entries);
    return true;
  }

  // Drops the saved session on this device only. Drafts live under their own
  // keys and stay. Returns the forgotten session, so the caller can still
  // revoke it, or undefined when there was nothing to forget.
  async forget(home: string) {
    const entries = await this.all();
    const entry = entries.find((item) => item.home === home);
    if (!entry) return;

    await this.save(entries.filter((item) => item !== entry));
    return entry;
  }
}
