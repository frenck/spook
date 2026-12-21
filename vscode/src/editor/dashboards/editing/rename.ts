import { t } from "../../../i18n.ts";
import {
  isAlias,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
} from "yaml";
import { dashboardIndex } from "../dashboard-routes.ts";
import { matchesDashboardYaml } from "./cards.ts";

export type Change = { start: number; end: number; text: string };

const route = /^\/[a-z0-9_-]+\/[\p{L}\p{M}\p{N}_-]+$/u;

function source(text: string, id?: string) {
  const index = dashboardIndex(text, id);
  if (!index) return;
  const doc = parseDocument(text, { stringKeys: true, prettyErrors: false });
  const views = isMap(doc.contents) && doc.contents.get("views", true);
  if (!isSeq(views)) return;
  if (id !== undefined) {
    // Another view's dynamic path could resolve to the requested name.
    for (const view of views.items) {
      if (!isMap(view) || !view.has("path")) continue;
      const path = view.get("path", true);
      if (
        !isScalar(path) ||
        (path.value != null &&
          (typeof path.value !== "string" || /\{[{%#]|\[\[/.test(path.value)))
      )
        return;
    }
  }
  let unsupported = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isCollection(node) || isScalar(node)) && (node.tag || node.anchor))
    ) {
      unsupported = true;
      return visit.BREAK;
    }
  });
  if (unsupported) return;
  return { doc, views, ...index };
}

type Source = NonNullable<ReturnType<typeof source>>;

function declaration(text: string, data: Source, id: string, offset: number) {
  for (const view of data.views.items) {
    if (!isMap(view)) continue;
    const node = view.get("path", true);
    if (!isScalar(node) || typeof node.value !== "string" || !node.range)
      continue;
    const [from, to] = node.range;
    const quote =
      node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = from + quote;
    const end = to - quote;
    if (
      offset < start ||
      offset > end ||
      !node.value ||
      text.slice(start, end) !== node.value
    )
      continue;
    if (
      data.routes.some(
        (r) => r.start === from && r.path === "/" + id + "/" + node.value,
      )
    )
      return { name: node.value, start, end };
  }
}

export function viewNameAt(text: string, id: string, offset: number) {
  const data = source(text, id);
  if (data) return declaration(text, data, id, offset);
}

// Keep plain strings plain unless YAML would read a different value.
function plainName(name: string) {
  for (const version of ["1.1", "1.2"] as const) {
    const { contents } = parseDocument(name, { version, prettyErrors: false });
    if (!isScalar(contents) || contents.value !== name)
      return JSON.stringify(name);
  }
  return name;
}

function changes(
  text: string,
  data: Source,
  oldPath: string,
  newPath: string,
  field?: Change,
): Change[] {
  if (oldPath === newPath) return [];
  if (!route.test(newPath) || newPath.endsWith("/hass-unused-entities"))
    throw new Error(
      t("Use a view path with letters, numbers, underscores or hyphens."),
    );
  const links = new Map(
    data.links
      .filter((link) => link.path === oldPath)
      .map((link) => [link.start, link]),
  );
  const edits: Change[] = [];
  visit(data.doc, {
    Scalar(_, node) {
      if (!node.range || typeof node.value !== "string") return;
      const from = node.range[0];
      const quoted =
        node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE";
      const start = from + Number(quoted);
      if (field && start === field.start) {
        node.value = field.text;
        edits.push(quoted ? field : { ...field, text: plainName(field.text) });
      } else if (links.has(from)) {
        const encoded = links.get(from)?.encoded;
        const original = encoded ?? oldPath;
        const replacement = encoded ? encodeURI(newPath) : newPath;
        const end = start + original.length;
        if (
          text.slice(start, end) !== original ||
          /\{[{%#]|\[\[|\r|\n/.test(node.value)
        )
          throw new Error(
            t("Use literal navigation paths before renaming this view."),
          );
        node.value = replacement + node.value.slice(original.length);
        edits.push({ start, end, text: replacement });
      }
    },
  });
  if (!edits.length) return [];
  const parts: string[] = [];
  let at = 0;
  for (const edit of edits) {
    parts.push(text.slice(at, edit.start), edit.text);
    at = edit.end;
  }
  const updated = parts.join("") + text.slice(at);
  if (!matchesDashboardYaml(updated, data.doc.toJS({ maxAliasCount: 0 })))
    throw new Error(t("Could not safely update the dashboard YAML."));
  if (
    field &&
    !dashboardIndex(updated, newPath.split("/")[1])?.routes.some(
      (r) => r.path === newPath,
    )
  )
    throw new Error(t("This path conflicts with another view or its index."));
  return edits;
}

export function renameView(
  text: string,
  id: string,
  offset: number,
  name: string,
): Change[] {
  const data = source(text, id);
  const field = data && declaration(text, data, id, offset);
  if (!data || !field)
    throw new Error(
      t(
        "Select an explicit, unambiguous view path in a dashboard without aliases.",
      ),
    );
  const root = "/" + id + "/";
  return changes(text, data, root + field.name, root + name, {
    start: field.start,
    end: field.end,
    text: name,
  });
}

export function renameLinks(
  text: string,
  oldPath: string,
  newPath: string,
): Change[] {
  if (oldPath === newPath) return [];
  if (!route.test(oldPath) || oldPath.split("/")[1] !== newPath.split("/")[1])
    throw new Error(t("Both paths must refer to views on the same dashboard."));
  const data = source(text);
  if (!data)
    throw new Error(
      t("Check the dashboard YAML and remove aliases before renaming links."),
    );
  return changes(text, data, oldPath, newPath);
}
