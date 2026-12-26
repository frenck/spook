import assert from "node:assert/strict";
import test from "node:test";

import { fixedIn } from "../../../../src/editor/blueprints/make/fixed.ts";
import { makePage } from "../../../../src/editor/blueprints/make/page.ts";
import {
  fixedText,
  leftText,
  linesText,
} from "../../../../src/editor/blueprints/make/words.ts";
import { blueprintPage, savedBlueprintPage } from "../../../pages/pages.ts";
import { emptyHome, make } from "./making.ts";

test("goes from a remark to its line, and marks that line", () => {
  const html = blueprintPage();
  assert.match(html, /<button class="link" data-line="2">Line 2<\/button>/);
  assert.match(html, /id="line-2" tabindex="-1" class="marked"/);
  assert.doesNotMatch(html, /id="line-1"[^>]*class/);
  assert.match(html, /data-action="save"[^>]*class="primary"/);
});

test("has another main button when it cannot save", () => {
  const html = blueprintPage(["Not connected."]);
  assert.doesNotMatch(html, /data-action="save"/);
  assert.match(html, /data-action="document" class="primary"/);
  assert.match(html, /Not connected\./);
});

test("writes what is in the blueprint as text", () => {
  const html = makePage("<Home>", {
    state: "ready",
    name: "<b>Hall</b>",
    text: "a: <script>\n",
    checked: "",
    secrets: [],
    left: [],
    fixed: [],
  });
  assert.doesNotMatch(html, /<b>Hall|a: <script>|<Home>/);
  assert.doesNotMatch(html, /<h2>/);
});

test("only offers what somebody can do after saving", () => {
  assert.match(savedBlueprintPage(), /data-action="use" class="primary"/);
  const html = makePage("Home", {
    state: "saved",
    name: "Hall",
    file: "a.yaml",
    notes: [],
    canOpen: true,
  });
  assert.doesNotMatch(html, /data-action="use"/);
  assert.match(html, /data-action="open" class="primary"/);
});

test("says of each place that stays why, and what to do there", () => {
  const { made } = make(`alias: Hall
triggers: []
actions:
  # light.hall
  - action: light.turn_on
    enabled: "{{ is_state('light.hall', 'on') }}"
    target: {entity_id: light.hall}
    data:
      a: "{{ states.light.hall.state }}"
      b: the light.hall
`);
  assert.deepEqual(made.left.map(leftText), [
    "Light still has light.hall here. This is a comment. Home Assistant skips it.",
    "Light still has light.hall here. Home Assistant has no variables for a template here, so an input cannot get to it.",
    "Light still has light.hall here. The template names it with dots. Write that part by hand with the variable light, like states(light).",
    "Light still has light.hall here. It is inside a longer text, and an input only takes the place of a whole value. A list, with each on its own line, does work.",
  ]);
  assert.equal(linesText([4, 4]), "Line 4");
  assert.equal(linesText([4, 9]), "Lines 4 and 9");
});

test("finds what only this home has, and what nobody else should get", () => {
  const { source, candidates, inputs, made } = make(
    `alias: Hall
triggers:
  - trigger: webhook
    webhook_id: hall-secret-hook
  - trigger: state
    entity_id: [person.somebody, calendar.home]
actions:
  # token: 0123456789abcdef0123456789abcdef
  - action: script.good_night
  - action: script.turn_on
    target: {entity_id: script.good_night}
  - action: notify.mobile_app_phone
    data:
      image: http://192.168.1.5/a.png
      other: http://nas.local:8080/
      public: https://www.home-assistant.io/
  - action: light.turn_on
    target:
      area_id: hall
      device_id: 0123456789abcdef0123456789abcdef
      entity_id: light.hall
`,
    { tick: ({ value }) => value === "light.hall" },
  );
  const home = {
    ...emptyHome,
    name: (_: string, id: string) => (id === "hall" ? "The Hall" : undefined),
  };
  const lines = made.text.split("\n");
  const found = fixedIn(source, candidates, inputs).map((one) => [
    fixedText(one, home),
    ...one.places.map((place) => lines[made.lineOf(place) - 1].trim()),
  ]);
  assert.deepEqual(found, [
    [
      "This is the ID of your webhook. Whoever knows it can start your automation, and nobody else should use the same one.",
      "webhook_id: hall-secret-hook",
    ],
    [
      "The entity person.somebody is only in your home.",
      "entity_id: [person.somebody, calendar.home]",
    ],
    [
      "The entity calendar.home is only in your home.",
      "entity_id: [person.somebody, calendar.home]",
    ],
    [
      "This looks like a password or a token. Everybody who gets the blueprint can read it.",
      "# token: 0123456789abcdef0123456789abcdef",
    ],
    [
      "The entity script.good_night is only in your home.",
      "- action: script.good_night",
      "target: {entity_id: script.good_night}",
    ],
    [
      "The action notify.mobile_app_phone is only in your home.",
      "- action: notify.mobile_app_phone",
    ],
    [
      "The address 192.168.1.5 only works in your network.",
      "image: http://192.168.1.5/a.png",
    ],
    [
      "The address http://nas.local only works in your network.",
      "other: http://nas.local:8080/",
    ],
    ["The area The Hall (hall) is only in your home.", "area_id: hall"],
    [
      "The device 0123456789abcdef0123456789abcdef is only in your home.",
      "device_id: 0123456789abcdef0123456789abcdef",
    ],
  ]);
});
