import { homeURL } from "../../connection/home.ts";
import { t } from "../../i18n.ts";
import { type Draft, type EditorAPI, render } from "../drafts/draft.ts";
import { isDashboardId } from "./dashboard-path.ts";
import { savedViewPath } from "./dashboard-routes.ts";

// The URL always belongs to the home that owns the draft. Only use a view
// segment after matching it against the current saved configuration.
export async function dashboardLink(
  draft: Draft,
  text: string,
  offset: number,
  api?: EditorAPI,
  base = draft.home,
) {
  const id = draft.ref.id;
  if (draft.kind !== "dashboard" || !isDashboardId(id))
    throw new Error(t("Select a dashboard first."));
  const saved = api && render((await draft.remote(api)).config);
  const path = saved && savedViewPath(text, offset, saved, id);
  return {
    url: new URL(path ? path.slice(1) : id, homeURL(base)).href,
    view: Boolean(path),
  };
}
