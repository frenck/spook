import assert from "node:assert/strict";
import test from "node:test";

import {
  selectorPosition,
  selectorValuePosition,
} from "../../../../src/editor/configuration/blueprints/selector-position.ts";

const header = `# 👻
blueprint:
  domain: automation
  input:
    lamp:
      selector:
        `;

function lookup(raw: string) {
  return selectorPosition(raw.replace("¦", ""), raw.indexOf("¦"));
}

test("blank and partially typed selector names retain raw replacement coordinates", () => {
  for (const key of ["¦", "ent¦", "en¦tity: {}"]) {
    const text = header.replaceAll("\n", "\r\n");
    const word = key.replace("¦", "").split(":")[0];
    assert.deepEqual(lookup(text + key + " # keep"), {
      start: text.length,
      end: text.length + word.length,
      word,
      existing: [],
    });
  }
});

test("nested section options exclude the current key and retain siblings", () => {
  const text = `blueprint:
  domain: script
  input:
    options:
      input:
        lamp:
          selector:
            entity:
              filter: {domain: light}
              `;
  for (const [key, word] of [
    ["¦", ""],
    ["mu¦", "mu"],
    ["mu¦ltiple: true", "multiple"],
  ]) {
    assert.deepEqual(lookup(text + key + "\n              reorder: true"), {
      start: text.length,
      end: text.length + word.length,
      word,
      selector: "entity",
      existing: ["filter", "reorder"],
    });
  }
});

test("existing flow keys resolve only at the type and direct option levels", () => {
  const text = header.trimEnd() + " {number: {min: 0, max: 10}}";
  assert.equal(lookup(text.replace("number", "num¦ber"))?.word, "number");
  const option = lookup(text.replace("min", "m¦in"));
  assert.equal(option?.selector, "number");
  assert.deepEqual(option?.existing, ["max"]);
});

test("skip unrelated mappings, list values and ambiguous YAML", () => {
  for (const raw of [
    header + "entity:\n          exclude_entities:\n            dom¦",
    header +
      "select:\n          options:\n            - Morning\n            - la¦",
    header + "entity:\n          multiple: tr¦ue",
    header + "entity:\n          # mu¦",
    header + "entity:\n          <<: *base\n          mu¦",
    header + "entity: &shared\n          mu¦",
    header + "entity: !custom\n          mu¦",
    header + "entity:\n          mu¦\n        number: {}",
    header + "entity:\n          - mu¦",
    header + "entity:\n          mu¦\n          broken: [",
    header.replace("selector:", "default:\n        selector:") + "  en¦",
    header.replace("blueprint:", "other:") + "en¦",
    "actions:\n  - selector:\n      en¦",
    "description: |\n  " + header.replaceAll("\n", "\n  ") + "en¦",
  ])
    assert.equal(lookup(raw), undefined, raw);
});

test("nested levels name the schema their keys come from", () => {
  for (const [raw, selector, existing] of [
    [
      "entity:\n          filter:\n            dom¦",
      "entity and device filter",
      [],
    ],
    [
      "entity:\n          filter:\n            - domain: light\n              int¦",
      "entity and device filter",
      ["domain"],
    ],
    [
      "entity:\n          filter:\n            - ¦",
      "entity and device filter",
      [],
    ],
    [
      "entity:\n          filter:\n            - device:\n                man¦",
      "device filter",
      [],
    ],
    ["target:\n          entity:\n            - dom¦", "entity filter", []],
    ["device:\n          filter: {mod¦el: Hue}", "device filter", []],
    ["numeric_threshold:\n          number:\n            m¦", "number", []],
    [
      "object:\n          fields:\n            speed:\n              ¦",
      "object field",
      [],
    ],
    [
      "select:\n          options:\n            - label: Morning\n              v¦",
      "select option",
      ["label"],
    ],
    [
      "unit_of_measurement:\n          context:\n            f¦",
      "unit context",
      [],
    ],
  ] as [string, string, string[]][]) {
    const position = lookup(header + raw);
    assert.equal(position?.selector, selector, raw);
    assert.equal(position?.nested, true, raw);
    assert.deepEqual(position?.existing, existing, raw);
  }
});

test("a field or choice can hold a selector with levels of its own", () => {
  const field =
    header +
    "object:\n          fields:\n            lamp:\n              selector:\n                ";
  const type = lookup(field + "en¦");
  assert.equal(type?.selector, undefined);
  assert.equal(type?.nested, true);
  assert.equal(type?.choice, undefined);
  assert.equal(
    lookup(field + "entity:\n                  filter:\n                    ¦")
      ?.selector,
    "entity and device filter",
  );
  assert.equal(
    lookup(
      header +
        "choose:\n          choices:\n            lamp:\n              selector:\n                ¦",
    )?.choice,
    true,
  );
});

