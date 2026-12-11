/**
 * The filter of the theme gallery, shared by `::theme-filter` and every
 * `:::theme-card` under it: the cards are separate components in the
 * Markdown, so they read the filter from here instead of from a prop.
 *
 * Always everything on the server: the gallery is built ahead, without an
 * address bar, so the page without script shows every theme. The filter
 * reads the address once it runs in the browser.
 */
export function useThemeFilter() {
  return useState<ThemeFilter>("theme-filter", () => ({
    ...NO_THEME_FILTER,
  }));
}
