import { t } from "../../i18n.ts";
import { LineCounter, parseDocument } from "yaml";
import { mapping } from "../../protocol/values.ts";
import { quotesLike, yamlText } from "../yaml/write.ts";
import { sameContent } from "./merge-plan.ts";
import type { Written } from "./written.ts";

export type DocumentKind = "automation" | "script" | "dashboard" | "scene";

// An entity ID or dashboard URL path locates a document. The server returns
// a separate storage key for revision checks and draft recovery.
export type DocumentRef = { kind: DocumentKind; id: string };

export function entityReference(id: string): DocumentRef {
  const match = /^(automation|script)\.[a-z0-9_]+$/.exec(id);
  if (!match) throw new Error(t("Select an automation or script."));
  return { kind: match[1] === "script" ? "script" : "automation", id };
}

export type ManagedDocument = {
  key: string;
  revision: string;
  config: Record<string, unknown>;
  ownership: "managed";
  written?: Written;
};
export interface EditorAPI {
  choose(kind?: DocumentKind): Promise<
    | {
        home: string;
        ref: DocumentRef;
        generated?: true;
        file?: { key?: string };
      }
    | undefined
  >;
  open(home: string, ref: DocumentRef): Promise<ManagedDocument>;
  save(
    home: string,
    kind: DocumentKind,
    key: string,
    revision: string,
    config: Record<string, unknown>,
  ): Promise<{ revision: string; loaded: boolean; load_error: string | null }>;
  // Hears of a version that is not the one a draft knows, while the draft
  // still has the one from before. `told` means that it changed just now.
  noticed?(draft: Draft, item: ManagedDocument, told: boolean): void;
}

export function render(config: ManagedDocument["config"]) {
  return yamlText(config, { lineWidth: 0 });
}

export function parseDraft(
  text: string,
  kind: DocumentKind = "automation",
): ManagedDocument["config"] {
  const config = parseMapping(text);
  if (kind !== "dashboard" && Object.hasOwn(config, "id"))
    throw new Error(
      t("Spook keeps the stored ID separately. Remove the top-level id."),
    );
  return config;
}

