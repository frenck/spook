import { withHomeLock } from "./home-lock.ts";
import type { SecretStorage } from "vscode";
import type { Home } from "../connection/home.ts";
import type { Session } from "./oauth.ts";

type Saved = Home &
  Session & {
    // Somebody allowed plain HTTP for this home for good. It lives with the
    // sign-in, so signing out or forgetting the home forgets it too.
    allowsHTTP?: boolean;
  };
export const sessionKey = "spook.session";
type Storage = Pick<SecretStorage, "get" | "store" | "delete">;
let writes = Promise.resolve();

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
  private readonly secrets: Storage;
  constructor(secrets: Storage) {
    this.secrets = secrets;
  }
  private async all(): Promise<Saved[]> {
    const raw = await this.secrets.get(sessionKey);
    if (!raw) return [];
    const data = JSON.parse(raw);
    // The first OAuth build stored a single session.
    return Array.isArray(data) ? data : [data];
  }
  private async save(entries: Saved[]) {
    if (entries.length)
      await this.secrets.store(sessionKey, JSON.stringify(entries));
    else await this.secrets.delete(sessionKey);
  }
  // Every home shares one secret. Serialize the entire read-modify-write
  // operation, including the session check made after a departure prompt.
  private change<T>(apply: (entries: Saved[]) => Promise<T>) {
    const result = writes.then(() =>
      withHomeLock(async () => apply(await this.all())),
    );
    writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async list(): Promise<Home[]> {
    await writes;
    return (await this.all()).map(({ home, name }) => ({ home, name }));
  }
  // Keep the session identity private while the user chooses a home and an
  // action. Another window may sign in at the same address during either step.
  async choices() {
    await writes;
    return (await this.all()).map(({ home, name, refreshToken }) => ({
      entry: { home, name },
      rename: (value: string) => this.rename(home, value, refreshToken),
      current: async () => {
        const saved = await this.get(home);
        return saved?.refreshToken === refreshToken ? saved : undefined;
      },
    }));
  }
  async get(home: string) {
    await writes;
    return (await this.all()).find((entry) => entry.home === home);
  }
  update(home: string, session?: Session & Pick<Saved, "name" | "allowsHTTP">) {
    return this.change(async (entries) => {
      const others = entries.filter((entry) => entry.home !== home);
      if (session) others.unshift({ ...session, home });
      await this.save(others);
    });
  }

  allowHTTP(home: string, expectedRefreshToken: string) {
    return this.change(async (entries) => {
      const entry = entries.find(
        (item) =>
          item.home === home && item.refreshToken === expectedRefreshToken,
      );
      if (!entry) return;
      entry.allowsHTTP = true;
      await this.save(entries);
    });
  }

  // Keeps the session and its place in the list. An empty name falls back to
  // the address. Returns false when the home is not remembered.
  rename(home: string, name: string, expectedRefreshToken?: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (
        !entry ||
        (expectedRefreshToken !== undefined &&
          entry.refreshToken !== expectedRefreshToken)
      )
        return false;

      const cleaned = cleanName(name);
      if (cleaned) entry.name = cleaned;
      else delete entry.name;

      await this.save(entries);
      return true;
    });
  }

  // A new login can replace the selected session while a prompt is open.
  // Leave the replacement and its local state intact.
  forget(home: string, expectedRefreshToken?: string) {
    return this.change(async (entries) => {
      const entry = entries.find((item) => item.home === home);
      if (
        !entry ||
        (expectedRefreshToken !== undefined &&
          entry.refreshToken !== expectedRefreshToken)
      )
        return;
      await this.save(entries.filter((item) => item !== entry));
      return entry;
    });
  }
}
