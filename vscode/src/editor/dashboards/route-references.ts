import {
  type CancellationToken,
  Disposable,
  languages,
  Location,
  Position,
  Range,
  type TextDocument,
  type Uri,
  window,
} from "vscode";
import { LineCounter } from "yaml";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { projectUri } from "../configuration/workspace.ts";
import { type EditorAPI, render } from "../drafts/draft.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { openDashboards } from "./dashboard-navigation.ts";
import { dashboardIndex, type Route } from "./dashboard-routes.ts";
import { savedLinks } from "./saved-links.ts";

type Site = Pick<Route, "start" | "end" | "path"> & { file: string };
type Declaration = Route & { file: string };

function matches(
  routes: Declaration[],
  links: Site[],
  file: string,
  offset: number,
  mode: "definition" | "all" | "references",
) {
  const underCursor = (site: Site) =>
    site.file === file && site.start <= offset && offset < site.end;
  const link = links.find(underCursor);
  if (!link && mode === "definition") return [];
  const target = link
    ? routes.find((route) => route.path === link.path)
    : routes.find((route) => !route.fallback && underCursor(route));
  if (!target) return [];
  if (mode === "definition") return [target];
  const uses = links.filter((site) => site.path === target.path);
  return mode === "all" ? [target, ...uses] : uses;
}

export function registerDashboardLinks(
  local: Pick<ConfigurationFile, "selector" | "source">,
) {
  async function locations(
    doc: TextDocument,
    position: Position,
    token: CancellationToken,
    mode: "definition" | "all" | "references",
  ) {
    const version = doc.version;
    const source = await local.source(doc);
    if (
      !source?.current() ||
      token.isCancellationRequested ||
      doc.isClosed ||
      version !== doc.version
    )
      return;
    const { path, data, folder } = source;
    const offset = doc.offsetAt(position);
    const themes = data.dashboardThemes.locations(path, offset, mode);
    if (!themes.length && data.area(path) !== "dashboard") return;
    const sites = themes.length
      ? themes
      : matches(
          data.dashboardRoutes(),
          data.dashboardLinks(),
          path,
          offset,
          mode,
        );
    return sites.flatMap(({ file, start, end }) => {
      const from = data.linePos(file, start);
      const to = data.linePos(file, end);
      if (!from || !to) return [];
      return new Location(
        projectUri(folder, file),
        new Range(from.line - 1, from.col - 1, to.line - 1, to.col - 1),
      );
    });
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

function coordinates(text: string) {
  const lines = new LineCounter();
  lines.addNewLine(0);
  for (const match of text.matchAll(/\r\n?|\n/g))
    lines.addNewLine(match.index + match[0].length);
  return (offset: number) => {
    const { line, col } = lines.linePos(offset);
    return new Position(line - 1, col - 1);
  };
}

export function registerDraftLinks(
  {
    lookup,
    referenceUri,
    dashboardCopies,
  }: Pick<DraftFiles, "lookup" | "referenceUri" | "dashboardCopies">,
  current: () => Remote | undefined,
  api: Pick<EditorAPI, "open">,
) {
  const indexes = new WeakMap<
    TextDocument,
    { id: string; version: number; index: ReturnType<typeof dashboardIndex> }
  >();
  function routesFor(doc: TextDocument, id: string) {
    const cached = indexes.get(doc);
    if (cached?.version === doc.version && cached.id === id)
      return cached.index;
    const index = dashboardIndex(doc.getText(), id);
    indexes.set(doc, { id, version: doc.version, index });
    return index;
  }
  return languages.registerReferenceProvider(
    { scheme: "spook" },
    {
      async provideReferences(doc, pos, context, token) {
        const draft = lookup(doc.uri);
        if (
          draft?.kind !== "dashboard" ||
          draft.isNew ||
          draft.accessIssue ||
          token.isCancellationRequested
        )
          return;
        const {
          home,
          ref: { id },
        } = draft;
        const docs = openDashboards(home, lookup);
        if (docs.get(id) !== doc) return;
        const source = routesFor(doc, id);
        const offset = doc.offsetAt(pos);
        const here = ({ start, end }: Pick<Route, "start" | "end">) =>
          start <= offset && offset < end;
        const path =
          source?.links.find(here)?.path ??
          source?.routes.find((route) => !route.fallback && here(route))?.path;
        if (!path) return;
        const remote = current();
        const versions = new Map(
          [...docs.values()].map((item) => [item, item.version]),
        );
        const valid = () =>
          !token.isCancellationRequested &&
          current() === remote &&
          lookup(doc.uri) === draft &&
          !draft.accessIssue &&
          [...versions].every(
            ([item, version]) => !item.isClosed && item.version === version,
          );
        const [saved, copies] = await Promise.all([
          remote?.home === home
            ? savedLinks(remote, path, valid)
            : { files: [], truncated: false },
          dashboardCopies(home, new Set(docs.keys()), valid),
        ]);
        if (!valid()) return;
        // A closed draft may have added or removed the saved link.
        const closed = new Map(
          saved.files.map((file) => [file.key, file.text]),
        );
        let partial = saved.truncated;
        for (const [key, text] of copies) {
          if (text === undefined) {
            closed.delete(key);
            partial = true;
          } else closed.set(key, text);
        }
        const locations: Location[] = [];
        const destination = path.split("/")[1];
        if (
          context.includeDeclaration &&
          remote?.home === home &&
          !docs.has(destination) &&
          !closed.has(destination) &&
          !copies.has(destination)
        ) {
          // Searching for the URL finds consumers. The destination itself may
          // never mention its own URL, so read just that dashboard on request.
          try {
            const item = await api.open(home, {
              kind: "dashboard",
              id: destination,
            });
            if (!valid()) return;
            if (item.key === destination)
              closed.set(destination, render(item.config));
          } catch {
            // References remain useful when the destination no longer exists.
          }
        }
        function collect(
          file: string,
          index: ReturnType<typeof dashboardIndex>,
          uri: Uri,
          at: (offset: number) => Position,
        ) {
          if (!index) return;
          if (context.includeDeclaration && file === destination) {
            const route = index.routes.find((route) => route.path === path);
            if (route)
              locations.unshift(
                new Location(uri, new Range(at(route.start), at(route.end))),
              );
            else if (path === "/" + file)
              locations.unshift(new Location(uri, at(0)));
          }
          for (const link of index.links) {
            if (link.path !== path) continue;
            if (locations.length >= 500) {
              partial = true;
              break;
            }
            locations.push(
              new Location(uri, new Range(at(link.start), at(link.end))),
            );
          }
        }
        for (const [file, item] of docs)
          collect(file, routesFor(item, file), item.uri, (offset) =>
            item.positionAt(offset),
          );
        for (const [file, text] of closed) {
          if (docs.has(file)) continue;
          const index = dashboardIndex(text, file);
          if (
            !(context.includeDeclaration && file === destination) &&
            !index?.links.some((link) => link.path === path)
          )
            continue;
          const uri = await referenceUri(
            home,
            { kind: "dashboard", id: file },
            file,
          );
          if (!valid()) return;
          collect(file, index, uri, coordinates(text));
        }
        const latest = openDashboards(home, lookup);
        if (
          !valid() ||
          latest.size !== docs.size ||
          [...docs].some(([file, item]) => latest.get(file) !== item)
        )
          return;
        if (partial)
          void window.showWarningMessage(
            t("Only some dashboard references could be checked."),
          );
        return locations;
      },
    },
  );
}
