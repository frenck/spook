import type { Remote } from "../../../connection/session.ts";
import { countText, t } from "../../../i18n.ts";
import type { HomeData } from "../../home/home-data.ts";
import { scriptAction } from "../../scripts/identities.ts";
import { usageIcons } from "./member-icons.ts";
import { type Usage, usedIn } from "./usage.ts";

// The search for what uses the entity or device of one page. The page gets
// names only. What it selects comes back as a place in the last answer.
export function usageSearch(
  id: string,
  device: boolean,
  page: {
    data: () => HomeData | undefined;
    visible: () => boolean;
    post: (message: object) => void;
  },
) {
  let version = 0;
  let searching = false;
  let found: { matches: Usage[]; version: number; message: object } | undefined;

  function show() {
    page.post(found?.message ?? { usage: [], unavailable: true });
  }

  async function search(remote: Remote) {
    const own = ++version;
    const current = () => page.visible() && own === version;
    found = undefined;
    searching = true;
    try {
      const action = await scriptAction(page.data(), id);
      if (!current()) return;
      const result = await usedIn(remote, id, device, action);
      if (!current()) return;

      searching = false;
      const matches = result.items;
      found = {
        matches,
        version: own,
        message: {
          usage: matches.map(({ label, kind }) => ({ label, kind: t(kind) })),
          truncated: result.truncated,
          mentions: result.mentions
            ? countText(
                result.mentions,
                "{0} more item mentions it in a place Spook cannot judge.",
                "{0} more items mention it in a place Spook cannot judge.",
              )
            : "",
          version: own,
        },
      };
      show();

      const data = page.data();
      if (!data || !matches.length) return;
      const shapes = await usageIcons(data, matches, current).catch(
        () => undefined,
      );
      if (shapes && current()) page.post({ usageIcons: shapes, version: own });
    } catch {
      if (!current()) return;
      searching = false;
      show();
    }
  }

  return {
    search,
    show,

    // An answer that is still on its way comes too late.
    cancel() {
      version++;
    },

    forget() {
      found = undefined;
    },

    searching: () => searching,
    // Nothing to show, because it was cut off or never asked.
    incomplete: () => searching || !found,

    // The page may still show the answer from before.
    item(index: unknown, shown: unknown) {
      if (typeof index === "number" && shown === found?.version)
        return found?.matches[index];
    },
  };
}
