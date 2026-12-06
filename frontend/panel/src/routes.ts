/** Keep bookmarks to the original panel pages working after regrouping them. */
import type { RouteRecordRaw } from "vue-router";
import { routes as pages } from "vue-router/auto-routes";

const moved: Record<string, string> = {
  "/timeline": "/home/timeline",
  "/repairs": "/repairs/findings",
  "/rules": "/repairs/checks",
  "/things": "/repairs/things",
  "/icons": "/tools/icons",
  "/sessions": "/tools/sessions",
};

export const routes: RouteRecordRaw[] = pages.flatMap(
  (page): RouteRecordRaw[] => {
    const path = moved[page.path];
    if (!path) {
      return [page];
    }

    return [
      { ...page, path },
      { path: page.path, redirect: { path } },
    ];
  },
);
