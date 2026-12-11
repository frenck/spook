import { defineNuxtModule } from "@nuxt/kit";

interface Alternative {
  hreflang: string;
  href: string;
}

// The language codes @nuxtjs/sitemap takes from the links in a page, from
// `parseHtmlExtractSitemapMeta` in the module: a language and maybe a region,
// like `nl` and `pt-BR`. A script, like the `Hans` of `zh-Hans`, is a valid
// code too, but does not match, so the module drops it without a word.
const SITEMAP_TAKES = /^[a-z]{2}(?:-[A-Z]{2})?$|^x-default$/;

/** The attributes of one HTML tag, by name. */
function attributesOf(tag: string): Record<string, string> {
  return Object.fromEntries(
    [...tag.matchAll(/\s([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => [
      name!,
      value!,
    ]),
  );
}

/**
 * The other languages a page links to that the sitemap module skips, as the
 * module writes the ones it takes: the language and the path.
 */
export function skippedAlternates(html: string): Alternative[] {
  return [...html.matchAll(/<link\b[^>]*>/g)]
    .map(([tag]) => attributesOf(tag))
    .filter(
      ({ rel, hreflang, href }) =>
        rel === "alternate" &&
        hreflang &&
        href &&
        URL.canParse(href) &&
        !SITEMAP_TAKES.test(hreflang),
    )
    .map(({ hreflang, href }) => ({
      hreflang: hreflang!,
      href: new URL(href!).pathname,
    }));
}

/**
 * Every language of a page in the sitemap, Chinese too.
 *
 * The sitemap lists the other languages of a page from its `hreflang` links,
 * the ones `app.vue` writes. The module only takes codes like `nl` and
 * `pt-BR`, so `zh-Hans` went missing on every page. This adds what it skips,
 * from the same links, while the page is written.
 */
export default defineNuxtModule({
  meta: { name: "sitemap-languages" },
  setup(_options, nuxt) {
    if (nuxt.options.dev) {
      return;
    }

    nuxt.hook("nitro:init", (nitro) => {
      nitro.hooks.hook("prerender:generate", (route) => {
        if (!route.fileName?.endsWith(".html") || !route.contents) {
          return;
        }

        const skipped = skippedAlternates(route.contents);
        if (!skipped.length) {
          return;
        }

        // Before or after the module's own hook, it does not matter: the
        // module merges what is there already, lists and all.
        const page = route as typeof route & {
          _sitemap?: { _sitemap?: unknown; alternatives?: Alternative[] };
        };
        if (page._sitemap?._sitemap === false) {
          return;
        }

        page._sitemap = {
          ...page._sitemap,
          alternatives: [...(page._sitemap?.alternatives ?? []), ...skipped],
        };
      });
    });
  },
});
