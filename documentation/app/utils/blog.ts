/**
 * Small pieces the blog pages share.
 *
 * Dates come out of Nuxt Content as text or as a date, depending on where
 * they are read. Everything that leaves the site (structured data, the
 * sitemap, the share card) gets them in one form: ISO 8601.
 */
export function isoDate(value: string | Date): string {
  return new Date(value).toISOString();
}

/** A picture of a post, written out in full for search engines. */
export function absoluteImage(image?: string): string | undefined {
  if (!image) {
    return undefined;
  }

  return image.startsWith("/") ? siteUrl(image) : image;
}
