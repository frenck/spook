import { countText, t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import { requireSpook } from "../too-old.ts";
import { completionPosition } from "../completion/action-position.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import { directScript } from "../scripts/identities.ts";
import { managedLocations } from "./reference-locations.ts";
import { partEntities } from "../dashboards/part-entities.ts";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { connectionLost } from "../explore/xray/connection-lost.ts";
import { xrayReferences } from "../explore/xray/references.ts";
import { sourceEntity } from "../explore/entity-at.ts";
import type { HomeData } from "../home/home-data.ts";
import { blueprintRoles } from "./blueprint-roles.ts";
import type { impactLocations } from "./impact-locations.ts";
import { nothingFound, pickReference } from "./reference-picker.ts";
import { recoveredFiles } from "./recovered.ts";
import {
  commands,
  languages,
  ProgressLocation,
  QuickPickItemKind,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type Position,
  type TextDocument,
  type QuickPickItem,
  type Uri,
} from "vscode";
import type { Entity } from "../home/entities.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { documentFilename } from "../workspace/explorer-model.ts";
import { configurationHome } from "../workspace/home-workspace.ts";
import {
  documentQuery,
  savedFiles,
  searchFiles,
  type SearchFile,
  type SearchMode,
  type SearchResults,
} from "./home-search.ts";
import { entityAt, type SearchMatch } from "./search-matches.ts";
import type { FolderMatch } from "../configuration-folder/protocol.ts";
import {
  folderRows,
  largeFolders,
  searchConfigurationFolder,
  searchesFolder,
  type FolderResults,
} from "./folder-search.ts";

function range(match: SearchMatch) {
  return new Range(match.line, match.start, match.line, match.end);
}

type Hit = SearchResults["hits"][number];

type Row = QuickPickItem & {
  hit?: Hit;
  match?: FolderMatch;
  again?: boolean;
  // Search with or without the folders that hold what others wrote.
  switches?: boolean;
};

function items(hits: Hit[]) {
  const rows: Row[] = [];
  let previous: SearchFile | undefined;
  for (const hit of hits) {
    const { file, match } = hit;
    if (file !== previous) {
      rows.push({
        label: file.ref.kind + "s / " + documentFilename(file.ref),
        kind: QuickPickItemKind.Separator,
      });
      previous = file;
    }
    rows.push({
      label: match.preview,
      description: file.ref.id + " · " + (match.line + 1),
      hit,
    });
  }
  return rows;
}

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
  function openFiles(home: string) {
    const files: SearchFile[] = [];
    for (const doc of workspace.textDocuments) {
      const draft = lookup(doc.uri);
      if (!doc.isClosed && draft?.home === home)
        files.push({ ref: draft.ref, key: draft.key, text: doc.getText() });
    }
    return files;
  }

  async function cursorEntity(
    id: string | undefined,
    text: string,
    offset: number,
    dashboard: boolean,
  ) {
    if (!id?.startsWith("script.")) return id;
    const position = (dashboard ? dashboardCursor : completionPosition)(
      text,
      offset,
    );
    if (position?.kind !== "action") return id;
    if (!directScript(id)) return;
    const home = sources.homeData?.();
    if (!home?.supportsScriptIdentities) return id;
    return (await home.scripts().catch(() => undefined))?.entity(id);
  }

  async function managed(
    remote: Remote,
    query: string,
    mode: SearchMode,
    valid: () => boolean,
  ) {
    const home = sources.homeData?.();
    const verified =
      mode === "reference" &&
      query.startsWith("script.") &&
      home?.supportsScriptIdentities;
    const registry = verified
      ? await home.scripts().catch(() => undefined)
      : undefined;
    if (!valid()) return;
    const action = verified ? (registry?.action(query) ?? null) : undefined;
    const terms = action && action !== query ? [query, action] : [query];
    const [saved, recovered] = await Promise.all([
      Promise.all(
        terms.map((term) =>
          savedFiles(remote, term, mode === "text").catch(() => undefined),
        ),
      ),
      recoveredFiles(remote.home, sources.files, valid).catch(() => undefined),
    ]);
    if (!valid()) return;
    if (
      registry &&
      ((await home?.scripts().catch(() => undefined)) !== registry || !valid())
    )
      return;
    const failed =
      (verified && !registry) || saved.includes(undefined) || !recovered;
    // Without a recovery index we cannot tell which saved texts are obsolete.
    const result = searchFiles(
      {
        files: recovered ? saved.flatMap((result) => result?.files ?? []) : [],
        truncated:
          failed ||
          saved.some((result) => result?.truncated) ||
          recovered.truncated,
      },
      [...(recovered?.files ?? []), ...openFiles(remote.home)],
      query,
      mode,
      500,
      action,
    );
    return { ...result, failed };
  }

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
    const rows: ReturnType<typeof items>[number][] = items(hits);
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
    await reveal(remote, picked.hit.file, range(picked.hit.match));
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

  async function managedCursor(
    doc: TextDocument,
    position: Position,
    active: () => boolean,
  ) {
    const text = doc.getText();
    const offset = doc.offsetAt(position);
    if (text.includes("use_blueprint")) {
      const use = instance(text);
      // An unfinished instance cannot safely distinguish text from entities.
      if (!use && /["']?use_blueprint["']?\s*:/.test(text)) return;
      if (
        use?.inputStart !== undefined &&
        use.inputEnd !== undefined &&
        offset >= use.inputStart &&
        offset <= use.inputEnd
      ) {
        if (!sources.resolve || !sources.inputEntity || !workspace.isTrusted)
          return;
        const source = await sources
          .resolve(doc, offset)
          .catch(() => undefined);
        if (!source?.data) return;
        const valid = () => active() && workspace.isTrusted && source.current();
        if (!valid()) return;
        const id = await sources
          .inputEntity(doc, position, source, valid)
          .catch(() => undefined);
        return { id, valid };
      }
    }
    return {
      id: await cursorEntity(
        entityAt(text, offset),
        text,
        offset,
        lookup(doc.uri)?.kind === "dashboard",
      ),
      valid: active,
    };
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
          sources.linked.collectReferences(remote, id, true).catch(() => ({
            hits: [],
            truncated: true,
            failed: true,
            current: valid,
          })),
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
      linked.current() ? linked : { hits: [], truncated: true, failed: true },
      xray,
      roles,
    );
    if (!valid() || !pick) return;
    if (pick.again) return references(remote, id);
    if (pick.managed)
      return reveal(remote, pick.managed.file, range(pick.managed.match));
    if (pick.xray) return sources.inspect(remote, pick.xray.id, pick.xray.kind);
    if (!pick.linked) return;
    const { uri, range: selection } = pick.linked.location;
    if (linked.current()) {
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

  // What a text search leaves out stays the choice for this window.
  let leaveOut = false;

  async function searchHome() {
    const remote = current();
    if (!remote) return;
    const editor = window.activeTextEditor;
    const selected =
      editor &&
      (lookup(editor.document.uri)?.home ??
        configurationHome(context, editor.document.uri)?.home) ===
        remote.home &&
      editor.selection.isSingleLine
        ? editor.document.getText(editor.selection)
        : "";
    const query = (
      await window.showInputBox({
        title: t("Search Text in Home Files") + " · " + homeName(remote),
        prompt: searchesFolder(remote)
          ? t("Find text in what you can edit, and in the configuration folder")
          : remote.client.result.capabilities.includes("editor.search_scenes")
            ? t("Find text in automations, scripts, scenes and dashboards")
            : t("Find text in automations, scripts and dashboards"),
        value: selected,
        validateInput: (value) =>
          value.trim() && value.length <= 200
            ? undefined
            : t("Enter up to 200 characters."),
      })
    )?.trim();
    if (!query || current() !== remote) return;
    await searchText(remote, query);
  }

  async function searchText(remote: Remote, query: string): Promise<void> {
    const [result, folder] = await Promise.all([
      search(remote, query, "text"),
      searchesFolder(remote)
        ? searchConfigurationFolder(
            context,
            remote,
            query,
            leaveOut ? largeFolders : [],
          )
        : undefined,
    ]);
    if (result && current() === remote)
      await showText(remote, query, result, folder);
  }

  // What a search did not cover, in words. An empty answer means nothing
  // without them.
  function gaps(
    remote: Remote,
    { failed, truncated, limited }: SearchResults,
    folder?: FolderResults,
  ) {
    return [
      failed &&
        t("Spook could not read all saved YAML on {0}.", homeName(remote)),
      !failed &&
        truncated &&
        !limited &&
        t("There can be more in the saved YAML."),
      folder?.failed &&
        t(
          "Spook could not search the configuration folder of {0}.",
          homeName(remote),
        ),
      folder?.cut && t("There can be more in the configuration folder."),
      folder?.unread &&
        countText(
          folder.unread,
          "{0} file is too large to search, or could not be read.",
          "{0} files are too large to search, or could not be read.",
        ),
      folder && leaveOut && t("Not searched: {0}.", largeFolders.join(", ")),
    ].filter((gap): gap is string => !!gap);
  }

  async function showText(
    remote: Remote,
    query: string,
    result: SearchResults,
    folder?: FolderResults,
  ) {
    const failed = !!result.failed || !!folder?.failed;
    const partial = failed || result.truncated || folder?.cut || folder?.unread;
    const missing = gaps(remote, result, folder);
    const count = result.hits.length + (folder?.matches.length ?? 0);
    const repeat = () => searchText(remote, query);
    const switched = async () => {
      leaveOut = !leaveOut;
      await repeat();
    };

    if (!count) {
      const message = [
        partial
          ? t("Nothing found in what Spook could read.")
          : folder
            ? t("No matches on {0}.", homeName(remote))
            : t("No matches in managed YAML on {0}.", homeName(remote)),
        ...missing,
      ].join(" ");
      const again = t("Try Again");
      const all = t("Search All Folders");
      const choice = failed
        ? await window.showWarningMessage(message, again)
        : await window.showInformationMessage(
            message,
            ...(folder && leaveOut ? [all] : []),
          );
      if (current() !== remote) return;
      if (choice === again) return repeat();
      if (choice === all) return switched();
      return;
    }

    const rows: Row[] = [
      ...items(result.hits),
      ...folderRows(folder?.matches ?? []),
      { label: t("This Search"), kind: QuickPickItemKind.Separator },
    ];
    // Last in the list, so Enter goes to the first match and not to these. The
    // arrow up from the top gets here, also with a filter.
    if (failed)
      rows.push({
        label: "$(refresh) " + t("Try Again"),
        detail: missing.join(" "),
        alwaysShow: true,
        again: true,
      });
    if (folder)
      rows.push({
        label:
          "$(filter) " +
          (leaveOut
            ? t("Search {0} Too", largeFolders.join(", "))
            : t("Leave Out {0}", largeFolders.join(", "))),
        detail: failed ? undefined : missing.join(" "),
        alwaysShow: true,
        switches: true,
      });
    if (rows.at(-1)?.kind === QuickPickItemKind.Separator) rows.pop();

    const picked = await window.showQuickPick(rows, {
      title: [
        homeName(remote),
        query,
        result.limited
          ? t("First {0}. Narrow your search.", count)
          : countText(count, "{0} match", "{0} matches"),
        partial && !result.limited && t("Partial results"),
      ]
        .filter(Boolean)
        .join(" · "),
      placeHolder: t("Filter by line, name or path"),
      matchOnDescription: true,
    });
    if (!picked || current() !== remote) return;
    if (picked.again) return repeat();
    if (picked.switches) return switched();
    if (picked.hit)
      return reveal(remote, picked.hit.file, range(picked.hit.match));
    if (picked.match) await openMatch(remote, query, picked.match);
  }

  async function openMatch(remote: Remote, query: string, match: FolderMatch) {
    const uri = sources.fileOf(match.path);
    if (!uri) return;
    const doc = await workspace.openTextDocument(uri);
    if (current() !== remote) return;

    const selection = range(match);
    const there = doc.getText(selection).toLowerCase() === query.toLowerCase();
    await window.showTextDocument(doc, {
      preview: false,
      selection: there ? selection : undefined,
    });
    if (!there)
      void window.showInformationMessage(
        t("This file has changed. Search again to find the line."),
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

  async function nativeReferences(
    remote: Remote,
    id: string,
    valid: () => boolean,
    includeLinked: boolean,
  ) {
    if (!valid()) return;
    // X-ray only browses for trusted workspaces on homes that report it.
    const browse =
      workspace.isTrusted &&
      remote.client.result.capabilities.includes("xray.browse");
    const [result, linked, xray] = await Promise.all([
      managed(remote, id, "reference", valid),
      includeLinked
        ? sources.linked.collectReferences(remote, id).catch(() => ({
            hits: [],
            truncated: true,
            failed: true,
            current: () => true,
          }))
        : undefined,
      browse ? xrayReferences(remote, id) : undefined,
    ]);
    if (!result || !valid()) return;
    const mapped = await managedLocations(
      remote.home,
      result.hits,
      lookup,
      referenceUri,
      valid,
    );
    if (!mapped || !valid()) return;
    const { locations } = mapped;
    const linkedHits = linked?.current()
      ? linked
      : linked && { hits: [], truncated: true, failed: true };
    if (linkedHits)
      locations.push(...linkedHits.hits.map((hit) => hit.location));
    let truncated =
      result.truncated || mapped.truncated || !!linkedHits?.truncated;
    if (xray && valid()) {
      // Impact returns one location per hit. Fewer means its report cap
      // was reached.
      const impact = sources.impact(remote, id, xray.hits, !includeLinked);
      locations.push(...impact);
      truncated ||= xray.truncated || impact.length < xray.hits.length;
    }
    if (truncated)
      void window.showWarningMessage(
        locations.length
          ? t("Only some matching Home Assistant references are shown.")
          : nothingFound(id, homeName(remote), result, linkedHits, xray)
              .message,
      );
    return locations;
  }

  function asksHome() {
    return (
      workspace.isTrusted &&
      workspace.getConfiguration("spook.checks").get("askHome", true)
    );
  }

  context.subscriptions.push(
    command("spook.searchHome", searchHome),
    command("spook.entityReferences", findEntity),
    languages.registerReferenceProvider(
      { scheme: "spook" },
      {
        async provideReferences(doc, position, _options, token) {
          const remote = current();
          if (
            !remote ||
            lookup(doc.uri)?.home !== remote.home ||
            !remote.client.result.capabilities.includes("editor.search")
          )
            return;
          const version = doc.version;
          const stale = () =>
            token.isCancellationRequested ||
            current() !== remote ||
            doc.isClosed ||
            doc.version !== version;
          try {
            const cursor = await managedCursor(doc, position, () => !stale());
            if (!cursor?.valid() || !cursor.id) return;
            return await nativeReferences(
              remote,
              cursor.id,
              cursor.valid,
              true,
            );
          } catch {
            if (!stale())
              void window.showWarningMessage(
                t("Could not check references in Home Assistant."),
              );
            return;
          }
        },
      },
    ),
    languages.registerReferenceProvider(yamlSelector, {
      async provideReferences(doc, position, _context, token) {
        const remote = current();
        if (
          doc.uri.scheme === "spook" ||
          !remote?.client.result.capabilities.includes("editor.search")
        )
          return;
        const version = doc.version;
        const active = () =>
          !token.isCancellationRequested &&
          !doc.isClosed &&
          doc.version === version &&
          current() === remote &&
          asksHome();
        if (!active()) return;
        const offset = doc.offsetAt(position);
        const source = await sources.linked.at(doc, offset);
        if (!source?.data) return;
        const valid = () => active() && source.current();
        if (!valid()) return;
        const relative = offset - source.start;
        const id =
          source.kind === "dashboard"
            ? partEntities(source.text).find(
                (ref) =>
                  ref.kind === "entity" &&
                  ref.start <= relative &&
                  relative <= ref.end,
              )?.value
            : source.blueprintInput
              ? source
                  .blueprintEntities?.()
                  .find(
                    (ref) =>
                      ref.start <= offset &&
                      offset <= ref.start + ref.id.length,
                  )?.id
              : await cursorEntity(
                  sourceEntity(source, relative),
                  source.text,
                  relative,
                  false,
                );
        if (!id || !valid()) return;
        const catalog = await entities()?.catch(() => undefined);
        if (!valid() || !catalog?.some((entry) => entry.id === id)) return;
        // The configuration provider already contributes the local locations.
        // Those alone would look like all there is.
        try {
          return await nativeReferences(remote, id, valid, false);
        } catch {
          if (valid())
            void window.showWarningMessage(
              t("Could not check references in Home Assistant."),
            );
          return;
        }
      },
    }),
  );
  return { findUses, references, show, reveal, openFiles };
}
