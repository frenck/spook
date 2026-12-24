import assert from "node:assert/strict";
import test from "node:test";
import { Refusal } from "../../../../src/editor/dashboards/live-preview/refusal.ts";
import { trustIn } from "../../../../src/editor/dashboards/live-preview/shown.ts";
import { applyEdits } from "../../../../src/editor/dashboards/live-preview/text-change.ts";
import { difference } from "../../../../src/editor/dashboards/live-preview/typed.ts";
import {
  draftVersions,
  type Version,
} from "../../../../src/editor/dashboards/live-preview/versions.ts";

const board = `views:
  - title: Hall
    cards:
      # Above the couch
      - type: tile
        entity: light.couch
      - type: markdown
        content: Welcome
`;

const refused = (reason: string) => (error: unknown) =>
  error instanceof Refusal && error.reason === reason;

// What the page hands back after a change on the version it shows.
function edited({ shown }: Version, edit: (cards: any[]) => void) {
  const config = structuredClone(shown.root.value) as any;
  edit(config.views[0].cards);
  return config;
}

test("typing somewhere else moves a change of the page along", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  const now = "# A new line\n" + board.replace("Welcome", "Welcome home");
  versions.typed([
    difference(board, board.replace("Welcome", "Welcome home")),
    { start: 0, end: 0, text: "# A new line\n" },
  ]);

  const config = edited(first, ([tile]) => (tile.entity = "light.lamp"));
  assert.equal(
    applyEdits(now, versions.change(first.number, config, now)),
    now.replace("light.couch", "light.lamp"),
  );
});

test("a change never goes over newer YAML of the same part", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  const now = board.replace("light.couch", "light.sofa");
  versions.typed([difference(board, now)]);
  const config = edited(first, ([tile]) => (tile.entity = "light.lamp"));
  assert.throws(
    () => versions.change(first.number, config, now),
    refused("moved_on"),
  );

  // Not even when the text is the same again, or the version is long gone.
  versions.typed([difference(now, board)]);
  versions.add(board);
  const next = board + "# more\n";
  versions.typed([difference(board, next)]);
  assert.throws(
    () => versions.change(first.number, config, next),
    refused("moved_on"),
  );
  assert.throws(() => versions.change(99, config, board), refused("moved_on"));
});

test("nothing goes into YAML that is halfway something", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  const now = board + "badges: [";
  versions.typed([difference(board, now)]);
  const config = edited(first, ([tile]) => (tile.entity = "light.lamp"));
  assert.throws(
    () => versions.change(first.number, config, now),
    refused("mistake"),
  );
});

test("undo in the preview brings back a deleted card with its comments", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  const config = edited(first, (cards) => cards.shift());
  const edits = versions.change(first.number, config, board);
  const without = applyEdits(board, edits);
  assert.doesNotMatch(without, /couch/);
  versions.typed([difference(board, without)]);
  versions.changed(first.number, board, edits, without);

  const second = versions.add(without);
  const back = versions.change(second.number, first.shown.root.value, without);
  assert.equal(applyEdits(without, back), board);

  // And redo takes it away again, just like the first time.
  versions.typed([difference(without, board)]);
  versions.changed(second.number, without, back, board);
  const third = versions.add(board);
  const again = versions.change(third.number, config, board);
  assert.equal(applyEdits(board, again), without);
});

test("typing a comment is a version with the same dashboard", () => {
  const versions = draftVersions(false);
  assert.equal(versions.add(board).repeats, false);
  assert.equal(versions.add("# Mine\n" + board).repeats, true);
  assert.equal(versions.add(board.replace("Hall", "Attic")).repeats, false);
});

test("a mistake leaves the last version as it was", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  for (const text of [board + "  - [", "", "just words", "title: No views\n"])
    assert.throws(() => versions.add(text), text);
  assert.equal(versions.latest, first);
});

test("a card and its place in the YAML find each other, also after typing", () => {
  const versions = draftVersions(false);
  const first = versions.add(board);
  const card = ["views", 0, "cards", 1];
  assert.deepEqual(versions.pathAt(first, board.indexOf("Welcome")), card);
  assert.deepEqual(versions.pathAt(first, board.indexOf("- type: mark")), card);
  assert.deepEqual(versions.pathAt(first, board.indexOf("title")), [
    "views",
    0,
  ]);

  versions.typed([{ start: 0, end: 0, text: "# One\n" }]);
  assert.equal(
    versions.placeOf(first.number, card),
    board.indexOf("type: markdown") + "# One\n".length,
  );
  assert.equal(versions.placeOf(first.number, ["views", 7]), undefined);
  assert.equal(versions.placeOf(99, card), undefined);
});

test("code and addresses wait for one yes, unless they were saved before", () => {
  const picture = `views:
  - cards:
      - type: picture
        image: https://example.com/a.png
      - type: custom:button-card
        name: "[[[ return 1 ]]]"
`;
  const versions = draftVersions(false);
  const first = versions.add(picture);
  assert.equal(first.shown.held, true);
  assert.doesNotMatch(JSON.stringify(first.shown.root.value), /example|return/);

  const saved = trustIn([picture]);
  assert.equal(versions.add(picture, saved).shown.held, false);
  const other = picture.replace("a.png", "b.png");
  assert.equal(versions.add(other, saved).shown.held, true);

  // The same address, for something else.
  const moved = picture.replace("image: https", "theme: https");
  assert.equal(versions.add(moved, saved).shown.held, true);

  versions.allow();
  assert.equal(versions.add(other).shown.held, false);
  assert.equal(versions.add(picture + "# more\n").shown.held, false);
});

test("the oldest version on the page still counts after a lot of typing", () => {
  const versions = draftVersions(false);
  let text = board;
  for (let index = 0; index < 120; index++) {
    versions.add(text);
    const next = `# ${index}\n` + text;
    versions.typed([difference(text, next)]);
    text = next;
  }
  const oldest = versions.latest!.number - 49;
  assert.equal(
    versions.placeOf(oldest, ["views", 0, "cards", 0]),
    text.indexOf("type: tile"),
  );
  assert.equal(
    versions.placeOf(oldest - 1, ["views", 0, "cards", 0]),
    undefined,
  );
});
