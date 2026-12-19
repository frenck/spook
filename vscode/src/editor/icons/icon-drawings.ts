import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../home/action-catalog.ts";
import { canonicalIcon, iconId } from "./icon-catalog.ts";

function geometry(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 32768 &&
    /^[Mm][MmZzLlHhVvCcSsQqTtAa0-9., +eE\r\n\t-]+$/.test(path)
  );
}

// Rebuild the SVG locally. Neither server-provided markup nor URLs belong
// in the editor, including for icon sets registered by a custom integration.
export function iconImage(drawing: unknown, dark: boolean, size = 16) {
  const {
    path,
    secondaryPath,
    viewBox = "0 0 24 24",
  } = mapping(drawing) ? drawing : { path: drawing };
  if (
    !geometry(path) ||
    (secondaryPath !== undefined && !geometry(secondaryPath))
  )
    return;
  if (
    typeof viewBox !== "string" ||
    viewBox.length > 100 ||
    !/^[0-9., +eE-]+$/.test(viewBox)
  )
    return;
  const box = viewBox.trim().split(/[ ,]+/).map(Number);
  if (
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    box[2] <= 0 ||
    box[3] <= 0
  )
    return;
  const secondary = secondaryPath
    ? `<path opacity=".3" d="${secondaryPath}"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${box.join(" ")}" fill="${dark ? "#c8c8c8" : "#505050"}">${secondary}<path d="${path}"/></svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}

export function iconPaths(
  client: Pick<EditorClient, "request">,
  catalog: boolean,
) {
  const cache = new Map<string, { drawing: unknown; expires: number }>();
  return async (names: string[]) => {
    const ids = [...new Set(names.filter(iconId).map(canonicalIcon))];
    const missing = ids.filter(
      (id) =>
        (catalog || /^mdi:[a-z0-9-]{1,100}$/.test(id)) &&
        (cache.get(id)?.expires ?? 0) <= Date.now(),
    );
    if (missing.length) {
      const paths = await client.request<Record<string, unknown>>(
        catalog ? "spook/editor/icons" : "spook/editor/mdi_paths",
        { names: catalog ? missing : missing.map((id) => id.slice(4)) },
      );
      for (const id of missing) {
        const drawing = paths?.[catalog ? id : id.slice(4)];
        const fixed =
          drawing && (id.startsWith("mdi:") || id.startsWith("spook:"));
        cache.set(id, {
          drawing,
          expires: fixed ? Infinity : Date.now() + (drawing ? 30_000 : 5_000),
        });
      }
    }
    const result = new Map(
      names.map((name) => [name, cache.get(canonicalIcon(name))?.drawing]),
    );
    while (cache.size > 512) cache.delete(cache.keys().next().value!);
    return result;
  };
}