test("filter values know their list and the domains beside them", () => {
  const filter = header + "entity:\n          filter:\n            ";
  const inline = value(filter + "- domain: li¦");
  assert.equal(inline?.option, "domain");
  assert.equal(inline?.listed, undefined);

  const listed = value(
    filter + "domain:\n              - light\n              - sw¦",
  );
  assert.equal(listed?.option, "domain");
  assert.deepEqual(listed?.listed, ["light"]);

  const single = value(filter + "domain: cover\n            device_class: ¦");
  assert.deepEqual(single?.domains, ["cover"]);
  const several = value(
    filter +
      "domain:\n              - cover\n              - valve\n            device_class: '¦'",
  );
  assert.deepEqual(several?.domains, ["cover", "valve"]);
});

function value(raw: string) {
  return selectorValuePosition(raw.replace("¦", ""), raw.indexOf("¦"));
}

test("selector values replace only the scalar contents, including empty inputs", () => {
  for (const [selector, option, quote, token] of [
    ["entity", "multiple", "", "tr¦"],
    ["entity", "multiple", "", "¦"],
    ["number", "mode", "'", "s¦lider"],
    ["number", "mode", '"', "¦"],
    ["number", "min", "", "-1.¦5"],
  ]) {
    const base = (
      header +
      selector +
      ":\n          " +
      option +
      ":   "
    ).replaceAll("\n", "\r\n");
    const start = base.length + quote.length;
    assert.deepEqual(value(base + quote + token + quote + " # keep\r\n"), {
      start,
      end: start + token.length - 1,
      quote,
      selector,
      option,
    });
  }
});

test("only options that Spook knows have value positions", () => {
  const text = `blueprint:
  domain: script
  input:
    options:
      input:
        lamp:
          selector:
            entity:
              `;
  assert.equal(value(text + "multiple: f¦")?.selector, "entity");
  for (const raw of [
    text + "exclude_entities:\n                domain: li¦",
    text + "multiple: !secret tr¦",
    text + "multiple: &shared tr¦",
    text + "multiple: true # tr¦",
    text + "multiple: tr¦ ue",
    text + "multiple: tr¦\n                ue",
    text + "multiple: [tr¦]",
    text + "multiple: tr¦\n              multiple: false",
    text + "multiple: tr¦\n            number: {}",
    text + "multiple: |\n                multiple: tr¦",
    text.replace("entity:", "entity: &shared") + "multiple: tr¦",
    text.replace("blueprint:", "other:") + "multiple: tr¦",
    "actions:\n  - selector:\n      entity:\n        multiple: tr¦",
  ])
    assert.equal(value(raw), undefined, raw);
});

test("script field selector keys and values use offsets in the original slice", () => {
  const prefix = "fields:\r\n  Lamp:\r\n    selector:\r\n      ";
  const partial = prefix + "ent";
  assert.equal(selectorPosition(partial, partial.length), undefined);
  assert.deepEqual(selectorPosition(partial, partial.length, "script"), {
    start: prefix.length,
    end: partial.length,
    word: "ent",
    existing: [],
  });
  const text =
    prefix + "entity:\r\n        multiple: 'tr' # keep\r\nsequence: []";
  const start = text.indexOf("multiple");
  assert.deepEqual(selectorPosition(text, start, "script"), {
    start,
    end: start + 8,
    word: "multiple",
    existing: [],
    selector: "entity",
  });
  const value = text.indexOf("'tr'") + 1;
  assert.deepEqual(selectorValuePosition(text, value + 1, "script"), {
    start: value,
    end: value + 2,
    quote: "'",
    selector: "entity",
    option: "multiple",
  });
});

test("script scope never follows nested examples, sections or other documents", () => {
  for (const prefix of [
    "fields:\n  lamp:\n    example:",
    "fields:\n  lamp:\n    default:",
    "fields:\n  options:\n    input:\n      lamp:",
    "blueprint:\n  input:\n    lamp:",
    "hall:\n  fields:\n    lamp:",
    "sequence:\n  - variables:\n      fields:\n        lamp:",
    "fields:\n  lamp: &shared",
  ]) {
    const text =
      prefix +
      "\n          selector:\n            entity:\n              multiple: true";
    assert.equal(
      selectorPosition(text, text.indexOf("entity"), "script"),
      undefined,
      prefix,
    );
    assert.equal(
      selectorValuePosition(text, text.length, "script"),
      undefined,
      prefix,
    );
  }
});
