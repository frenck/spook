import {
  commands,
  languages,
  Location,
  ProgressLocation,
  QuickPickItemKind,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type QuickPickItem,
  type Uri,
} from "vscode";
import type { Entity } from "../home/entities.ts";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { documentFilename } from "../workspace/explorer-model.ts";
import {
  documentQuery,
  savedFiles,
  searchFiles,
  type SearchFile,
  type SearchMode,
  type SearchResults,
} from "./home-search.ts";
import { entityAt, type SearchMatch } from "./search-matches.ts";

function range(match: SearchMatch) {
  return new Range(match.line, match.start, match.line, match.end);
}

type Hit = SearchResults["hits"][number];

function items(hits: Hit[]) {
  const rows: (QuickPickItem & { hit?: Hit })[] = [];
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
  referenceUri: (home: string, ref: DocumentRef, key: string) => Promise<Uri>,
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

  async function search(remote: Remote, query: string, mode: SearchMode) {
    return window.withProgress(
      { location: ProgressLocation.Window, title: "Searching " + remote.name },
      async () => {
        const saved = await savedFiles(remote, query);
        if (current() !== remote) return;
        return searchFiles(saved, openFiles(remote.home), query, mode);
      },
    );
  }

  async function show(remote: Remote, query: string, result: SearchResults) {
    if (current() !== remote) return;
    const { hits, truncated } = result;
    if (!hits.length) {
      void window.showInformationMessage(
        truncated
          ? "No matches in the partial search. Narrow your query."
          : "No matches in managed YAML on " + remote.name + ".",
      );
      return;
    }
    const picked = await window.showQuickPick(items(hits), {
      title: `${remote.name} · ${query} · ${hits.length} ${hits.length === 1 ? "match" : "matches"}${truncated ? " · Partial results" : ""}`,
      placeHolder: "Filter by line, document ID or dashboard path",
      matchOnDescription: true,
    });
    if (!picked?.hit || current() !== remote) return;
    await reveal(remote, picked.hit.file, range(picked.hit.match));
  }

  async function reveal(remote: Remote, file: SearchFile, selection: Range) {
    if (current() !== remote) return;
    const uri = await referenceUri(remote.home, file.ref, file.key);
    if (current() !== remote) return;
    const doc = await workspace.openTextDocument(uri);
    if (current() !== remote || lookup(uri)?.key !== file.key) return;
    const unchanged = doc.getText() === file.text;
    await window.showTextDocument(doc, {
      preview: false,
      selection: unchanged ? selection : undefined,
    });
    if (!unchanged)
      void window.showInformationMessage(
        "This draft has changed. Run the check or search again to locate the match.",
      );
  }

  async function findUses(remote: Remote, ref: DocumentRef) {
    const { query, mode } = documentQuery(ref);
    const result = await search(remote, query, mode);
    if (result) await show(remote, query, result);
  }

  async function findEntity() {
    const remote = current();
    if (!remote) return;
    const editor = window.activeTextEditor;
    const draft = editor && lookup(editor.document.uri);
    if (draft && draft.home !== remote.home)
      throw new Error("Connect to the home that owns this draft first.");
    let id =
      editor && draft
        ? entityAt(
            editor.document.getText(),
            editor.document.offsetAt(editor.selection.active),
          )
        : undefined;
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
          title: "Find entity references · " + remote.name,
          placeHolder: "Choose an entity by name or ID",
          matchOnDescription: true,
        },
      );
      id = picked?.description;
    }
    if (!id || remote !== current()) return;
    await references(remote, id);
  }

  async function references(remote: Remote, id: string) {
    if (remote !== current()) return;
    const result = await search(remote, id, "reference");
    if (result) await show(remote, id, result);
  }

  async function searchHome() {
    const remote = current();
    if (!remote) return;
    const editor = window.activeTextEditor;
    const selected =
      editor &&
      lookup(editor.document.uri)?.home === remote.home &&
      editor.selection.isSingleLine
        ? editor.document.getText(editor.selection)
        : "";
    const query = (
      await window.showInputBox({
        title: "Search managed YAML · " + remote.name,
        prompt: "Find text in automations, scripts and dashboards",
        value: selected,
        validateInput: (value) =>
          value.trim() && value.length <= 200
            ? undefined
            : "Enter up to 200 characters.",
      })
    )?.trim();
    if (!query || current() !== remote) return;
    const result = await search(remote, query, "text");
    if (result) await show(remote, query, result);
  }

  function command(name: string, action: () => Promise<void>) {
    return commands.registerCommand(name, async () => {
      const remote = current();
      try {
        await action();
      } catch (error) {
        if (current() === remote)
          void window.showErrorMessage(
            error instanceof Error ? error.message : "Search failed.",
          );
      }
    });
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
          const id = entityAt(doc.getText(), doc.offsetAt(position));
          if (!id) return;
          const stale = () =>
            token.isCancellationRequested ||
            current() !== remote ||
            doc.isClosed ||
            doc.version !== version;
          try {
            const saved = await savedFiles(remote, id);
            if (stale()) return;
            const { hits, truncated } = searchFiles(
              saved,
              openFiles(remote.home),
              id,
              "reference",
            );
            const locations: Location[] = [];
            const uris = new Map<SearchFile, Uri>();
            for (const { file, match } of hits) {
              const uri =
                uris.get(file) ??
                (await referenceUri(remote.home, file.ref, file.key));
              if (stale()) return;
              uris.set(file, uri);
              locations.push(new Location(uri, range(match)));
            }
            if (truncated)
              void window.showWarningMessage(
                "Only some matching Home Assistant references are shown.",
              );
            return locations;
          } catch {
            if (!stale())
              void window.showWarningMessage(
                "Could not check references in Home Assistant.",
              );
            return;
          }
        },
      },
    ),
  );
  return { findUses, references, show, reveal, openFiles };
}
