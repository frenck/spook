import assert from "node:assert/strict";
import test from "node:test";

import {
  Draft,
  entityReference,
  render,
} from "../../../src/editor/drafts/draft.ts";
import {
  type RoundTripChoice,
  roundTripGuard,
} from "../../../src/editor/roundtrip/guard.ts";
import type { RoundTripReview } from "../../../src/editor/roundtrip/review.ts";

const config = { alias: "Hall", actions: [{ action: "light.turn_on" }] };

function draft(key = "1") {
  return new Draft("https://one.example/", entityReference("automation.hall"), {
    key,
    revision: "A",
    ownership: "managed",
    config,
  });
}

function fixture(choices: RoundTripChoice[]) {
  const values = new Map<string, unknown>();
  const asked: RoundTripReview[] = [];
  const guard = roundTripGuard({
    globalState: {
      get<T>(key: string, fallback?: T): T {
        return (values.get(key) ?? fallback) as T;
      },
      async update(key: string, value: unknown) {
        values.set(key, value);
      },
    },
    async ask(review) {
      asked.push(review);
      return choices.shift();
    },
  });
  return { guard, asked, values };
}

const commented = `# Front door only\n${render(config)}`;

test("publish without asking when nothing is lost", async () => {
  const { guard, asked } = fixture([]);
  const edited = render(config).replace("Hall", "Hallway");
  assert.equal(await guard.confirm(draft(), edited), true);
  assert.equal(asked.length, 0);
});

test("leave invalid YAML to publish, which reports it", async () => {
  const { guard, asked } = fixture([]);
  assert.equal(await guard.confirm(draft(), "# note\n- not a mapping\n"), true);
  assert.equal(asked.length, 0);
});

test("dismissing the review cancels the publish", async () => {
  const { guard, asked } = fixture([undefined]);
  assert.equal(await guard.confirm(draft(), commented), false);
  assert.equal(asked[0]?.losses.length, 1);
});

test("publishing once asks again next time, remembering does not", async () => {
  const { guard, asked, values } = fixture(["publish", "remember"]);
  assert.equal(await guard.confirm(draft(), commented), true);
  assert.equal(await guard.confirm(draft(), commented), true);
  assert.equal(await guard.confirm(draft(), commented), true);
  assert.equal(asked.length, 2);

  // Global state outlives the draft: keep hashes, never the comment.
  assert.doesNotMatch(JSON.stringify([...values]), /Front door/);
});

test("a new comment is asked about even after remembering others", async () => {
  const { guard, asked } = fixture(["remember", "publish"]);
  await guard.confirm(draft(), commented);
  assert.equal(
    await guard.confirm(draft(), `${commented}# Added later\n`),
    true,
  );
  assert.equal(asked.length, 2);
  assert.deepEqual(
    asked[1]?.losses.map((loss) => loss.text),
    ["# Added later"],
  );
});

test("remembering applies to one object only", async () => {
  const { guard, asked } = fixture(["remember", "publish"]);
  await guard.confirm(draft("1"), commented);
  await guard.confirm(draft("2"), commented);
  assert.equal(asked.length, 2);
});

test("a comment already published is not asked about again", async () => {
  const { guard, asked } = fixture([]);
  // Its base is what the person last published from this editor.
  const reopened = new Draft(
    "https://one.example/",
    entityReference("automation.hall"),
    { key: "1", snapshot: { revision: "B", text: commented, base: commented } },
  );
  assert.equal(
    await guard.confirm(reopened, commented.replace("Hall", "Hallway")),
    true,
  );
  assert.equal(asked.length, 0);
});

test("comments to keep as notes come back, without the ones that cannot", async () => {
  const { guard, asked } = fixture(["notes", "remember", "notes"]);
  const text = commented.replace(
    "actions:\n",
    "# mode: single\nactions:\n  # Bright\n",
  );
  const chosen = await guard.confirm(draft(), text);
  assert.ok(Array.isArray(chosen));
  assert.deepEqual(
    chosen.map(({ place }) => place.key),
    ["description", "note"],
  );
  assert.deepEqual(asked[0].notes, chosen);

  // What somebody no longer wants to hear about is not moved either.
  await guard.confirm(draft(), text);
  const later = text.replace("  # Bright", "  # Brighter");
  const rest = await guard.confirm(draft(), later);
  assert.ok(Array.isArray(rest));
  assert.deepEqual(
    rest.map(({ comments }) => comments[0].text),
    ["# Brighter"],
  );
});

test("a merge that is already written has no room for notes", async () => {
  const { guard, asked } = fixture(["publish"]);
  assert.equal(await guard.confirm(draft(), commented, false), true);
  assert.deepEqual(asked[0].notes, []);
});
