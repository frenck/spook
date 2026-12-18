import type { SecretStorage } from "vscode";
import type { Home } from "../connection/home.ts";
import type { Session } from "./oauth.ts";

type Saved = Home & Session;
const key = "spook.session";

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
  async list(): Promise<Home[]> {
    return (await this.all()).map(({ home, name }) => ({ home, name }));
  }
  async get(home: string) {
    return (await this.all()).find((entry) => entry.home === home);
  }
  async update(home: string, session?: Session & { name?: string }) {
    const others = (await this.all()).filter((entry) => entry.home !== home);
    if (session) others.unshift({ ...session, home });
    if (others.length) await this.secrets.store(key, JSON.stringify(others));
    else await this.secrets.delete(key);
  }
}
