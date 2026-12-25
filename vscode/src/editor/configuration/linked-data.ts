import { nothingKnown, unanswered } from "../home/cache.ts";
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
        if (catalog.has(id)) return home.platforms.schema(scope, id);
        // Without the whole list, nobody knows whether the home has it.
        return unanswered.has(catalog) ? nothingKnown() : new Map();
      },
    },
    icons:
      icons && iconCatalog
        ? async (names) => {
            const catalog = await iconCatalog();
            const requested = new Set(names.map(canonicalIcon));
            const available = new Set(
              catalog.filter(({ id }) => requested.has(id)).map(({ id }) => id),
            );
            const known = names.filter((name) =>
              available.has(canonicalIcon(name)),
            );
            return known.length ? icons(known) : new Map();
          }
        : undefined,
  };
}
