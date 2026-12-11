import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { lastChanged, parseGitLog } from "../modules/page-dates.ts";

test("the newest commit that touched a file is its date", () => {
  const output = [
    "",
    "2026-11-20T10:00:00+01:00\n\nM\tguides/one.md\nA\tguides/two.md\n",
    "2026-10-01T09:00:00+02:00\n\nA\tguides/one.md\nA\tthree.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "guides/one.md": "2026-11-20T10:00:00+01:00",
    "guides/two.md": "2026-11-20T10:00:00+01:00",
    "three.md": "2026-10-01T09:00:00+02:00",
  });
});

test("a file that only moved keeps the date of its last change", () => {
  const output = [
    "",
    "2026-12-11T10:00:00+01:00\n\nR100\tguides/one.md\tstart/one.md\n",
    "2026-12-01T10:00:00+01:00\n\nR100\told/one.md\tguides/one.md\n",
    "2026-11-20T10:00:00+01:00\n\nM\told/one.md\n",
    "2026-10-01T09:00:00+02:00\n\nA\told/one.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "start/one.md": "2026-11-20T10:00:00+01:00",
  });
});

test("files that move up one place in the same commit keep their own dates", () => {
  const output = [
    "",
    "2026-12-11T10:00:00+01:00\n\nR100\t02.md\t01.md\nR100\t03.md\t02.md\n",
    "2026-11-20T10:00:00+01:00\n\nM\t02.md\n",
    "2026-11-10T10:00:00+01:00\n\nM\t03.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "01.md": "2026-11-20T10:00:00+01:00",
    "02.md": "2026-11-10T10:00:00+01:00",
  });
});

test("a file moved to a path another file used before keeps its own date", () => {
  const output = [
    "",
    "2026-12-11T10:00:00+01:00\n\nR100\tguides/new.md\tstart/one.md\n",
    "2026-11-20T10:00:00+01:00\n\nD\tstart/one.md\n",
    "2026-11-15T10:00:00+01:00\n\nM\tstart/one.md\n",
    "2026-11-10T10:00:00+01:00\n\nM\tguides/new.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "start/one.md": "2026-11-10T10:00:00+01:00",
  });
});

test("a file moved twice, through a path another file used before, keeps its own date", () => {
  const output = [
    "",
    "2026-12-11T10:00:00+01:00\n\nR100\tmiddle.md\tfinal.md\n",
    "2026-12-10T10:00:00+01:00\n\nR100\tsource.md\tmiddle.md\n",
    "2026-12-09T10:00:00+01:00\n\nD\tmiddle.md\n",
    "2026-12-08T10:00:00+01:00\n\nM\tsource.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "final.md": "2026-12-08T10:00:00+01:00",
  });
});

test("a move with edits in it is a change", () => {
  const output = [
    "",
    "2026-12-11T10:00:00+01:00\n\nR087\tguides/one.md\tstart/one.md\n",
    "2026-11-20T10:00:00+01:00\n\nM\tguides/one.md\n",
  ].join("\0");

  assert.deepEqual(parseGitLog(output), {
    "start/one.md": "2026-12-11T10:00:00+01:00",
  });
});

test("no history, no dates", () => {
  assert.deepEqual(parseGitLog(""), {});
});

// A real repository: commits on different days, a file that only moved, one
// that moved with an edit, and a file that was never committed.
const repository = mkdtempSync(join(tmpdir(), "page-dates-"));
after(() => rmSync(repository, { recursive: true, force: true }));

function gitEnvironment(date: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
}

function commit(file: string, date: string, text = date): void {
  const env = gitEnvironment(date);
  writeFileSync(join(repository, file), text);
  execFileSync("git", ["add", file], { cwd: repository, env });
  execFileSync("git", ["commit", "--quiet", "--no-gpg-sign", "-m", file], {
    cwd: repository,
    env,
  });
}

// Moved with `git mv`, and committed on `date`. With `text`, the file is
// edited in the same commit.
function move(from: string, to: string, date: string, text?: string): void {
  const env = gitEnvironment(date);
  execFileSync("git", ["mv", from, to], { cwd: repository, env });
  if (text !== undefined) {
    writeFileSync(join(repository, to), text);
    execFileSync("git", ["add", to], { cwd: repository, env });
  }
  execFileSync("git", ["commit", "--quiet", "--no-gpg-sign", "-m", to], {
    cwd: repository,
    env,
  });
}

// Long enough that a small edit still reads as the same file to Git.
const page = (last: string) =>
  `${Array.from({ length: 20 }, (_, line) => `Line ${line} of the page.`).join("\n")}\n${last}\n`;

execFileSync("git", ["init", "--quiet"], { cwd: repository });
mkdirSync(join(repository, "content", "guides"), { recursive: true });
commit("content/guides/old.md", "2026-01-02T03:04:05+00:00");
commit("content/new.md", "2026-11-24T12:00:00+00:00");
commit("content/guides/moved.md", "2026-03-04T05:06:07+00:00", page("one"));
move(
  "content/guides/moved.md",
  "content/moved.md",
  "2026-12-01T00:00:00+00:00",
);
commit("content/guides/edited.md", "2026-04-05T06:07:08+00:00", page("one"));
move(
  "content/guides/edited.md",
  "content/edited.md",
  "2026-12-02T00:00:00+00:00",
  page("two"),
);
writeFileSync(join(repository, "content", "draft.md"), "not committed");

// The moment, not how git spells it: one git writes +00:00, a newer one Z.
function moments(dates: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dates).map(([file, date]) => [
      file,
      new Date(date).toISOString(),
    ]),
  );
}

test("pages get the date of their last commit, by their path in the folder", () => {
  assert.deepEqual(moments(lastChanged(join(repository, "content"))), {
    "guides/old.md": "2026-01-02T03:04:05.000Z",
    "new.md": "2026-11-24T12:00:00.000Z",
    "moved.md": "2026-03-04T05:06:07.000Z",
    "edited.md": "2026-12-02T00:00:00.000Z",
  });
});

test("a shallow clone gives no dates, rather than one date for everything", () => {
  const clone = join(
    repository,
    "..",
    `${repository.split("/").pop()}-shallow`,
  );
  execFileSync("git", [
    "clone",
    "--quiet",
    "--depth",
    "1",
    `file://${repository}`,
    clone,
  ]);

  try {
    assert.deepEqual(lastChanged(join(clone, "content")), {});
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
});

test("outside a Git checkout, no dates", () => {
  const outside = mkdtempSync(join(tmpdir(), "page-dates-outside-"));

  try {
    assert.deepEqual(lastChanged(outside), {});
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});
