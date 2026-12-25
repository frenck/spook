import {
  commands,
  type ExtensionContext,
  ProgressLocation,
  type Range,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { sourceEntity } from "../explore/entity-at.ts";
import { connectionLost } from "../explore/xray/connection-lost.ts";
import { xrayReferences } from "../explore/xray/references.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { showFailure } from "../open-update.ts";
import { requireSpook } from "../too-old.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { blueprintRoles } from "./blueprint-roles.ts";
import { entityCursor } from "./entity-cursor.ts";
import { hitRows, matchRange } from "./hit-rows.ts";
import {
  documentQuery,
  type SearchFile,
  type SearchMode,
  type SearchResults,
} from "./home-search.ts";
import type { impactLocations } from "./impact-locations.ts";
import { managedSearch } from "./managed-search.ts";
import { registerNativeReferences } from "./native-references.ts";
import { pickReference, readLinked } from "./reference-picker.ts";
import { textSearch } from "./text-search.ts";

export function registerSearch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  entities: () => Promise<Entity[]> | undefined,
  referenceUri: DraftFiles["referenceUri"],
  sources: {
    files: DraftFiles;
    homeData?: () => HomeData | undefined;
    resolve?: ResolveSource;
    inputEntity?: ResolveInput;
    blueprints?: HomeData["blueprints"];
    linked: Pick<
      ReturnType<typeof registerLinkedEditor>,
      "at" | "collectReferences" | "references"
    >;
    // A file in the configuration folder of the connected home.
    fileOf: (path: string) => Uri | undefined;
    impact: ReturnType<typeof impactLocations>["locations"];
    selected: (node: unknown) => string | undefined;
    inspect: (
      remote: Remote,
      id: string,
      kind: "entity" | "dashboard",
    ) => Promise<void>;
  },
) {
  const { openFiles, managed } = managedSearch(lookup, sources);
  const { cursorEntity, managedCursor } = entityCursor(lookup, sources);

  async function search(remote: Remote, query: string, mode: SearchMode) {
    requireSpook(remote, "editor.search", "search");
    return window.withProgress(
      {
        location: ProgressLocation.Window,
        title: t("Searching {0}", homeName(remote)),
      },
      async () => {
        const result = await managed(
          remote,
          query,
          mode,
          () => current() === remote,
        );
        if (!result && !current()) connectionLost(remote);
        return result;
      },
    );
  }

  // A typed query can be narrowed, a search for uses cannot. Again repeats the
  // search when part of the home gave no answer.
  async function show(
    remote: Remote,
    query: string,
    result: SearchResults,
    { again }: { again?: () => Promise<void> } = {},
  ) {
    if (current() !== remote) return;
    const { hits, truncated, limited } = result;
    const found = limited
      ? t("First {0}. There are more.", hits.length)
      : countText(hits.length, "{0} match", "{0} matches") +
        (truncated ? " · " + t("Partial results") : "");
    const retry = result.failed ? again : undefined;
    if (!hits.length) {
      if (retry) {
        const choice = await window.showWarningMessage(
          t("Spook could not read all saved YAML on {0}.", homeName(remote)),
          t("Try Again"),
        );
        if (choice && current() === remote) await retry();
        return;
      }
      void window.showInformationMessage(
        !truncated
          ? t("No matches in managed YAML on {0}.", homeName(remote))
          : t("Nothing found in what Spook could read."),
      );
      return;
    }
    const rows = hitRows(hits);
    if (retry)
      rows.unshift({
        label: "$(refresh) " + t("Try Again"),
        description: t(
          "Spook could not read all saved YAML on {0}.",
          homeName(remote),
        ),
        again: true,
      });
    const picked = await window.showQuickPick(rows, {
      title: [homeName(remote), query, found].join(" · "),
      placeHolder: t("Filter by line, item ID or dashboard path"),
      matchOnDescription: true,
    });
    if (!picked || current() !== remote) return;
    if (picked.again) return retry?.();
    if (!picked.hit) return;
    await reveal(remote, picked.hit.file, matchRange(picked.hit.match));
  }

  async function reveal(remote: Remote, file: SearchFile, selection: Range) {
    if (current() !== remote) return;
    const uri = file.local
      ? undefined
      : await referenceUri(remote.home, file.ref, file.key);
    if (current() !== remote) return;
    const doc = file.local
      ? await sources.files.reopenLocal(file.local)
      : await workspace.openTextDocument(uri!);
    const draft = lookup(doc.uri);
    if (
      current() !== remote ||
      doc.isClosed ||
      draft?.key !== file.key ||
      draft.home !== remote.home ||
      draft.kind !== file.ref.kind
    )
      return;
    const unchanged = doc.getText() === file.text;
    await window.showTextDocument(doc, {
      preview: false,
      selection: unchanged ? selection : undefined,
    });
    if (!unchanged)
      void window.showInformationMessage(
        t(
          "This draft has changed. Run the check or search again to locate the match.",
        ),
      );
  }

  async function findUses(remote: Remote, ref: DocumentRef): Promise<void> {
    const { query, mode } = documentQuery(ref);
    const result = await search(remote, query, mode);
    if (result)
      await show(remote, query, result, { again: () => findUses(remote, ref) });
  }

  async function findEntity(node?: unknown) {
    const remote = current();
    if (!remote) return;
    const selected = sources.selected(node);
    if (selected) return references(remote, selected);
    if (node && !(typeof node === "object" && "scheme" in node)) return;
    const editor = window.activeTextEditor;
    const draft = editor && lookup(editor.document.uri);
    if (draft && draft.home !== remote.home)
      throw new Error(t("Connect to the home that owns this draft first."));
    let id: string | undefined;
    if (editor && draft) {
      const doc = editor.document;
      const version = doc.version;
      const position = editor.selection.active;
      const offset = doc.offsetAt(position);
      const cursor = await managedCursor(
        doc,
        position,
        () =>
          current() === remote &&
          window.activeTextEditor === editor &&
          !doc.isClosed &&
          doc.version === version &&
          doc.offsetAt(editor.selection.active) === offset,
      );
      if (!cursor?.valid()) return;
      id = cursor.id;
    }
    if (!draft && editor && workspace.isTrusted) {
      const offset = editor.document.offsetAt(editor.selection.active);
      const active = () =>
        workspace.isTrusted &&
        current() === remote &&
        window.activeTextEditor === editor &&
        editor.document.offsetAt(editor.selection.active) === offset;
      const source = await sources.linked.at(editor.document, offset);
      if (!active() || (source && !source.current())) return;
      if (source?.data) {
        const relative = offset - source.start;
        const candidate = await cursorEntity(
          sourceEntity(source, relative),
          source.text,
          relative,
          source.kind === "dashboard",
        );
        if (!active() || !source.current()) return;
        if (candidate) {
          const catalog = await entities()?.catch(() => undefined);
          if (!active() || !source.current()) return;
          // A removed entity can still have local uses. Keep identifiers
          // from linked files local unless this home recognizes them.
          if (!catalog?.some((entry) => entry.id === candidate))
            return sources.linked.references(remote, candidate);
          id = candidate;
        }
      }
    }
    if (!id) {
      const catalog = await entities();
      if (!catalog || remote !== current()) return;
      const picked = await window.showQuickPick(
        catalog.map((entity) => ({
          label: entity.name || entity.id,
          description: entity.id,
          detail: [entity.state, entity.unit].filter(Boolean).join(" "),
        })),
        {
          title: t("Find where an entity is used") + " · " + homeName(remote),
          placeHolder: t("Choose an entity by name or ID"),
          matchOnDescription: true,
        },
      );
      id = picked?.description;
    }
    if (!id || remote !== current()) return;
    await references(remote, id);
  }

  async function references(remote: Remote, id: string): Promise<void> {
    if (remote !== current()) return;
    const valid = () => current() === remote;
    const [{ result, roles }, linked, xray] = await window.withProgress(
      {
        location: ProgressLocation.Window,
        title: t("Finding references to {0}", id),
      },
      () =>
        Promise.all([
          managed(remote, id, "reference", valid).then(async (result) => {
            const roles =
              result && valid() && sources.blueprints
                ? await blueprintRoles(result, id, sources.blueprints, valid)
                : undefined;
            return { result, roles };
          }),
          sources.linked
            .collectReferences(remote, id, true)
            .catch(() => undefined),
          xrayReferences(remote, id),
        ]),
    );
    if (!valid()) {
      if (!current()) connectionLost(remote);
      return;
    }
    if (!result) return;
    const pick = await pickReference(
      homeName(remote),
      id,
      result,
      readLinked(linked),
      xray,
      roles,
    );
    if (!valid() || !pick) return;
    if (pick.again) return references(remote, id);
    if (pick.managed)
      return reveal(remote, pick.managed.file, matchRange(pick.managed.match));
    if (pick.xray) return sources.inspect(remote, pick.xray.id, pick.xray.kind);
    if (!pick.linked) return;
    const { uri, range: selection } = pick.linked.location;
    if (linked?.current()) {
      const doc = await workspace.openTextDocument(uri);
      if (!valid()) return;
      const text = doc.getText(selection);
      const matches = pick.linked.valid
        ? await pick.linked.valid(text)
        : text === id;
      if (
        valid() &&
        linked.current() &&
        matches &&
        doc.getText(selection) === text
      ) {
        await window.showTextDocument(doc, { preview: false, selection });
        return;
      }
    }
    void window.showInformationMessage(
      t("The linked configuration changed. Find references again."),
    );
  }

  function command(name: string, action: (node?: unknown) => Promise<void>) {
    return commands.registerCommand(name, async (node?: unknown) => {
      const remote = current();
      try {
        await action(node);
      } catch (error) {
        if (current() === remote) showFailure(error, t("Search failed."));
      }
    });
  }

  context.subscriptions.push(
    command(
      "spook.searchHome",
      textSearch(context, current, lookup, sources.fileOf, search, reveal),
    ),
    command("spook.entityReferences", findEntity),
  );
  registerNativeReferences(context, current, {
    lookup,
    entities,
    referenceUri,
    managed,
    cursorEntity,
    managedCursor,
    linked: sources.linked,
    impact: sources.impact,
  });
  return { findUses, references, show, reveal, openFiles };
}
