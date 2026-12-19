import { parseDocument, stringify } from "yaml";

export type DocumentKind = "automation" | "script" | "dashboard";

// An entity ID or dashboard URL path locates a document. The server returns
// a separate storage key for revision checks and draft recovery.
export type DocumentRef = { kind: DocumentKind; id: string };

export function entityReference(id: string): DocumentRef {
  const match = /^(automation|script)\.[a-z0-9_]+$/.exec(id);
  if (!match) throw new Error("Select an automation or script.");
  return { kind: match[1] === "script" ? "script" : "automation", id };
}

export type ManagedDocument = {
  key: string;
  revision: string;
  config: Record<string, unknown>;
  ownership: "managed";
};
export interface EditorAPI {
  choose(
    kind?: DocumentKind,
  ): Promise<{ home: string; ref: DocumentRef } | undefined>;
  open(home: string, ref: DocumentRef): Promise<ManagedDocument>;
  save(
    home: string,
    kind: DocumentKind,
    key: string,
    revision: string,
    config: Record<string, unknown>,
  ): Promise<{ revision: string; loaded: boolean; load_error: string | null }>;
}

export function render(config: ManagedDocument["config"]) {
  return stringify(config, { lineWidth: 0 });
}

export function parseDraft(
  text: string,
  kind: DocumentKind = "automation",
): ManagedDocument["config"] {
  const document = parseDocument(text, { stringKeys: true, logLevel: "error" });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw new Error(problem.message);
  const config = document.toJS({ maxAliasCount: 0 });
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("The draft must be a YAML mapping.");
  if (kind !== "dashboard" && Object.hasOwn(config, "id"))
    throw new Error(
      "Spook keeps the stored ID separately. Remove the top-level id.",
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

export async function identity(home: string, kind: DocumentKind, key: string) {
  // Keep the original automation keys so pending drafts survive upgrades.
  const parts = kind === "automation" ? [home, key] : [home, kind, key];
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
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
  get kind() {
    return this.ref.kind;
  }
  readonly key: string;
  ref: DocumentRef;
  revision: string;
  text: string;
  private baseline: string | undefined;
  busy = false;
  constructor(
    home: string,
    ref: DocumentRef,
    item: ManagedDocument | { key: string; snapshot: Snapshot },
    recovered?: Snapshot,
  ) {
    this.home = home;
    this.ref = ref;
    this.key = item.key;
    if ("snapshot" in item) {
      this.revision = item.snapshot.revision;
      this.text = item.snapshot.text;
      return;
    }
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
    const item = await api.open(this.home, this.ref);
    if (item.key !== this.key)
      throw new Error(
        `This reference now points to a different ${this.kind}. Open it separately.`,
      );
    return item;
  }

  reset(item: ManagedDocument) {
    this.baseline = this.text = render(item.config);
    this.revision = item.revision;
  }

  async publish(api: EditorAPI, submitted: string) {
    const config = parseDraft(submitted, this.kind);
    // Also covers a lost reply. Never resend a write whose effect is unknown.
    const current = await this.remote(api);
    if (current.revision !== this.revision)
      throw Object.assign(
        new Error(`The saved ${this.kind} changed. Your draft is still here.`),
        { code: "conflict" },
      );
    const result = await api.save(
      this.home,
      this.kind,
      this.key,
      this.revision,
      config,
    );
    this.revision = result.revision;
    this.baseline = submitted;
    return result;
  }
}
