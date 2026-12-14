/**
 * The `width` and `height` of a screenshot, for its light and its dark image.
 * With them, the browser keeps the place of the picture free until it is
 * there, and the page does not jump. How big it shows is still up to the CSS.
 *
 * In the language of the page when the screenshot was made in it, unless one
 * language is asked for on purpose, the same as `screenshot`.
 *
 * Looked up while the page is rendered and kept in its payload, so a page
 * carries the sizes of its own screenshots, and the list of all of them never
 * ships to the browser.
 */
export function useScreenshotSizes(
  name: MaybeRefOrGetter<string>,
  language?: MaybeRefOrGetter<string | undefined>,
) {
  const { screenshotLanguage } = useSiteLanguage();
  const shot = computed(() => toValue(name));
  const code = computed(
    () => toValue(language) ?? screenshotLanguage(shot.value),
  );

  const { data: sizes } = useAsyncData(
    () => `screenshot-sizes:${code.value}:${shot.value}`,
    async () => {
      if (!import.meta.server) {
        return null;
      }

      const { default: all } = await import("#build/screenshot-sizes.mjs");
      return all[code.value]?.[shot.value] ?? null;
    },
  );

  return sizes;
}
