/**
 * Turns a GitHub release into the draft of a release post for the blog.
 *
 *   node scripts/release-post.ts <release.json>
 *
 * `<release.json>` is a release as the GitHub API hands it out, like
 * `gh api repos/frenck/spook/releases/tags/v5.12.0`. When the release gets a
 * post, the post is written to `content/blog/` and its path, from the root of
 * the repository, is printed. When it does not, nothing is printed, and the
 * reason goes to stderr.
 *
 * The post is a draft, on purpose. It carries what the release already says:
 * the hand-written intro, the new features and the breaking changes. Why the
 * release matters is for Frenck to write, in the spot marked for it. No model
 * in this loop: a generated summary of a generated list adds nothing.
 *
 * Which releases get a post: majors and minors. A patch release only when its
 * notes have a line with just `<!-- blog -->`. Prereleases and drafts never.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOSITORY_ROOT = join(HERE, "..", "..");
const BLOG = join(HERE, "..", "content", "blog");
const RELEASE_DRAFTER = join(REPOSITORY_ROOT, ".github", "release-drafter.yml");

const GITHUB = "https://github.com";
const REPOSITORY = `${GITHUB}/frenck/spook`;

// The line in the release notes that asks for a post on a patch release.
const MARKER = "<!-- blog -->";

// The sections of the release notes the post keeps, in the order it shows
// them, by their title without the emoji. Everything else is one link away,
// on GitHub.
const KEPT_SECTIONS = ["Breaking changes", "New features"];

/** A release, with the fields of the GitHub API this script reads. */
export interface Release {
  tag_name: string;
  html_url: string;
  published_at: string | null;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
}

interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** What to do with a release: write a post, or why not. */
export type Decision =
  { post: true; slug: string } | { post: false; reason: string };

/** The version in a tag like `v5.12.0`, or nothing for any other tag. */
export function parseVersion(tag: string): Version | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) {
    return undefined;
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * Where the post lives: `spook-5-12` for 5.12.0, `spook-6-0` for 6.0.0. A
 * patch release asked for with the marker gets its own, `spook-5-11-1`, so it
 * never collides with the post of its minor.
 */
export function postSlug(version: Version): string {
  const parts = [version.major, version.minor];
  if (version.patch > 0) {
    parts.push(version.patch);
  }

  return `spook-${parts.join("-")}`;
}

/** Whether the release notes ask for a post with the marker line. */
function asksForPost(body: string): boolean {
  return body.split(/\r?\n/).some((line) => line.trim() === MARKER);
}

/** Whether this release gets a post, and under which slug. */
export function decide(release: Release, blog: string = BLOG): Decision {
  if (release.draft || release.prerelease) {
    return { post: false, reason: "a draft or a prerelease gets no post" };
  }

  const version = parseVersion(release.tag_name);
  if (!version) {
    return { post: false, reason: `${release.tag_name} is not a version` };
  }

  if (version.patch > 0 && !asksForPost(release.body ?? "")) {
    return {
      post: false,
      reason: `${release.tag_name} is a patch release, without ${MARKER}`,
    };
  }

  // A post that exists is Frenck's. Whatever he changed in it stays.
  const slug = postSlug(version);
  if (existsSync(join(blog, `${slug}.md`))) {
    return { post: false, reason: `${slug}.md already exists` };
  }

  return { post: true, slug };
}

/**
 * The titles of the sections Release Drafter writes, read from its config.
 * Read, not copied: a section renamed there is still found here.
 */
export function sectionTitles(config: string): string[] {
  const titles = [...config.matchAll(/^\s*- title: "(.+)"\s*$/gm)].map(
    (match) => match[1]!,
  );
  if (titles.length === 0) {
    throw new Error("No section titles found in release-drafter.yml");
  }

  return titles;
}

/**
 * Links the mentions of people and pull requests. GitHub does that by itself
 * in release notes, the website does not. Code is left alone, in blocks and
 * inline: `npm install @scope/tool` or `color: #123456` is no reference.
 */
export function linkReferences(markdown: string): string {
  return markdown
    .split(/(^```[\s\S]*?^```|`[^`\n]+`)/m)
    .map((part, index) => {
      // The odd parts are the code the split kept.
      if (index % 2 === 1) {
        return part;
      }

      return (
        part
          // @frenck, but not an email address, a link that is one already
          // like @[renovate[bot]](...), or something in backticks.
          .replace(
            /(^|[^\w`/[@])@([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})(?![\w[-])/gm,
            `$1[@$2](${GITHUB}/$2)`,
          )
          // #2078, and the (#2078) Release Drafter puts after every item.
          .replace(/(^|[\s(])#(\d+)\b/gm, `$1[#$2](${REPOSITORY}/pull/$2)`)
      );
    })
    .join("");
}

