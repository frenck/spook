import assert from "node:assert/strict";
import test from "node:test";

import { fieldOwner } from "../../../src/editor/completion/field-owner.ts";
import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import type { HoverCard } from "../../../src/editor/hover/hover-card.ts";
import { inputCard } from "../../../src/editor/hover/input-cards.ts";

function hover(text: string, card: HoverCard) {
  const span = automationPosition(text.replace("⌖", ""), text.indexOf("⌖"));
  assert.ok(span?.kind === "field" || span?.kind === "option");
  return fieldOwner(card, span);
}

test("show the owning action and raw field ID alongside the localized name", () => {
  const card = inputCard("action", "brightness_pct", {
    name: "Brightness",
    required: true,
  });
  card.facts = ["Input", "Choices", "Target"].map((label) => ({
    label,
    value: "kept",
  }));
  card.docs = "/actions/light.turn_on/#brightness_pct";
  const result = hover(
    "actions:\n  - action: light.turn_on\n    data:\n      brightness_⌖pct: 30",
    card,
  );
  assert.deepEqual(result, {
    ...card,
    id: "Action · light.turn_on · brightness_pct",
  });
  assert.equal(card.id, "brightness_pct");
});

test("identify the trigger, condition or target without repeating the field title", () => {
  assert.equal(
    hover(
      "triggers:\n  - trigger: state\n    fr⌖om: on",
      inputCard("trigger", "from"),
    ).id,
    "Trigger · state",
  );
  assert.equal(
    hover(
      "conditions:\n  - condition: numeric_state\n    above: 3⌖0",
      inputCard("condition", "above", undefined, undefined, "30"),
    ).id,
    "Condition · numeric_state",
  );
  assert.equal(
    hover(
      "triggers:\n  - trigger: light.turned_on\n    target:\n      entity_⌖id: light.hall",
      inputCard("trigger", "entity_id"),
    ).id,
    "Trigger · light.turned_on",
  );
});

test("script variables use the targeted script and entity previews keep their identity", () => {
  const text =
    "actions:\n  - action: script.turn_on\n    target:\n      entity_id: script.night\n    data:\n      variables:\n        ro⌖om: hall";
  assert.equal(
    hover(text, inputCard("action", "room")).id,
    "Script · script.night",
  );
  const card: HoverCard = { kind: "entity", title: "Hall", id: "light.hall" };
  assert.equal(fieldOwner(card, { action: "light.turn_on" }), card);
});
