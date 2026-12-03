import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  decide,
  intro,
  linkReferences,
  releasePost,
  section,
  sectionTitles,
  writePost,
} from "../scripts/release-post.ts";
import type { Release } from "../scripts/release-post.ts";

// The notes of 5.12.0 as GitHub has them, with the long lists cut short.
const notes = readFileSync(
  new URL("fixtures/release-v5.12.0.txt", import.meta.url),
  "utf8",
);
const titles = sectionTitles(
  readFileSync(
    new URL("../../.github/release-drafter.yml", import.meta.url),
    "utf8",
  ),
);

// An empty blog, so no post exists yet.
const blog = mkdtempSync(join(tmpdir(), "release-post-"));
after(() => rmSync(blog, { recursive: true, force: true }));

function release(tag: string, extra: Partial<Release> = {}): Release {
  return {
    tag_name: tag,
    html_url: `https://github.com/frenck/spook/releases/tag/${tag}`,
    published_at: "2026-11-26T16:39:45Z",
    body: notes,
    ...extra,
  };
}

test("the section titles come from the Release Drafter config", () => {
  assert.ok(titles.includes("✨ New features"));
  assert.ok(titles.includes("🚨 Breaking changes"));
  assert.ok(titles.includes("⬆️ Dependency updates"));
});

test("the intro is the hand-written part, without what belongs on GitHub", () => {
  const text = intro(notes, titles);

  assert.match(text, /^\*\*Spook got a lot faster\.\*\* 🏎️/);
  assert.match(text, /Milan Šalka and the other translators on Weblate\. 🫶$/);
  assert.doesNotMatch(text, /Enjoying Spook\?/);
  assert.doesNotMatch(text, /👻👻/);
  assert.doesNotMatch(text, /\.\.\/Frenck/);
  assert.doesNotMatch(text, /linkedin|Blogging|newsletter/);
  assert.doesNotMatch(text, /New features|Bug fixes/);
});

test("a section is its items, up to the next heading", () => {
  assert.equal(
    section(notes, "✨ New features"),
    [
      "- Make a repair when a file is served from the `www` folder that likely unintentional @DCSBL (#2078)",
      "- A new website for Spook, in nine languages @frenck (#2130)",
    ].join("\n"),
  );
  assert.equal(section(notes, "🚨 Breaking changes"), undefined);
});

test("people and pull requests become links, code stays as it is", () => {
  assert.equal(
    linkReferences("- Fix it @Komzpa (#2074)"),
    "- Fix it [@Komzpa](https://github.com/Komzpa) ([#2074](https://github.com/frenck/spook/pull/2074))",
  );
  assert.equal(
    linkReferences("Mail frenck@example.com, `@home`"),
    "Mail frenck@example.com, `@home`",
  );
  assert.equal(
    linkReferences("@[renovate[bot]](https://github.com/apps/renovate)"),
    "@[renovate[bot]](https://github.com/apps/renovate)",
  );
  assert.equal(
    linkReferences("Run `npm install @example/tool` with `color: #123456`"),
    "Run `npm install @example/tool` with `color: #123456`",
  );
  assert.equal(
    linkReferences("`code` then @frenck"),
    "`code` then [@frenck](https://github.com/frenck)",
  );
  assert.equal(
    linkReferences("```yaml\n# @not-a-person #12\n```"),
    "```yaml\n# @not-a-person #12\n```",
  );
});

test("the post keeps the intro, new features and breaking changes only", () => {
  const breaking = notes.replace(
    "## ✨ New features",
    "## 🚨 Breaking changes\n\n- Drop the old thing @frenck (#2200)\n\n## ✨ New features",
  );
  const post = releasePost(release("v5.12.0", { body: breaking }), titles);

  assert.match(post, /^---\ntitle: "Spook 5\.12"\n/);
  assert.match(post, /\ndate: 2026-11-26\n/);
  assert.match(post, /\nkind: release\n/);
  assert.match(post, /\ntags:\n {2}- release\n/);
  assert.match(post, /\ntranslate: false\n/);
  assert.match(post, /\ndescription: ".+"\n/);

  assert.match(post, /\*\*Spook got a lot faster\.\*\*/);
  assert.match(post, /<!-- Frenck: why this release matters -->/);
  assert.match(post, /## Breaking changes\n\n- Drop the old thing/);
  assert.match(post, /## New features\n\n- Make a repair/);
  assert.ok(post.indexOf("## Breaking changes") < post.indexOf("## New"));

  assert.doesNotMatch(post, /Bug fixes\n|Enhancements\n|Dependency updates\n/);
  assert.doesNotMatch(post, /TemperatureDeltaConverter|zizmor/);
  assert.match(
    post,
    /\[release notes of Spook 5\.12 on GitHub\]\(https:\/\/github\.com\/frenck\/spook\/releases\/tag\/v5\.12\.0\)\.\n$/,
  );
});

test("a major is Spook 6, at spook-6-0", () => {
  assert.deepEqual(decide(release("v6.0.0"), blog), {
    post: true,
    slug: "spook-6-0",
  });
  assert.match(releasePost(release("v6.0.0"), titles), /title: "Spook 6"/);
});

test("a minor gets a post", () => {
  assert.deepEqual(decide(release("v5.12.0"), blog), {
    post: true,
    slug: "spook-5-12",
  });
});

test("a patch release gets no post", () => {
  const decision = decide(release("v5.11.1"), blog);

  assert.equal(decision.post, false);
});

test("the marker asks for a post on a patch release, and is left out", () => {
  const marked = release("v5.11.1", { body: `<!-- blog -->\n${notes}` });

  assert.deepEqual(decide(marked, blog), { post: true, slug: "spook-5-11-1" });
  assert.doesNotMatch(releasePost(marked, titles), /<!-- blog -->/);
});

test("a prerelease or a draft gets no post", () => {
  assert.equal(
    decide(release("v6.0.0", { prerelease: true }), blog).post,
    false,
  );
  assert.equal(decide(release("v6.0.0", { draft: true }), blog).post, false);
});

test("a tag that is no version gets no post", () => {
  assert.equal(decide(release("nightly"), blog).post, false);
});

test("a post that exists is left alone", () => {
  const existing = join(blog, "spook-5-10.md");
  writeFileSync(existing, "Frenck's words\n");

  assert.deepEqual(writePost(release("v5.10.0"), titles, blog), {
    reason: "spook-5-10.md already exists",
  });
  assert.equal(readFileSync(existing, "utf8"), "Frenck's words\n");
});

test("a new post is written to the blog", () => {
  const result = writePost(release("v5.9.0"), titles, blog);

  assert.deepEqual(result, { path: join(blog, "spook-5-9.md") });
  assert.match(
    readFileSync(join(blog, "spook-5-9.md"), "utf8"),
    /title: "Spook 5\.9"/,
  );
});
