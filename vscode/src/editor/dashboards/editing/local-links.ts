import { FileType, type TextDocument, Uri, workspace } from "vscode";

import { t } from "../../../i18n.ts";
import { resolvePath } from "../../configuration/paths.ts";
import {
  type ConfigurationSource,
  folderOf,
  projectUri,
} from "../../configuration/workspace.ts";
import { dashboardIndex } from "../dashboard-routes.ts";

const stale = t(
  "The dashboard files changed. Check the view path and try again.",
);

// The project scan already identified the links. Open only their source files
// and fail the whole rename if any location no longer matches the buffer.
export async function localLinks(
  source: ConfigurationSource,
  path: string,
  current: () => boolean,
): Promise<TextDocument[]> {
  const { data, folder } = source;
  const documents = new Map<TextDocument, number>();
  function check() {
    if (!workspace.isTrusted || !current() || !source.current())
      throw new Error(stale);
  }
  function owns(uri: Uri) {
    return folderOf(uri)?.uri.toString() === folder.uri.toString();
  }
  check();
  if (data.limited)
    throw new Error(
      t("Spook could not scan all dashboard files for links to this view."),
    );
  if (
    data.area(source.path) !== "dashboard" ||
    !owns(projectUri(folder, source.path)) ||
    !data
      .dashboardRoutes()
      .some(
        (route) =>
          route.file === source.path &&
          route.path === path &&
          route.end > route.start,
      )
  )
    throw new Error(stale);

  const links = data.dashboardLinks();
  const candidates = new Map<string, typeof links>();
  for (const link of links) {
    if (link.file === source.path) continue;
    const group = candidates.get(link.file);
    if (group) group.push(link);
    else candidates.set(link.file, [link]);
  }
  for (const [file, expected] of candidates) {
    if (!expected.some((link) => link.path === path)) continue;
    if (
      resolvePath("", file) !== file ||
      !data.dashboards.includes(file) ||
      !data.links.has(file) ||
      data.area(file) !== "dashboard"
    )
      throw new Error(stale);
    const uri = projectUri(folder, file);
    if (!owns(uri)) throw new Error(stale);
    // A symlink may have replaced a directory since the project scan.
    let target = folder.uri;
    for (const part of file.split("/")) {
      const stat = await workspace.fs.stat(target);
      check();
      if (stat.type !== FileType.Directory) throw new Error(stale);
      target = Uri.joinPath(target, part);
    }
    const stat = await workspace.fs.stat(uri);
    check();
    if (stat.type !== FileType.File || !owns(uri)) throw new Error(stale);
    const doc = await workspace.openTextDocument(uri);
    check();
    if (doc.isClosed || doc.uri.toString() !== uri.toString())
      throw new Error(stale);
    const actual = dashboardIndex(doc.getText())?.links;
    if (
      !actual ||
      actual.length !== expected.length ||
      actual.some(
        (link, i) =>
          link.path !== expected[i].path ||
          link.start !== expected[i].start ||
          link.end !== expected[i].end,
      )
    )
      throw new Error(stale);
    documents.set(doc, doc.version);
  }

  for (const [doc, version] of documents)
    if (doc.isClosed || doc.version !== version || !owns(doc.uri))
      throw new Error(stale);
  return [...documents.keys()];
}
