import assert from "node:assert/strict";
import test from "node:test";

import { partLinks } from "../../../src/editor/dashboards/part-links.ts";

test("related links preserve source order and literal ranges across nested dashboard slots", () => {
  const text = `views:
  - title: 🏡
    theme: "Quiet night"
    subview: true
    back_path: '/main/entrée/?private=yes#fragment'
    badges:
      - type: entity
        tap_action: {action: call-service, service: 'light.turn_on'}
    sidebar:
      sections:
        - cards:
            - type: vertical-stack
              cards:
                - type: area
                  navigation_path: /main/office
                - type: tile
                  theme: "Quiet night"
                  icon_hold_action: {action: perform-action, perform_action: "script.test"}
                  double_tap_action:
                    action: navigate
                    navigation_path: /main#private`.replaceAll("\n", "\r\n");
  const links = partLinks(text);
  assert.deepEqual(
    links.map(({ kind, value }) => [kind, value]),
    [
      ["theme", "Quiet night"],
      ["navigation", "/main/entrée"],
      ["action", "light.turn_on"],
      ["navigation", "/main/office"],
      ["theme", "Quiet night"],
      ["action", "script.test"],
      ["navigation", "/main"],
    ],
  );
  for (const { start, end, value } of links)
    assert.equal(text.slice(start, end), value);
  assert.equal(links[4].start, text.lastIndexOf("Quiet night"));
});

test("ignore generated, custom and payload options, tags and unsafe destinations", () => {
  const text = `views:
  - strategy: {type: demo}
    theme: Hidden
    cards: [{type: tile, theme: Hidden}]
  - type: custom:view
    cards: [{type: tile, theme: Hidden}]
  - !private
    cards: [{type: tile, theme: Hidden}]
  - theme: !secret private
    back_path: /not-a-subview
    cards:
      - !private
        type: tile
        tap_action: {action: navigate, navigation_path: /hidden}
      - type: custom:widget
        theme: Hidden
        cards: [{type: tile, theme: Hidden}]
        tap_action: {action: call-service, service: script.hidden}
      - type: area
        navigation_path: /overridden
        tap_action: {action: navigate, navigation_path: 'https://private.example'}
        hold_action: {action: navigate, navigation_path: '//private'}
      - type: tile
        theme: "{{ states('sensor.hidden') }}"
        tap_action: {action: navigate, navigation_path: !secret private}
        hold_action: {action: perform-action, perform_action: !secret script.private}
        double_tap_action:
          action: perform-action
          perform_action: script.valid
          data:
            theme: Hidden
            navigation_path: /hidden
            tap_action: {action: call-service, service: script.hidden}`;
  assert.deepEqual(
    partLinks(text).map(({ value }) => value),
    ["script.valid"],
  );
  assert.deepEqual(partLinks("strategy: {type: demo}\n" + text), []);
  assert.deepEqual(partLinks(text + "\n  - ["), []);
});

test("display decoded view names while selecting only the URL path in YAML", () => {
  const text =
    "views: [{subview: true, back_path: '/main/caf%C3%A9/?private=yes#fragment'}]";
  const [link] = partLinks(text);
  assert.equal(link.value, "/main/café");
  assert.equal(text.slice(link.start, link.end), "/main/caf%C3%A9");
});
