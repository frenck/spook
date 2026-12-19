import {
  Disposable,
  languages,
  Location,
  Range,
  type CancellationToken,
  type Position,
  type TextDocument,
  type Uri,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import { projectUri } from "../configuration/workspace.ts";
import type { Draft } from "../drafts/draft.ts";
import { openDashboards } from "./dashboard-navigation.ts";
import { dashboardIndex, type Route } from "./dashboard-routes.ts";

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
    if (data.area(path) !== "dashboard") return;
    const sites = matches(
      data.dashboardRoutes(),
      data.dashboardLinks(),
      path,
      doc.offsetAt(position),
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

// Search open buffers only. Looking for a reference must not open other
// dashboards on the server or mix changes from another home.
export function registerDraftLinks(lookup: (uri: Uri) => Draft | undefined) {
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
      provideReferences(doc, pos, context, token) {
        const draft = lookup(doc.uri);
        if (
          draft?.kind !== "dashboard" ||
          draft.isNew ||
          draft.accessIssue ||
          token.isCancellationRequested
        )
          return;
        const docs = openDashboards(draft.home, lookup);
        const id = draft.ref.id;
        if (docs.get(id) !== doc) return;
        const source = routesFor(doc, id);
        const offset = doc.offsetAt(pos);
        if (
          !source ||
          ![...source.routes, ...source.links].some(
            (site) => site.start <= offset && offset < site.end,
          )
        )
          return;
        const routes: Declaration[] = [];
        const links: Site[] = [];
        for (const [file, target] of docs) {
          const index = routesFor(target, file);
          if (!index) continue;
          routes.push({
            file,
            path: "/" + file,
            title: file,
            start: 0,
            end: 0,
          });
          for (const route of index.routes) routes.push({ ...route, file });
          for (const link of index.links) links.push({ ...link, file });
        }
        return matches(
          routes,
          links,
          id,
          offset,
          context.includeDeclaration ? "all" : "references",
        ).map(({ file, start, end }) => {
          const target = docs.get(file)!;
          return new Location(
            target.uri,
            new Range(target.positionAt(start), target.positionAt(end)),
          );
        });
      },
    },
  );
}
