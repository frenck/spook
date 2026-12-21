import { t } from "../../../i18n.ts";
import { workspace, type TextDocument } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { dashboardIndex } from "../dashboard-routes.ts";
import { savedLinks } from "../saved-links.ts";

type Files = Pick<DraftFiles, "lookup" | "referenceUri" | "dashboardCopies">;

function changed(): never {
  throw new Error(t("The home or a dashboard changed. Try the rename again."));
}

export async function managedLinks(
  remote: Remote,
  path: string,
  { lookup, referenceUri, dashboardCopies }: Files,
  current: () => boolean,
): Promise<TextDocument[]> {
  if (!remote.client.result.capabilities.includes("editor.search"))
    throw new Error(
      t(
        "Update Spook in Home Assistant and reconnect to check dashboard links.",
      ),
    );
  if (
    [...path].length > 200 ||
    !/^\/[a-z0-9_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)?$/u.test(path) ||
    path.endsWith("/hass-unused-entities")
  )
    throw new Error(t("This dashboard path cannot be checked safely."));

  const { home } = remote;
  const destination = path.split("/")[1];
  const open = new Map<string, TextDocument>();
  const checks: (() => boolean)[] = [current];
  function check() {
    if (!checks.every((valid) => valid())) changed();
  }
  function remember(id: string, doc: TextDocument) {
    const draft = lookup(doc.uri);
    if (!draft || open.has(id)) changed();
    const { version, isDirty } = doc;
    const { revision } = draft;
    open.set(id, doc);
    checks.push(
      () =>
        !doc.isClosed &&
        doc.version === version &&
        doc.isDirty === isDirty &&
        lookup(doc.uri) === draft &&
        draft.home === home &&
        draft.kind === "dashboard" &&
        draft.ref.id === id &&
        draft.key === id &&
        draft.revision === revision &&
        !draft.accessIssue &&
        !draft.busy &&
        !draft.conflict,
    );
  }
  function scan(initial: boolean) {
    for (const doc of workspace.textDocuments) {
      if (doc.uri.scheme !== "spook" || doc.isClosed) continue;
      const draft = lookup(doc.uri);
      if (draft?.home !== home || draft.kind !== "dashboard" || draft.isNew)
        continue;
      const { id } = draft.ref;
      if (initial) remember(id, doc);
      else if (open.get(id) !== doc) changed();
    }
    check();
  }

  scan(true);
  const [saved, copies] = await Promise.all([
    savedLinks(remote, path, current),
    dashboardCopies(home, new Set(open.keys()), current).catch(() => {
      throw new Error(t("Could not check local dashboard drafts."));
    }),
  ]);
  scan(false);
  if (saved.truncated)
    throw new Error(t("Could not check all saved dashboards for links."));

  // A local edit can add a link or remove one still found by server search.
  const candidates = new Map(saved.files.map(({ key, text }) => [key, text]));
  function overlay(id: string, text: string | undefined) {
    if (id === destination) return;
    if (text === undefined || !/^[a-z0-9_-]+$/.test(id))
      throw new Error(t("Could not read a local dashboard draft."));
    const index = dashboardIndex(text, id);
    if (
      !index &&
      (text.includes("/" + destination + "/") || candidates.has(id))
    )
      throw new Error(t("Could not check links in a local dashboard draft."));
    if (index?.links.some((link) => link.path === path))
      candidates.set(id, text);
    else candidates.delete(id);
  }
  candidates.delete(destination);
  for (const [id, text] of copies) overlay(id, text);
  for (const [id, doc] of open) {
    const text = doc.getText();
    const savedText = candidates.get(id);
    if (
      savedText !== undefined &&
      savedText !== text &&
      !doc.isDirty &&
      !lookup(doc.uri)?.snapshot
    )
      changed();
    overlay(id, text);
  }

  const result: TextDocument[] = [];
  for (const [id, text] of candidates) {
    let doc = open.get(id);
    if (!doc) {
      const uri = await referenceUri(home, { kind: "dashboard", id }, id).catch(
        () => {
          throw new Error(t("Could not locate a linked dashboard."));
        },
      );
      check();
      if (uri.scheme !== "spook") changed();
      try {
        doc = await workspace.openTextDocument(uri);
      } catch {
        throw new Error(t("Could not open a linked dashboard."));
      }
      if (doc.uri.toString() !== uri.toString() || doc.getText() !== text)
        changed();
      remember(id, doc);
      check();
    }
    result.push(doc);
  }
  scan(false);
  return result;
}
