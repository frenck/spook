import { locale, t } from "../../../i18n.ts";
import { configuration, type Project } from "../project.ts";

const displayLimit = 24;

export function affectedFiles(data: Project) {
  const roots = new Set([configuration, ...data.dashboards]);
  const cache = new Map<string, { detail: string; partial: boolean }>();

  return (path: string, includeSelf: boolean) => {
    // Merge warnings apply to the specific directory include that caused
    // them, not every file that happens to include the same definition.
    const key = includeSelf ? "merge:" + path : "file:" + path;
    const cached = cache.get(key);
    if (cached) return cached;

    // Traverse the bounded project index once per problem file. A directory
    // or cycle can lead back to a file through several different includes.
    const seen = new Set([path]);
    for (const target of seen)
      for (const parent of data.parents(target)) seen.add(parent.path);
    if (!includeSelf) seen.delete(path);

    // Keep roots visible even when intermediate files exhaust the detail row.
    const files = [...seen].sort(
      (a, b) => Number(roots.has(b)) - Number(roots.has(a)),
    );
    const partial = files.length > displayLimit;
    const visible = files.slice(0, displayLimit).join(", ");
    const detail = partial
      ? " " +
        t(
          "Included by {1} and {0} more.",
          (files.length - displayLimit).toLocaleString(locale),
          visible,
        )
      : visible
        ? " " + t("Included by {0}.", visible)
        : "";
    const result = { detail, partial };
    cache.set(key, result);
    return result;
  };
}
