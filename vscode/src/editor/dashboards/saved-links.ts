import type { Remote } from "../../connection/session.ts";
import { can } from "../../protocol/capabilities.ts";
import { savedFiles, type SearchFile } from "../search/home-search.ts";
import { dashboardIndex } from "./dashboard-routes.ts";

// Search only a literal dashboard or view path, without query or fragment.
const route = /^\/[a-z0-9_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)?$/u;

export async function savedLinks(
  remote: Remote,
  path: string,
  current: () => boolean,
): Promise<{ files: SearchFile[]; truncated: boolean }> {
  if (
    !current() ||
    !can(remote, "editor.search") ||
    [...path].length > 200 ||
    !route.test(path) ||
    path.endsWith("/hass-unused-entities")
  )
    return { files: [], truncated: false };

  try {
    // savedFiles checks unique identities and matching dashboard keys before
    // we interpret any result. Text matches alone may be titles or payloads.
    // A copied view URL can percent-encode any letter in its final segment.
    const slash = path.indexOf("/", 1);
    const saved = await savedFiles(
      remote,
      slash < 0 ? path : path.slice(0, slash + 1),
    );
    if (!current()) return { files: [], truncated: false };
    const files = saved.files.filter(
      ({ ref, text }) =>
        ref.kind === "dashboard" &&
        dashboardIndex(text, ref.id)?.links.some((link) => link.path === path),
    );
    return { files, truncated: saved.truncated };
  } catch {
    // Keep references from open editors available when the search fails.
    return { files: [], truncated: current() };
  }
}
