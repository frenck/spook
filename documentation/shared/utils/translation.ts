import { parse } from "yaml";

/**
 * Whether a post of the blog asks to be translated: `translate: true` in its
 * front matter, a real boolean.
 *
 * Most posts are news that goes stale in weeks, and a translation of one
 * adds pages, not readers. So a post is English unless it says otherwise.
 * The pipeline and the site both ask this, and must agree on the answer.
 */
export function wantsTranslation(text: string): boolean {
  const frontMatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
  if (frontMatter === undefined) {
    return false;
  }

  const data = parse(frontMatter) as { translate?: unknown } | null;
  return data?.translate === true;
}
