import { displayName } from "../../connection/home.ts";
import { compareText, t } from "../../i18n.ts";
import { mapping, readMapping } from "../../protocol/values.ts";
import {
  draftTitle,
  maxTitleSourceLength,
} from "../workspace/changes/title.ts";
import {
  type DocumentRef,
  Draft,
  type EditorAPI,
  identity,
  type PendingCategory,
  type Snapshot,
} from "./draft.ts";

// VS Code remembers the tab URI. Keep only the address needed to reopen it
// in workspace storage. Edited YAML belongs in SecretStorage.
export type TabAddress = {
  uri: string;
  home: string;
  ref: DocumentRef;
  key: string;
  // What unsaved typing in this tab started from. VS Code brings back the
  // typing after a window reload, and never reads the file again.
  revision?: string;
  // About when the person last typed here, for the same reason.
  edited?: number;
};

export async function restoreDraft(
  address: TabAddress,
  authority: string,
  snapshot: Snapshot | undefined,
  api: Pick<EditorAPI, "open">,
  startup?: () => Promise<unknown>,
) {
  const { home, ref, key } = address;
  if ((await identity(home, ref.kind, key)) !== authority)
    throw new Error(t("This tab does not match the saved item."));
  // A new tab's ref is a display label. It cannot identify a remote document.
  if (key.startsWith("new:")) {
    if (
      !snapshot ||
      snapshot.base !== undefined ||
      snapshot.previous ||
      (snapshot.revision !== "" && snapshot.revision !== "creating")
    )
      throw new Error(t("This new draft has no matching local recovery copy."));
    return new Draft(home, ref, { key, snapshot });
  }
  if (snapshot && (!snapshot.previous || snapshot.text !== snapshot.base))
    return new Draft(home, ref, { key, snapshot });
  await startup?.();
  const item = await api.open(home, ref);
  if (item.key !== key)
    throw new Error(
      t("This item was replaced. Open it again from Home Assistant."),
    );
  return new Draft(home, ref, item, snapshot);
}

export type LocalDraft = Pick<TabAddress, "home" | "ref" | "key"> & {
  id: string;
  dirty: boolean;
  creationPending?: boolean;
  name?: string;
  hasOriginal?: boolean;
  conflict?: boolean;
  accessIssue?: Draft["accessIssue"];
  revision?: string;
  // Unknown when it was not kept. That is not the same as today.
  edited?: number;
};

export function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function readRevision(value: unknown) {
  if (!mapping(value)) return;
  const { text, revision } = value;
  if (typeof text === "string" && typeof revision === "string")
    return { text, revision };
}

function readCategory(value: unknown): PendingCategory | undefined {
  if (!mapping(value)) return;
  const { id, name } = value;
  if (
    typeof id === "string" &&
    /^[a-zA-Z0-9_-]+$/.test(id) &&
    typeof name === "string" &&
    name &&
    name === displayName(name, "")
  )
    return { id, name };
}

export function readSnapshot(raw: string | undefined): Snapshot | undefined {
  if (raw === undefined) return;
  // What is wrong with it stays out of the error: that can have fragments of
  // the private YAML in it.
  const value = readMapping(raw);
  const latest = readRevision(value);
  const { base, calledAs, edited } = value ?? {};
  const previous = readRevision(value?.previous);
  if (
    !latest ||
    (base !== undefined && typeof base !== "string") ||
    (value?.previous !== undefined && (!previous || base === undefined))
  )
    throw new Error(t("The local recovery copy could not be read."));

  // Invalid optional metadata must not prevent recovery of the edited YAML.
  const pendingCategory = readCategory(value?.pendingCategory);
  return {
    ...latest,
    base,
    ...(previous && { previous }),
    ...(pendingCategory && { pendingCategory }),
    ...(typeof calledAs === "string" &&
      /^[a-z0-9_]+$/.test(calledAs) && { calledAs }),
    ...(validTime(edited) && { edited }),
  };
}

// Long enough to have forgotten what a draft was about.
export function longAgo(edited: number | undefined, now = Date.now()) {
  return edited !== undefined && now - edited >= 7 * 86_400_000;
}

// Newest first. A draft without a time comes last, because its age is unknown.
export function newestFirst(a: LocalDraft, b: LocalDraft) {
  return (b.edited ?? 0) - (a.edited ?? 0);
}

export const recoveryBatchSize = 8;

// A dirty editor can change independently of its staged draft. Cache only the
// title result for the exact buffer, leaving status and conflict checks live.
const titles = new WeakMap<
  Draft,
  { kind: Draft["kind"]; text: string; name?: string }
>();

function openTitle(draft: Draft, text: string) {
  const { kind } = draft;
  const previous = titles.get(draft);
  if (previous?.kind === kind && previous.text === text) return previous.name;
  if (text.length > maxTitleSourceLength) {
    titles.delete(draft);
    return;
  }
  const name = draftTitle(text, kind);
  titles.set(draft, { kind, text, name });
  return name;
}

export type OpenDraft = {
  draft: Draft;
  dirty: boolean;
  text?: string;
  edited?: number;
};

export async function localDrafts(
  addresses: TabAddress[],
  open: OpenDraft[],
  read: (id: string) => Promise<string | undefined>,
  cache?: Map<string, LocalDraft | null>,
) {
  const found: LocalDraft[] = [];
  const seen = new Set<string>();
  let unreadable = 0;
  // A live buffer wins over its last staged version, even after undo or save.
  for (const { draft, dirty, text, edited } of open) {
    const { home, ref, key } = draft;
    const id = await identity(home, ref.kind, key);
    seen.add(id);
    cache?.delete(id);
    if (dirty || draft.snapshot)
      found.push({
        id,
        home,
        ref,
        key,
        dirty,
        ...(edited !== undefined && { edited }),
        ...(cache && {
          name: openTitle(draft, text ?? draft.text),
          hasOriginal: draft.original !== undefined,
          conflict: draft.conflict,
          ...(draft.accessIssue && { accessIssue: draft.accessIssue }),
          revision: draft.revision,
        }),
        ...(draft.isNew && draft.revision === "creating"
          ? { creationPending: true }
          : {}),
      });
  }
  // Limit concurrent secret reads when a workspace has many historical tabs.
  for (let i = 0; i < addresses.length; i += recoveryBatchSize) {
    await Promise.all(
      addresses
        .slice(i, i + recoveryBatchSize)
        .map(async ({ home, ref, key }) => {
          const id = await identity(home, ref.kind, key);
          if (seen.has(id)) return;
          seen.add(id);
          try {
            const cached = cache?.get(id);
            if (cached !== undefined) {
              if (cached) found.push(cached);
              return;
            }
            const snapshot = readSnapshot(await read(id));
            if (!snapshot || snapshot.text === snapshot.base) {
              cache?.set(id, null);
              return;
            }
            const entry: LocalDraft = {
              id,
              home,
              ref,
              key,
              dirty: false,
              ...(snapshot.edited !== undefined && {
                edited: snapshot.edited,
              }),
              ...(cache && {
                name: draftTitle(snapshot.text, ref.kind),
                hasOriginal: snapshot.base !== undefined,
                revision: snapshot.revision,
              }),
              ...(key.startsWith("new:") && snapshot.revision === "creating"
                ? { creationPending: true }
                : {}),
            };
            found.push(entry);
            cache?.set(id, entry);
          } catch {
            unreadable++;
          }
        }),
    );
  }
  found.sort(
    (a, b) =>
      compareText(a.home, b.home) ||
      newestFirst(a, b) ||
      compareText(a.ref.id, b.ref.id),
  );
  return { found, unreadable };
}
