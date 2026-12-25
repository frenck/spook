import type { HomeData } from "../../home/home-data.ts";
import { canonicalIcon } from "../../icons/icon-catalog.ts";
import { drawingLifetime, iconGeometry } from "../../icons/icon-drawings.ts";
import { documentIcon } from "../../workspace/icons/document-icon.ts";
import { entityIcon } from "../entity-icon.ts";
import type { Leaf } from "../tree/inventory.ts";
import type { Usage } from "./usage.ts";

// Use the session's cached icon resources. Only send new drawings when a
// state change switches the icon or the drawing cache expires.
export function memberIcons(
  data: Pick<HomeData, "icons" | "domainIcon"> | undefined,
  send: (icons: (ReturnType<typeof iconGeometry> | "logo")[]) => void,
) {
  let previous: string[] = [];
  let expires = 0;
  let version = 0;
  async function update(leaves: Leaf[]) {
    if (!data?.icons || !leaves.length) return;
    const ticket = ++version;
    try {
      const names = await Promise.all(
        leaves.map(async (leaf) =>
          canonicalIcon((await entityIcon(data, leaf)) ?? "mdi:eye"),
        ),
      );
      if (
        ticket !== version ||
        (Date.now() < expires &&
          names.length === previous.length &&
          names.every((name, i) => name === previous[i]))
      )
        return;
      const shapes = await iconShapes(data, names, () => ticket === version);
      if (!shapes || ticket !== version) return;
      expires =
        Date.now() +
        names.reduce(
          (ttl, name, i) =>
            Math.min(
              ttl,
              shapes[i] === "logo"
                ? Infinity
                : drawingLifetime(name, shapes[i]),
            ),
          Infinity,
        );
      previous = names;
      send(shapes);
    } catch {
      // Keep the built-in row symbols when this home cannot supply icons.
    }
  }
  update.reset = () => {
    version++;
    previous = [];
  };
  return update;
}

async function iconShapes(
  data: Pick<HomeData, "icons">,
  names: string[],
  current: () => boolean,
) {
  if (!data.icons) return;
  const unique = [...new Set(names)].filter(
    (name) => name !== "mdi:home-assistant",
  );
  const paths = new Map<string, unknown>();
  for (let i = 0; i < unique.length; i += 64) {
    const drawings = await data.icons(unique.slice(i, i + 64));
    if (!current()) return;
    for (const [id, drawing] of drawings) paths.set(id, drawing);
  }

  return names.map((name) =>
    name === "mdi:home-assistant"
      ? ("logo" as const)
      : iconGeometry(paths.get(name)),
  );
}

export async function usageIcons(
  data: Pick<HomeData, "icons" | "entities"> & {
    dashboard: Pick<HomeData["dashboard"], "dashboards">;
  },
  items: Usage[],
  current: () => boolean,
) {
  // A list that cannot be read leaves its rows with the built-in symbols.
  const [entities, dashboards] = await Promise.all([
    items.some((item) => item.kind !== "dashboard")
      ? data.entities().catch(() => [])
      : [],
    items.some((item) => item.kind === "dashboard")
      ? data.dashboard.dashboards().catch(() => [])
      : [],
  ]);
  if (!current()) return;
  const states = new Map(entities.map((entity) => [entity.id, entity]));
  const icons = new Map(dashboards.map((board) => [board.path, board.icon]));
  return iconShapes(
    data,
    items.map(({ ref }) => {
      const entity = states.get(ref.id);
      return canonicalIcon(
        documentIcon(
          ref.kind,
          entity?.state,
          ref.kind === "dashboard" ? icons.get("/" + ref.id) : entity?.icon,
        ),
      );
    }),
    current,
  );
}
