/** Keep bookmarks to the original panel pages working after regrouping them. */
import type { RouteRecordRaw } from "vue-router";
import { routes as pages } from "vue-router/auto-routes";
import { VIEW } from "./findings";

const moved: Record<string, string> = {
  "/timeline": "/home/timeline",
  "/repairs": "/repairs/findings",
  "/rules": "/repairs/checks",
  "/icons": "/tools/icons",
  "/sessions": "/tools/sessions",
};

// Things was a page of its own, first at the top, then under Repairs. Now
// it is a view of Findings: By room.
const byRoom: RouteRecordRaw["redirect"] = (to) => ({
  path: "/repairs/findings",
  query: { ...to.query, [VIEW]: "room" },
});

export const routes: RouteRecordRaw[] = [
  ...pages.flatMap((page): RouteRecordRaw[] => {
    const path = moved[page.path];
    if (!path) {
      return [page];
    }

    return [
      { ...page, path },
      { path: page.path, redirect: { path } },
    ];
  }),
  { path: "/things", redirect: byRoom },
  { path: "/repairs/things", redirect: byRoom },
];