/**
 * The hand-written part of the release notes: everything above the first
 * section of Release Drafter, without what belongs on GitHub only. The same
 * things `forThisPage` in `server/api/releases.get.ts` strips for What's new,
 * and the sign-off too: on the blog, Frenck's part comes after this.
 */
export function intro(body: string, titles: string[]): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const firstSection = lines.findIndex((line) => isSection(line, titles));
  const above = firstSection === -1 ? lines : lines.slice(0, firstSection);

  return (
    above
      .join("\n")
      .replace(/^Enjoying Spook\?.*$/m, "")
      .replace(/^#\s*(?:👻\s*)+$/gm, "")
      .replace(/^\s*<!-- blog -->\s*$/gm, "")
      .replace(/^\.\.\/Frenck\s*$/gm, "")
      // The signature: the row of social icons, and the newsletter lines.
      .replace(/^<p>\s*<a [\s\S]*?<\/p>\s*$/gm, "")
      .replace(/^Blogging my personal ramblings.*$/gm, "")
      .replace(/^Or subscribe to my .*newsletter.*$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/** Whether a line is the heading of one of Release Drafter's sections. */
function isSection(line: string, titles: string[]): boolean {
  const heading = /^#{1,3} (.+?)\s*$/.exec(line);

  return heading !== null && titles.includes(heading[1]!);
}

/**
 * The items of one section of the release notes, or nothing when the
 * release has none of it. A section ends at the next heading.
 */
export function section(body: string, title: string): string | undefined {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) =>
    new RegExp(`^#{1,3} ${escapeRegExp(title)}\\s*$`).test(line),
  );
  if (start === -1) {
    return undefined;
  }

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6} /.test(line));
  const items = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();

  return items === "" ? undefined : items;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A section title without the emoji Release Drafter puts in front. */
function plainTitle(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "");
}

/** The post, front matter and all. */
export function releasePost(release: Release, titles: string[]): string {
  const version = parseVersion(release.tag_name);
  if (!version) {
    throw new Error(`${release.tag_name} is not a version`);
  }

  // Spook 6 for a major, Spook 5.12 for a minor, the full number otherwise.
  const name =
    version.patch > 0
      ? `${version.major}.${version.minor}.${version.patch}`
      : version.minor > 0
        ? `${version.major}.${version.minor}`
        : `${version.major}`;
  const title = `Spook ${name}`;
  const date = (release.published_at ?? new Date().toISOString()).slice(0, 10);
  const body = release.body ?? "";

  const frontMatter = [
    "---",
    `title: ${JSON.stringify(title)}`,
    // A placeholder, but a valid one: the post builds before Frenck got to it.
    `description: ${JSON.stringify(`What is new in ${title}.`)}`,
    `date: ${date}`,
    "kind: release",
    "tags:",
    "  - release",
    // Release posts go stale in weeks. Not worth a translation.
    "translate: false",
    "---",
  ].join("\n");

  const parts = [frontMatter];

  const hello = intro(body, titles);
  if (hello) {
    parts.push(linkReferences(hello));
  }

  parts.push("<!-- Frenck: why this release matters -->");

  for (const kept of KEPT_SECTIONS) {
    const heading = titles.find((title) => plainTitle(title) === kept);
    const items = heading ? section(body, heading) : undefined;
    if (items) {
      parts.push(`## ${kept}`, linkReferences(items));
    }
  }

  parts.push(
    `Bug fixes, enhancements and dependency updates are in the [release notes of ${title} on GitHub](${release.html_url}).`,
  );

  return `${parts.join("\n\n")}\n`;
}

/**
 * Writes the post of a release, when it gets one. Returns where it went, or
 * nothing with the reason why not.
 */
export function writePost(
  release: Release,
  titles: string[],
  blog: string = BLOG,
): { path: string } | { reason: string } {
  const decision = decide(release, blog);
  if (!decision.post) {
    return { reason: decision.reason };
  }

  const path = join(blog, `${decision.slug}.md`);
  mkdirSync(blog, { recursive: true });
  writeFileSync(path, releasePost(release, titles));

  return { path };
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scripts/release-post.ts <release.json>");
    process.exit(2);
  }

  const release = JSON.parse(readFileSync(file, "utf8")) as Release;
  const titles = sectionTitles(readFileSync(RELEASE_DRAFTER, "utf8"));
  const result = writePost(release, titles);

  if ("reason" in result) {
    console.error(`No post: ${result.reason}.`);
  } else {
    console.log(relative(REPOSITORY_ROOT, result.path));
  }
}
