import { scriptLookup } from "./script-lookup.ts";
import { scriptFieldReferences } from "../configuration/script-references.ts";
import { flowContext } from "../configuration/package-scope.ts";
import {
  CompletionItem,
  CompletionItemKind,
  Disposable,
  languages,
  Location,
  Range,
  type CancellationToken,
  type Position,
  type TextDocument,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { projectUri } from "../configuration/workspace.ts";
import type { HomeData } from "../home/home-data.ts";
import { scriptPosition } from "./script-links.ts";

export function registerScriptNavigation(
  local: ConfigurationFile,
  live?: (doc: TextDocument) => Promise<HomeData | undefined>,
) {
  async function registry(doc: TextDocument, current: () => boolean) {
    const lookup = scriptLookup(async () => live?.(doc), current);
    const identities = await lookup.read();
    if (!current()) return;
    return { home: lookup.home, identities, valid: lookup.valid };
  }
  async function locations(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
    mode: "definition" | "references" | "all",
  ) {
    const version = doc.version;
    const source = await local.source(doc);
    if (!source) return;
    const current = () =>
      !token.isCancellationRequested &&
      !doc.isClosed &&
      version === doc.version &&
      source.current();
    if (!current()) return;
    const offset = doc.offsetAt(position);
    const link = source.data.scriptLinkAt(source.path, offset);
    let matches;
    if (link) {
      // Direct actions always use the local script key, even after a rename.
      const resolve = link.entity || mode !== "definition";
      const snapshot = resolve ? await registry(doc, current) : undefined;
      if (resolve && !snapshot) return;
      matches = source.data.scriptLocations(
        source.path,
        offset,
        mode,
        snapshot?.identities,
      );
      if (snapshot && !(await snapshot.valid())) return;
    } else {
      if (mode === "definition") return;
      const lookup = scriptLookup(async () => live?.(doc), current);
      matches = await scriptFieldReferences(
        source.data,
        source.path,
        doc.getText(),
        offset,
        mode === "all",
        current,
        lookup.read,
      );
      if (!matches || !(await lookup.valid())) return;
    }
    if (!matches.length) return;
    return matches.map(
      ({ path, start, end }) =>
        new Location(
          projectUri(source.folder, path),
          new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
        ),
    );
  }
  return Disposable.from(
    languages.registerCompletionItemProvider(
      local.selector,
      {
        async provideCompletionItems(doc, position, token) {
          const version = doc.version;
          const source = await local.source(doc);
          if (!source) return;
          const current = () =>
            !token.isCancellationRequested &&
            !doc.isClosed &&
            version === doc.version &&
            source.current();
          if (!current()) return;
          const { data } = source;
          const scripts = data.symbols.filter(
            (item) => item.kind === "script" && item.id,
          );
          if (!scripts.length) return;
          const span = scriptPosition(
            doc.getText(),
            flowContext(source),
            doc.offsetAt(position),
          );
          if (!span) return;
          const snapshot =
            span.kind === "entity" ? await registry(doc, current) : undefined;
          if (span.kind === "entity" && !snapshot) return;
          const home = snapshot ? snapshot.home : await live?.(doc);
          if (!current()) return;
          const seen = new Set(span.existing);
          if (home || snapshot) {
            const entries =
              span.kind === "action"
                ? await home
                    ?.actions()
                    .then((result) => result.actions)
                    .catch(() => [])
                : await home?.entities().catch(() => []);
            if (
              snapshot
                ? !(await snapshot.valid())
                : (await live?.(doc)) !== home || !current()
            )
              return;
            for (const { id } of entries ?? []) seen.add(id);
          }
          const range = new Range(
            doc.positionAt(span.start),
            doc.positionAt(span.end),
          );
          const items: CompletionItem[] = [];
          for (const { id: action, name, path } of scripts) {
            const id =
              action && snapshot?.identities
                ? snapshot.identities.entity(action)
                : action;
            if (!id || seen.has(id) || !/^script\.[a-z0-9_]+$/.test(id))
              continue;
            seen.add(id);
            const item = new CompletionItem(
              { label: id, description: name },
              span.kind === "action"
                ? CompletionItemKind.Function
                : CompletionItemKind.Reference,
            );
            item.range = range;
            item.detail = path;
            item.filterText = id + " " + name;
            items.push(item);
          }
          return items;
        },
      },
      " ",
      ".",
      "[",
      ",",
      "'",
      '"',
    ),
    languages.registerDefinitionProvider(local.selector, {
      provideDefinition: (doc, pos, token) =>
        locations(doc, pos, token, "definition"),
    }),
    languages.registerReferenceProvider(local.selector, {
      provideReferences: (doc, pos, context, token) =>
        locations(
          doc,
          pos,
          token,
          context.includeDeclaration ? "all" : "references",
        ),
    }),
  );
}
