import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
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
export function iconGeometry(drawing: unknown) {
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
  return { path, secondaryPath, viewBox: box.join(" ") };
}
export function iconImage(drawing: unknown, dark: boolean, size = 16) {
  const shape = iconGeometry(drawing);
  if (!shape) return;
  const { path, secondaryPath, viewBox } = shape;
  const secondary = secondaryPath
    ? `<path opacity=".3" d="${secondaryPath}"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}" fill="${dark ? "#c8c8c8" : "#505050"}">${secondary}<path d="${path}"/></svg>`;
  return "data:image/svg+xml;base64," + btoa(svg);
}

export function drawingLifetime(id: string, drawing: unknown) {
  if (!drawing) return 5_000;
  return id.startsWith("mdi:") || id.startsWith("spook:") ? Infinity : 30_000;
}

export function iconPaths(
  client: Pick<EditorClient, "request">,
  catalog: boolean,
) {
  const cache = new Map<string, { drawing: unknown; expires: number }>();
  const pending = new Map<string, Promise<Record<string, unknown>>>();
  const key = (id: string) => (catalog ? id : id.slice(4));

  async function fetchBatch(missing: string[]) {
    const paths = await client.request<Record<string, unknown>>(
      catalog ? "spook/editor/icons" : "spook/editor/mdi_paths",
      { names: missing.map(key) },
    );
    for (const id of missing) {
      const drawing = paths?.[key(id)];
      cache.set(id, {
        drawing,
        expires: Date.now() + drawingLifetime(id, drawing),
      });
    }
    while (cache.size > 512) {
      const [oldest] = cache.keys();
      cache.delete(oldest);
    }
    return paths;
  }

  return async (names: string[]) => {
    const ids = [...new Set(names.filter(iconId).map(canonicalIcon))];
    const missing = ids.filter(
      (id) =>
        (catalog || /^mdi:[a-z0-9-]{1,100}$/.test(id)) &&
        (cache.get(id)?.expires ?? 0) <= Date.now() &&
        !pending.has(id),
    );
    for (let offset = 0; offset < missing.length; offset += 64) {
      const batch = missing.slice(offset, offset + 64);
      const request = fetchBatch(batch).finally(() => {
        for (const id of batch) pending.delete(id);
      });
      for (const id of batch) pending.set(id, request);
    }
    const drawings = await Promise.all(
      names.map(async (name) => {
        const id = canonicalIcon(name);
        const request = pending.get(id);
        const drawing = request
          ? (await request)?.[key(id)]
          : cache.get(id)?.drawing;
        return [name, drawing] as const;
      }),
    );
    return new Map(drawings);
  };
}
