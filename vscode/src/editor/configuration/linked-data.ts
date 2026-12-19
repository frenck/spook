import type { HomeData } from "../home/home-data.ts";
import { canonicalIcon } from "../icons/icon-catalog.ts";

// Local YAML can contain arbitrary strings. Only request details for IDs
// advertised by this home, even when a scalar looks like a valid identifier.
export function linkedData(home: HomeData): HomeData {
  const { icons, iconCatalog } = home;
  return {
    ...home,
    async schema(id) {
      const { actions } = await home.actions();
      const action = actions.find((action) => action.id === id);
      return action ? home.schema(action.id) : new Map();
    },
    platforms: {
      ...home.platforms,
      async schema(scope, id) {
        const catalog = await home.platforms.catalog(scope);
        return catalog.has(id) ? home.platforms.schema(scope, id) : new Map();
      },
    },
    icons:
      icons && iconCatalog
        ? async (names) => {
            const catalog = await iconCatalog();
            const known = names.filter((name) =>
              catalog.some((icon) => icon.id === canonicalIcon(name)),
            );
            return known.length ? icons(known) : new Map();
          }
        : undefined,
  };
}
