import assert from "node:assert/strict";
import test from "node:test";

import { render } from "../../../src/editor/drafts/draft.ts";
import { findLosses } from "../../../src/editor/roundtrip/losses.ts";
import { noteOffers } from "../../../src/editor/roundtrip/notes.ts";
import {
  reviewRoundTrip,
  summarize,
} from "../../../src/editor/roundtrip/review.ts";

const kind = "automation";

test("stay silent for a routine save of generated YAML", () => {
  const base = render({ alias: "Hall", actions: [{ action: "light.toggle" }] });
  const submitted = base.replace("light.toggle", "light.turn_on");
  assert.equal(reviewRoundTrip(submitted, { kind, base }), undefined);
});

test("stay silent for quoting, style and whitespace changes", () => {
  const base = "alias: Hall\ndescription: Lights\n";
  const submitted = "alias:   'Hall'\n\n\ndescription: >-\n  Lights\n";
  assert.equal(reviewRoundTrip(submitted, { kind, base }), undefined);
});

test("stay silent when the comments were already there last time", () => {
  const base = "# Why this exists\nalias: Hall\n";
  const submitted = "# Why this exists\nalias: Hallway\n";
  assert.equal(reviewRoundTrip(submitted, { kind, base }), undefined);
});

test("name what a new comment and anchor lose, with their lines", () => {
  const base = "alias: Hall\n";
  const review = reviewRoundTrip(
    "alias: Hall # front door\nvariables: &shared\n  level: 1\n# end\n",
    { kind, base },
  );
  assert.ok(review);
  assert.equal(
    review.message,
    "Home Assistant stores this automation without 2 comments and 1 anchor.",
  );
  assert.equal(
    review.detail,
    [
      "Line 1: # front door",
      "Line 2: &shared",
      "Line 4: # end",
      "",
      "They stay in this editor until it is reopened. Values are saved unchanged.",
    ].join("\n"),
  );
});

test("without a base, every loss counts and the list stays short", () => {
  const comments = Array.from({ length: 7 }, (_, index) => `# note ${index}`);
  const review = reviewRoundTrip(`${comments.join("\n")}\nsequence: []\n`, {
    kind: "script",
  });
  assert.ok(review);
  assert.equal(
    review.message,
    "Home Assistant stores this script without 7 comments.",
  );
  assert.match(review.detail, /Line 5: # note 4\n… and 2 more\n/);
  assert.doesNotMatch(review.detail, /note 5/);
});

test("shorten a long comment in the detail", () => {
  const review = reviewRoundTrip(`# ${"x".repeat(100)}\nviews: []\n`, {
    kind: "dashboard",
  });
  assert.ok(review);
  assert.match(review.detail, /^Line 1: # x{57}…$/m);
});

test("say which comments can stay and which are lost", () => {
  const text = `alias: Hall
actions:
  # First
  # Second
  - delay: 5 # Third
  - &wait
    delay: 6
  # delay: 7
`;
  const losses = findLosses(text);
  const review = summarize(losses, kind, noteOffers(text, kind));
  assert.equal(
    review?.detail,
    [
      "3 comments can stay, as notes or a description:",
      "Line 3: # First",
      "Line 4: # Second",
      "Line 5: # Third",
      "",
      "Lost either way: 1 comment and 1 anchor",
      "Line 6: &wait",
      "Line 8: # delay: 7",
      "",
      "They stay in this editor until it is reopened. Values are saved unchanged.",
    ].join("\n"),
  );
  assert.equal(review?.notes.length, 2);
});
