import { compareNames } from "../../i18n.ts";
import { readableKey } from "../home/domain-names.ts";

const folders = new Map([
  ["themes/", "Themes"],
  ["dashboards/", "Dashboards"],
  ["blueprints/automation/", "Automation blueprints"],
  ["blueprints/script/", "Script blueprints"],
  ["blueprints/template/", "Template blueprints"],
]);

const segment = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const secrets = /^secrets\.ya?ml$/i;

// Match the shared file commands exactly. Never normalize a rejected path
// into an allowed one.
function folderOf(path: string) {
  if (typeof path !== "string" || path.length > 240 || !/\.ya?ml$/.test(path))
    return;
  for (const [prefix, title] of folders) {
    if (!path.startsWith(prefix)) continue;
    const parts = path.slice(prefix.length).split("/");
    if (parts.some((part) => !segment.test(part) || secrets.test(part))) return;
    const filename = parts.pop()!;
    return {
      folder: parts.length ? title + " · " + parts.join(" / ") : title,
      filename,
    };
  }
}

export function validPath(path: string): boolean {
  return !!folderOf(path);
}

export function fileChoices(paths: string[]) {
  const choices = [];
  for (const path of new Set(paths)) {
    const file = folderOf(path);
    if (!file) continue;
    const stem = file.filename.replace(/\.ya?ml$/, "");
    const label = readableKey(stem.replace(/[-_.]+/g, " ")) || stem;
    choices.push({ label, description: file.folder, detail: path, path });
  }
  return choices.sort(
    (a, b) =>
      compareNames(a.description, b.description) ||
      compareNames(a.label, b.label) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

// A separately granted configuration workspace also supports top-level files
// and includes. Keep the legacy individual file picker restricted to its roots.
export function configurationPath(path: string) {
  if (
    typeof path === "string" &&
    path.length <= 240 &&
    path.startsWith("custom_templates/") &&
    path.endsWith(".jinja")
  )
    return safeSegments(path);
  if (typeof path !== "string" || path.length > 240 || !/\.ya?ml$/.test(path))
    return false;
  if (
    path.includes("/") &&
    !/^(?:packages|includes|automations|scripts|scenes)\//.test(path)
  )
    return validPath(path);
  return safeSegments(path);
}

function safeSegments(path: string) {
  return path
    .split("/")
    .every((part) => segment.test(part) && !secrets.test(part));
}
