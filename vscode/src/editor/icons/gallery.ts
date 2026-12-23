import { countText, t } from "../../i18n.ts";
import { tooOldMessage } from "../too-old.ts";
import { mapping } from "../../protocol/values.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconBrowser } from "./icon-browser.ts";
import { iconId, type IconChoice } from "./icon-catalog.ts";
import { iconImage } from "./icon-drawings.ts";

type Action = { type: "copy" | "insert"; id: string };
type Search = {
  filters: { query: string; set: string };
  request: number;
  matches: IconChoice[];
  shown: Set<string>;
  loading: boolean;
};

export function gallery(
  home: HomeData,
  dark: boolean,
  generation: number,
  send: (message: unknown) => void,
) {
  let disposed = false;
  let revision = 0;
  let browser: ReturnType<typeof iconBrowser> | undefined;
  let current: Search | undefined;

  async function load(force: boolean) {
    if (disposed) return;
    const version = ++revision;
    current = undefined;
    browser = undefined;
    let message: string | undefined;
    if (!home.iconCatalog) {
      message = tooOldMessage("icons");
    } else {
      const icons = await home.iconCatalog(force).catch(() => undefined);
      if (disposed || version !== revision) return;
      if (!icons) message = t("Could not load icons. Refresh to try again.");
      else if (!icons.length) message = t("This home returned no icons.");
      else browser = iconBrowser(icons);
    }
    send({
      type: "reset",
      generation,
      home: String(generation),
      sets: browser?.sets ?? [],
      message,
    });
  }

  async function page(search: Search) {
    // The drawings endpoint accepts at most 64 names. Only advance once the
    // requested drawings arrive, and never publish a superseded search.
    search.loading = true;
    const offset = search.shown.size;
    const choices = search.matches.slice(offset, offset + 64);
    const drawings = choices.length
      ? await home.icons?.(choices.map(({ id }) => id)).catch(() => undefined)
      : undefined;
    if (current !== search) return;
    const items = choices.map(({ id, keywords }) => {
      search.shown.add(id);
      const image = iconImage(drawings?.get(id), dark, 48);
      return image ? { id, keywords, image } : { id, keywords };
    });
    search.loading = false;
    send({
      type: "results",
      generation,
      request: search.request,
      total: search.matches.length,
      countLabel: countText(search.matches.length, "{0} icon", "{0} icons"),
      offset,
      items,
    });
  }

  async function receive(message: unknown): Promise<Action | undefined> {
    if (!browser || !mapping(message) || message.generation !== generation)
      return;
    const { type, id, query, set, request, offset } = message;
    const fields = Object.keys(message).length;
    if (type === "copy" || type === "insert") {
      if (fields === 3 && iconId(id) && current?.shown.has(id))
        return { type, id };
      return;
    }
    if (typeof request !== "number" || !Number.isSafeInteger(request)) return;
    if (
      type === "search" &&
      fields === 5 &&
      request > (current?.request ?? -1) &&
      typeof query === "string" &&
      query.length <= 200 &&
      typeof set === "string" &&
      set.length <= 64 &&
      (!set || browser.sets.includes(set))
    ) {
      current = {
        filters: { query, set },
        request,
        matches: browser.search(query.trim(), set),
        shown: new Set(),
        loading: false,
      };
      await page(current);
    } else if (
      type === "more" &&
      fields === 4 &&
      current &&
      request === current.request &&
      !current.loading &&
      offset === current.shown.size &&
      offset < current.matches.length
    ) {
      await page(current);
    }
  }

  return {
    load,
    receive,
    filters: () => current?.filters,
    dispose() {
      disposed = true;
      browser = undefined;
      current = undefined;
    },
  };
}
