export interface TourChapter {
  to: string;
  title: string;
  description: string;
  screenshot: string;
}

/**
 * The parts of the tour for the Tour menu of the header, in the language
 * being read.
 *
 * Only the parts that are published: a new part shows up in the menu the
 * moment its file lands in `content/data/tour/`, and nothing links to a part
 * that is not there yet. Only what the menu shows goes into the payload, as
 * the header is on every page.
 */
export async function useTourMenu() {
  const { language, localTo } = useSiteLanguage();

  const { data } = await useAsyncData(
    () => `tour-menu-${language.value}`,
    () => queryTours(language.value),
    {
      transform: (tours) =>
        tours.map((tour) => ({
          stem: tour.stem,
          title: tour.menu.title,
          description: tour.menu.description,
          screenshot: tour.hero.screenshot,
        })),
      watch: [language],
      // The header and the footer both ask, on every page. In a language
      // not loaded yet, the second waits for the first query.
      dedupe: "defer",
    },
  );

  return computed<TourChapter[]>(() =>
    (data.value ?? []).map(({ stem, ...chapter }) => ({
      ...chapter,
      to: localTo(tourPath(stem)),
    })),
  );
}
