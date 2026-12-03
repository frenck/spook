import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { wantsTranslation } from "../../shared/utils/translation.ts";
import { pages, retiredPosts } from "./config.ts";

// A small site of its own, so the tests do not depend on what the blog has.
const root = mkdtempSync(join(tmpdir(), "spook-pipeline-"));
const content = join(root, "content");
const output = join(root, "output");
after(() => rmSync(root, { recursive: true, force: true }));

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function post(translate?: boolean): string {
  return [
    "---",
    "title: A post",
    "description: About something.",
    "date: 2026-12-03",
    "kind: article",
    ...(translate === undefined ? [] : [`translate: ${translate}`]),
    "---",
    "",
    "Words.",
    "",
  ].join("\n");
}

write(join(content, "index.md"), "---\ntitle: Home\n---\n");
write(join(content, "data", "snippets", "example.md"), "Code.\n");
write(join(content, "01.getting-started", "01.installation.md"), post());
write(join(content, "blog", "english-only.md"), post());
write(join(content, "blog", "said-no.md"), post(false));
write(join(content, "blog", "evergreen.md"), post(true));

test("a post is translated only when it says translate: true", () => {
  assert.deepEqual(pages(content), [
    "01.getting-started/01.installation.md",
    "blog/evergreen.md",
  ]);
});

test("a docs page is translated whatever its front matter says", () => {
  // The flag means something on a post only. A docs page is always a page.
  assert.ok(pages(content).includes("01.getting-started/01.installation.md"));
});

test("only a plain true asks for a translation", () => {
  assert.equal(wantsTranslation(post(true)), true);
  assert.equal(wantsTranslation(post(false)), false);
  assert.equal(wantsTranslation(post()), false);
  assert.equal(wantsTranslation('---\ntranslate: "true"\n---\n'), false);
  assert.equal(wantsTranslation("translate: true\n"), false);
});

test("the translation of a post that stopped asking for one is retired", () => {
  write(join(output, "nl", "content", "blog", "evergreen.md"), post(true));
  write(join(output, "nl", "content", "blog", "said-no.md"), post(true));
  write(join(output, "nl", "content", "blog", "deleted.md"), post(true));
  write(
    join(output, "nl", "content", "01.getting-started", "01.installation.md"),
    post(),
  );

  assert.deepEqual(retiredPosts("nl", content, output), [
    "blog/deleted.md",
    "blog/said-no.md",
  ]);
  assert.deepEqual(retiredPosts("de", content, output), []);
});
