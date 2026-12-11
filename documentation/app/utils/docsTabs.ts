/**
 * The tabs under the header of the docs: one per group, in sidebar order.
 *
 * Kept apart from the navigation itself, so which tab lights up on which
 * page can be tested without a Nuxt around it.
 */

interface TabPage {
  path: string;
  canonical?: string;
}

interface TabGroup {
  title: string;
  path: string;
  children?: TabPage[];
}

export interface DocsTab {
  title: string;
  to: string;
  // The folder's path, which is what tells one group from another.
  key: string;
  active: boolean;
  // The tab links to the very page you are on, not just to its group.
  current: boolean;
}

/**
 * A tab opens its group on the first page in it. The overview of the docs
 * sits in the first group, but it is not where that group starts: it has
 * its own link in the sidebar, so the tab skips it.
 *
 * On the overview itself no tab is active: it is the map of all of them.
 * A tab is the current page only on the page it links to. Anywhere else in
 * its group it is still active, but a screen reader should not hear "current
 * page" there.
 */
export function docsTabs(
  groups: TabGroup[],
  pagePath: string,
  hub?: string,
): DocsTab[] {
  return groups.flatMap((group) => {
    const pages = (group.children ?? []).filter(
      (page) => page.canonical !== hub,
    );
    const first = pages[0];
    if (!first) {
      return [];
    }

    return [
      {
        title: group.title,
        to: first.path,
        key: group.path,
        active:
          pagePath !== hub && pages.some((page) => page.canonical === pagePath),
        current: first.canonical === pagePath,
      },
    ];
  });
}
