import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

import { SHARE_SCREENSHOTS } from "../app/utils/shareScreenshots.ts";

const CONTENT = new URL("../content/", import.meta.url);
const SCREENSHOTS = new URL(
  "../public/images/screenshots/en/dark/",
  import.meta.url,
);

// A missing picture gives no error anywhere: the share card is made while
// the site is built, and it is only a hole in the card.
test("every share screenshot is there, in the dark", () => {
  for (const [path, screenshot] of Object.entries(SHARE_SCREENSHOTS)) {
    assert.ok(
      existsSync(new URL(`${screenshot}.webp`, SCREENSHOTS)),
      `${path}: there is no dark screenshot "${screenshot}"`,
    );
  }
});

// A page that moves takes its card along only when the map moves with it.
test("every page with a share screenshot is a page", () => {
  const paths = new Set(
    readdirSync(CONTENT, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".md"))
      .map((name) => {
        const text = readFileSync(new URL(name, CONTENT), "utf8");
        const frontMatter = text.match(/^---\n([\s\S]*?\n)---\n/)?.[1];
        return frontMatter && parse(frontMatter)?.path;
      }),
  );

  for (const path of Object.keys(SHARE_SCREENSHOTS)) {
    assert.ok(paths.has(path), `${path} is not the path of any page`);
  }
});