export function parseMapping(text: string): ManagedDocument["config"] {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
    lineCounter,
  });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) {
    // Parser messages can include the source line, tags and draft values.
    const { line, col } = lineCounter.linePos(problem.pos[0]);
    throw new Error(
      t(
        "Check the YAML at line {0}, column {1}. See Problems for details.",
        line,
        col,
      ),
    );
  }
  const config = document.toJS({ maxAliasCount: 0 });
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error(t("The draft must be a YAML mapping."));
  // The WebSocket transport would silently turn non-finite numbers into null.
  JSON.stringify(config, (_, value) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw new Error(
        t("Use a quoted string for numbers outside the JSON number range."),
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

type Revision = { text: string; revision: string };
export type PendingCategory = { id: string; name: string };
export type Snapshot = Revision & {
  base?: string;
  previous?: Revision;
  pendingCategory?: PendingCategory;
  // The ID that another draft calls this new script by. Its name can change
  // before the first save, and then its ID does too.
  calledAs?: string;
  // When somebody last changed the text. Not there when nobody knows: that is
  // never the same as today.
  edited?: number;
};

// Staging changes the local text. Publishing or accepting a remote change
// advances the revision used to guard the next write.
export class Draft {
  readonly home: string;
  get kind() {
    return this.ref.kind;
  }
  readonly key: string;
  readonly pendingCategory?: PendingCategory;
  readonly calledAs?: string;
  ref: DocumentRef;
  revision: string;
  text: string;
  edited?: number;
  private baseline: string | undefined;
  private reloadPrevious: Revision | undefined;
  private successfulPrevious: Revision | undefined;
  accessIssue?: "replaced" | "inaccessible";
  private incoming?: { base: string; next?: Snapshot };
  // The answer to a save got lost, so a newer revision can be that same save.
  unanswered = false;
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
      this.edited = item.snapshot.edited;
      this.baseline = item.snapshot.base;
      this.reloadPrevious = item.snapshot.previous;
      const category = item.snapshot.pendingCategory;
      if (
        this.isNew &&
        ref.kind !== "dashboard" &&
        ref.kind !== "scene" &&
        category
      )
        this.pendingCategory = { id: category.id, name: category.name };
      if (this.isNew) this.calledAs = item.snapshot.calledAs;
      return;
    }
    if (
      recovered?.previous &&
      recovered.text === recovered.base &&
      recovered.revision !== item.revision
    )
      recovered = undefined;
    this.reloadPrevious = recovered?.previous;
    this.revision = recovered?.revision ?? item.revision;
    const rendered = render(item.config);
    // A draft from before can have on without quotes. That is no edit.
    const saved = recovered ? quotesLike(rendered, recovered.text) : rendered;
    this.baseline =
      recovered?.base ?? (this.revision === item.revision ? saved : undefined);
    this.text = recovered?.text ?? saved;
    this.edited = recovered?.edited;
  }

  get isNew() {
    return this.key.startsWith("new:");
  }

  get original() {
    return this.baseline;
  }

  private get previous() {
    return this.reloadPrevious ?? this.successfulPrevious;
  }

  get hasPrevious() {
    return this.previous !== undefined;
  }

  forgetSuccessfulRevision() {
    this.successfulPrevious = undefined;
  }

  // The history of saves can still have it after the tab was closed.
  recallPrevious({ text, revision }: Revision, current: string) {
    if (this.hasPrevious || this.incoming || this.accessIssue) return false;
    if (this.revision !== current) return false;
    this.successfulPrevious = { text, revision };
    return true;
  }

  get recovery() {
    if (this.reloadPrevious)
      return {
        text: this.text,
        revision: this.revision,
        base: this.baseline,
        previous: this.reloadPrevious,
        ...(this.edited !== undefined && { edited: this.edited }),
      };
    const snapshot = this.snapshot;
    return snapshot && { ...snapshot, base: this.baseline };
  }

  get conflict() {
    return this.incoming?.base === this.revision && !this.incoming.next;
  }

  get fileText() {
    return this.incoming?.base === this.revision
      ? (this.incoming.next?.text ?? this.text)
      : this.text;
  }

  // VS Code reads a changed virtual file asynchronously. Keep the old base
  // until the editor has actually taken the new text.
  receive(item: ManagedDocument, text: string, dirty: boolean) {
    if (this.busy || item.key !== this.key) return false;
    this.accessIssue = undefined;
    this.incoming = undefined;
    if (item.revision === this.revision) return false;
    this.reloadPrevious = undefined;
    this.forgetSuccessfulRevision();
    // The answer to a save can get lost, and two people can do the same.
    if (this.holds(item.config)) {
      this.settle(item.revision);
      return false;
    }
    this.incoming = { base: this.revision };
    if (dirty || this.snapshot || text !== this.text) return false;
    this.incoming.next = {
      text: render(item.config),
      revision: item.revision,
    };
    return true;
  }

  // Home Assistant writes YAML in its own way, so compare what it means.
  holds(config: ManagedDocument["config"]) {
    try {
      return sameContent(parseDraft(this.text, this.kind), config);
    } catch {
      return false;
    }
  }

  // The home has this text. Anything typed after it stays a draft.
  settle(revision: string, submitted = this.text) {
    if (revision !== this.revision) {
      this.reloadPrevious = undefined;
      this.forgetSuccessfulRevision();
    }
    this.accessIssue = undefined;
    this.incoming = undefined;
    this.unanswered = false;
    this.revision = revision;
    this.baseline = submitted;
  }

  editorChanged(text: string, dirty: boolean) {
    const next = this.incoming?.next;
    if (!next || this.incoming?.base !== this.revision) return;
    this.incoming.next = undefined;
    if (dirty || this.snapshot || text !== next.text) return;
    this.baseline = this.text = next.text;
    this.revision = next.revision;
    this.incoming = undefined;
  }

  get snapshot(): Snapshot | undefined {
    return this.text === this.baseline
      ? undefined
      : {
          revision: this.revision,
          text: this.text,
          ...(this.pendingCategory && {
            pendingCategory: this.pendingCategory,
          }),
          ...(this.calledAs && { calledAs: this.calledAs }),
          ...(this.edited !== undefined && { edited: this.edited }),
        };
  }

  markUnavailable(issue: NonNullable<Draft["accessIssue"]>) {
    this.incoming = undefined;
    this.forgetSuccessfulRevision();
    this.accessIssue = issue;
  }

  async remote(api: EditorAPI, told = false) {
    if (this.isNew)
      throw new Error(t("Save this draft to Home Assistant first."));
    const previous = this.successfulPrevious;
    const item = await api.open(this.home, this.ref);
    if (
      previous === this.successfulPrevious &&
      (item.key !== this.key || item.revision !== this.revision)
    )
      this.forgetSuccessfulRevision();
    if (item.key !== this.key)
      throw Object.assign(
        new Error(
          t(
            "This reference now points to a different {0}. Open it separately.",
            t(this.kind),
          ),
        ),
        { code: "document_replaced" },
      );
    if (item.revision !== this.revision) api.noticed?.(this, item, told);
    return item;
  }

  reset(item: ManagedDocument, text = render(item.config)) {
    this.accessIssue = undefined;
    this.incoming = undefined;
    this.unanswered = false;
    this.forgetSuccessfulRevision();
    if (item.revision !== this.revision) this.reloadPrevious = undefined;
    this.baseline = this.text = text;
    this.revision = item.revision;
  }

  rebase(item: ManagedDocument, text: string) {
    if (item.key !== this.key)
      throw new Error(t("Cannot merge different documents."));
    const saved = quotesLike(render(item.config), text);
    this.reset(
      item,
      text.includes("\r\n") ? saved.replace(/\r?\n/g, "\r\n") : saved,
    );
    this.text = text;
  }

  async reviewPrevious(api: EditorAPI) {
    const previous = this.previous;
    if (!previous)
      throw new Error(t("No previous revision is available for this draft."));
    if (this.snapshot)
      throw new Error(
        t("Resolve local changes before restoring a previous revision."),
      );
    const saved = await this.remote(api);
    if (
      saved.revision !== this.revision ||
      previous !== this.previous ||
      this.snapshot
    )
      throw new Error(t("The document changed. Restore cancelled."));
    return { previous, saved };
  }

  changedSince() {
    return Object.assign(
      new Error(
        t("The saved {0} changed. Your draft is still here.", t(this.kind)),
      ),
      { code: "conflict" },
    );
  }

  async publish(
    api: EditorAPI,
    submitted: string,
    beforeWrite?: (
      draft: Draft,
      config: ManagedDocument["config"],
      current: ManagedDocument,
    ) => void,
    keepPrevious?: () => boolean,
  ) {
    const config = parseDraft(submitted, this.kind);
    // Also covers a lost reply. Never resend a write whose effect is unknown.
    const current = await this.remote(api);
    this.accessIssue = undefined;
    if (current.revision !== this.revision) {
      this.incoming = { base: this.revision };
      throw this.changedSince();
    }
    // Capture what was actually stored, even for an older draft without a base.
    const previous = {
      revision: current.revision,
      text: render(current.config),
    };
    beforeWrite?.(this, config, current);
    let result;
    try {
      result = await api.save(
        this.home,
        this.kind,
        this.key,
        current.revision,
        config,
      );
    } catch (error) {
      // Another editor can save between our read and the guarded write.
      if (mapping(error) && error.code === "conflict") {
        this.forgetSuccessfulRevision();
        this.incoming = { base: current.revision };
      }
      this.unanswered = mapping(error) && error.code === "uncertain_save";
      throw error;
    }
    this.incoming = undefined;
    this.unanswered = false;
    const changed = result.revision !== current.revision;
    if (changed) {
      this.reloadPrevious = !result.loaded ? previous : undefined;
      // Only an unconfirmed reload may carry the previous YAML into recovery.
      this.successfulPrevious =
        result.loaded && keepPrevious?.() ? previous : undefined;
    }
    this.revision = result.revision;
    this.baseline = submitted;
    return result;
  }
}
