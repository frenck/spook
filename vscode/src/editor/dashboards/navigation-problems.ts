import { t } from "../../i18n.ts";
import { isAlias, isCollection, isMap, isScalar, isSeq, visit } from "yaml";
import { typo } from "../validation/input-schema.ts";
import { dashboardIndex } from "./dashboard-routes.ts";
import { parseDashboard } from "./reference-source.ts";

type Span = { start: number; end: number };
export type NavigationProblem = Span & {
  code: "dashboard.missing_view" | "dashboard.duplicate_path";
  message: string;
  replacement?: string;
};

const layouts = new Set(["masonry", "panel", "sidebar", "sections"]);

// Lovelace compares Number(segment) with the view index too. Leading
// zeros, hexadecimal and exponent notation can all refer to an index.
function named(slug: string) {
  return (
    slug !== "hass-unused-entities" &&
    slug !== "default_view" &&
    Number.isNaN(Number(slug))
  );
}

// A route index intentionally omits ambiguous and dynamic views. Before
// reporting absence, establish that every view in this file can be read.
export function viewDeclarations(text: string, doc = parseDashboard(text)) {
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("strategy")
  )
    return;
  const views = root.get("views", true);
  if (!isSeq(views) || !views.items.length) return;
  let indirect = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isCollection(node) || isScalar(node)) && (node.tag || node.anchor)) ||
      (isMap(node) && node.has("<<"))
    ) {
      indirect = true;
      return visit.BREAK;
    }
  });
  if (indirect) return;
  const names = new Map<string, Span[]>();
  for (const view of views.items) {
    if (!isMap(view) || view.has("strategy")) return;
    const type = view.get("type");
    if (type !== undefined && (typeof type !== "string" || !layouts.has(type)))
      return;
    if (!view.has("path")) continue;
    const path = view.get("path", true);
    if (!isScalar(path) || !path.range || typeof path.value !== "string")
      return;
    const name = path.value;
    if (!name) continue;
    if (!/^[\p{L}\p{M}\p{N}_-]+$/u.test(name)) return;
    if (!named(name)) continue;
    const quoted =
      path.type === "QUOTE_SINGLE" || path.type === "QUOTE_DOUBLE" ? 1 : 0;
    const start = path.range[0] + quoted;
    const end = path.range[1] - quoted;
    if (text.slice(start, end) !== name) return;
    const spans = names.get(name) ?? [];
    spans.push({ start, end });
    names.set(name, spans);
  }
  return names;
}

function suggestion(views: Map<string, Span[]>, name: string) {
  // Bound fuzzy matching separately from the exact membership check.
  if (views.size > 500 || name.length > 200) return;
  const needle = name.toLowerCase();
  let candidate: string | undefined;
  for (const [other, spans] of views) {
    if (
      Math.abs(other.length - name.length) > 1 ||
      !typo(needle, other.toLowerCase())
    )
      continue;
    if (candidate || spans.length !== 1) return;
    candidate = other;
  }
  return candidate;
}

export function navigationProblems(
  text: string,
  id: string,
  lookup?: (id: string) => string | ReturnType<typeof viewDeclarations>,
  parsed = parseDashboard(text),
): NavigationProblem[] {
  if (!/^[a-z0-9_-]+$/.test(id)) return [];
  const own = viewDeclarations(text, parsed);
  if (!own) return [];
  const problems: NavigationProblem[] = [];
  for (const spans of own.values()) {
    if (spans.length < 2) continue;
    for (const span of spans)
      problems.push({
        ...span,
        code: "dashboard.duplicate_path",
        message: t(
          "Multiple views use this path. Give each view a unique path.",
        ),
      });
  }
  const known = new Map<string, ReturnType<typeof viewDeclarations>>([
    [id, own],
  ]);
  for (const link of dashboardIndex(text, id, parsed)?.links ?? []) {
    const [, dashboard, name] = link.path.split("/");
    if (!name || !named(name)) continue;
    const raw = text.slice(link.start, link.end);
    if (/\{[{%#]|\[\[|[\p{Cc}\\]|%(?![0-9a-f]{2})/iu.test(raw)) continue;
    const start = link.start + Number(/^['"]/.test(raw));
    const original = link.encoded ?? link.path;
    const end = start + original.length;
    if (text.slice(start, end) !== original) continue;
    if (!known.has(dashboard)) {
      const other = lookup?.(dashboard);
      known.set(
        dashboard,
        typeof other === "string" ? viewDeclarations(other) : other,
      );
    }
    const views = known.get(dashboard);
    if (!views || views.has(name)) continue;
    const nearby = suggestion(views, name);
    const replacement =
      nearby &&
      "/" +
        dashboard +
        "/" +
        (link.encoded ? encodeURIComponent(nearby) : nearby);
    problems.push({
      start,
      end,
      code: "dashboard.missing_view",
      message:
        t("This dashboard has no view with that path.") +
        (replacement ? t(" Did you mean “{0}”?", replacement) : ""),
      ...(replacement && { replacement }),
    });
  }
  return problems.sort((a, b) => a.start - b.start);
}
