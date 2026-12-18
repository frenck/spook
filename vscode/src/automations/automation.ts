import { parseDocument, stringify } from "yaml";

export type Automation = {
  key: string;
  revision: string;
  config: Record<string, unknown>;
  ownership: "managed";
};
export interface EditorAPI {
  choose(): Promise<{ home: string; entityId: string } | undefined>;
  open(home: string, entityId: string): Promise<Automation>;
  save(
    home: string,
    key: string,
    revision: string,
    config: Record<string, unknown>,
  ): Promise<{ revision: string; loaded: boolean; load_error: string | null }>;
}

export function render(config: Automation["config"]) {
  return stringify(config, { lineWidth: 0 });
}

export function parseDraft(text: string): Automation["config"] {
  const document = parseDocument(text, { stringKeys: true, logLevel: "error" });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw new Error(problem.message);
  const config = document.toJS({ maxAliasCount: 0 });
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("The automation must be a YAML mapping.");
  if (Object.hasOwn(config, "id"))
    throw new Error(
      "Spook keeps the automation ID separately. Remove the top-level id.",
    );
  // The WebSocket transport would silently turn non-finite numbers into null.
  JSON.stringify(config, (_, value) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw new Error(
        "Use a quoted string for numbers outside the JSON number range.",
      );
    return value;
  });
  return config;
}

export async function identity(home: string, key: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([home, key]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type Snapshot = { text: string; revision: string };

// Only a successful explicit publish advances the base revision. Staging
// (including VS Code Auto Save) can happen while that request is in flight.
export class Draft {
  readonly home: string;
  readonly key: string;
  entityId: string;
  revision: string;
  text: string;
  private baseline: string | undefined;
  busy = false;
  constructor(
    home: string,
    entityId: string,
    item: Automation,
    recovered?: Snapshot,
  ) {
    this.home = home;
    this.entityId = entityId;
    this.key = item.key;
    this.revision = recovered?.revision ?? item.revision;
    const saved = render(item.config);
    this.baseline = this.revision === item.revision ? saved : undefined;
    this.text = recovered?.text ?? saved;
  }

  get snapshot(): Snapshot | undefined {
    return this.text === this.baseline
      ? undefined
      : { revision: this.revision, text: this.text };
  }

  async remote(api: EditorAPI) {
    const item = await api.open(this.home, this.entityId);
    if (item.key !== this.key)
      throw new Error(
        "This entity now refers to a different automation. Open it separately.",
      );
    return item;
  }

  reset(item: Automation) {
    this.baseline = this.text = render(item.config);
    this.revision = item.revision;
  }

  async publish(api: EditorAPI, submitted: string) {
    const config = parseDraft(submitted);
    // Also covers a lost reply. Never resend a write whose effect is unknown.
    const current = await this.remote(api);
    if (current.revision !== this.revision)
      throw Object.assign(
        new Error("The saved automation changed. Your draft is still here."),
        { code: "conflict" },
      );
    const result = await api.save(this.home, this.key, this.revision, config);
    this.revision = result.revision;
    this.baseline = submitted;
    return result;
  }
}
