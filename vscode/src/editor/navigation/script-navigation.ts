import {
  type CancellationToken,
  CompletionItem,
  CompletionItemKind,
  Disposable,
  languages,
  Location,
  type Position,
  Range,
  type TextDocument,
} from "vscode";

import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { flowContext } from "../configuration/package-scope.ts";
import { scriptFieldReferences } from "../configuration/script-references.ts";
import { documentSections } from "../configuration/sections.ts";
import { projectUri } from "../configuration/workspace.ts";
import type { HomeData } from "../home/home-data.ts";
import { mayNameScript, scriptPosition } from "./script-links.ts";
import { scriptLookup } from "./script-lookup.ts";

type Live = (doc: TextDocument) => Promise<HomeData | undefined>;

export function registerScriptCompletion(
  local: ConfigurationFile,
  live?: Live,
) {
  async function registry(doc: TextDocument, current: () => boolean) {
    const lookup = scriptLookup(async () => live?.(doc), current);
    const identities = await lookup.read();
    if (!current()) return;
    return { home: lookup.home, identities, valid: lookup.valid };
  }
  return languages.registerCompletionItemProvider(
    local.selector,
    {
      async provideCompletionItems(doc, position, token) {
        const version = doc.version;
        const offset = doc.offsetAt(position);
        if (!mayNameScript(doc.getText(), offset)) return;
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
          documentSections(doc, flowContext(source)),
          offset,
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
          if (!id || seen.has(id) || !/^script\.[a-z0-9_]+$/.test(id)) continue;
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
  );
}

export function registerScriptNavigation(
  local: Pick<ConfigurationFile, "source" | "selector">,
  live?: Live,
) {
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
    const lookup = scriptLookup(async () => live?.(doc), current);
    let matches: ReturnType<typeof source.data.scriptLocations> | undefined;
    if (link) {
      // Direct actions always use the local script key, even after a rename.
      const resolve = link.entity || mode !== "definition";
      const identities = resolve ? await lookup.read() : undefined;
      matches = source.data.scriptLocations(
        source.path,
        offset,
        mode,
        identities,
      );
    } else {
      if (mode === "definition") return;
      matches = await scriptFieldReferences(
        source.data,
        source.path,
        doc.getText(),
        offset,
        mode === "all",
        current,
        lookup.read,
      );
    }
    if (!matches?.length || !(await lookup.valid())) return;
    return matches.map(
      ({ path, start, end }) =>
        new Location(
          projectUri(source.folder, path),
          new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
        ),
    );
  }
  return Disposable.from(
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
