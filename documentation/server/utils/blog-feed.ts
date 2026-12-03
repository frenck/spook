/**
 * The feeds of the blog, RSS and Atom, from the same list of posts.
 *
 * Built once while the site is built and saved as static files, like the
 * rest of the site. A feed carries the title, the summary and the link of
 * each post, not the whole post: the posts use the components of the site,
 * and a feed reader would show those as loose syntax.
 */

import type { H3Event } from "h3";
import { Feed } from "feed";
import { queryCollection } from "@nuxt/content/server";
import { siteUrl } from "../../shared/utils/site";

const FRENCK = { name: "Franck Nijhof", link: "https://frenck.dev" };

// RSS wants an email address in the author of a post, and Atom is fine with
// a name. No address gets published here, so the RSS feed goes without.
export async function blogFeed(
  event: H3Event,
  { withAuthors }: { withAuthors: boolean },
): Promise<Feed> {
  const posts = await queryCollection(event, "blog")
    .order("date", "DESC")
    .all();

  // The feed changed when its newest post did. An empty feed has nothing to
  // go by, so it says the time it was built.
  const changed = posts
    .map((post) => new Date(post.updated ?? post.date))
    .sort((one, other) => other.getTime() - one.getTime());

  const feed = new Feed({
    id: siteUrl("/blog"),
    title: "Spook blog",
    description:
      "News about Spook, the scary powerful toolbox for Home Assistant: releases, announcements and the longer stories behind it.",
    link: siteUrl("/blog"),
    language: "en",
    image: siteUrl("/images/spook-ghost.png"),
    favicon: siteUrl("/favicon.ico"),
    copyright: "Franck Nijhof",
    updated: changed[0] ?? new Date(),
    generator: false,
    author: FRENCK,
    feedLinks: {
      rss: siteUrl("/blog/feed.xml"),
      atom: siteUrl("/blog/atom.xml"),
    },
  });

  for (const post of posts) {
    const url = siteUrl(post.path);
    const image = post.image?.startsWith("/")
      ? siteUrl(post.image)
      : post.image;

    feed.addItem({
      id: url,
      link: url,
      title: post.title,
      description: post.description,
      date: new Date(post.updated ?? post.date),
      published: new Date(post.date),
      // RSS reads the name of a category, Atom its term.
      category: post.tags.map((tag) => ({ name: tag, term: tag })),
      ...(image && { image }),
      // Only Frenck writes here for now; anybody else goes by name.
      ...(withAuthors && {
        author: post.authors.map((author) =>
          author === "frenck" ? FRENCK : { name: author },
        ),
      }),
    });
  }

  return feed;
}
