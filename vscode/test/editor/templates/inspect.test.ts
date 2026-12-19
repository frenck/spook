import assert from "node:assert/strict";
import test from "node:test";
import {
  decodedTemplate,
  selectedTemplate,
} from "../../../src/editor/templates/decoded.ts";
import {
  renderOnce,
  renderedText,
} from "../../../src/editor/templates/render.ts";

for (const [raw, value] of [
  ["'{{ states(''light.kitchen'') }}'", "{{ states('light.kitchen') }}"],
  ['"{{ x }}\\n{{ y }}"', "{{ x }}\n{{ y }}"],
  [">-\n  {{ x }}\n  {{ y }}\n", "{{ x }} {{ y }}"],
  ["|+\n  {{ x }}\n  {{ y }}\n\n", "{{ x }}\n{{ y }}\n\n"],
  ["|\r\n  {% if x %}yes{% endif %}\r\n", "{% if x %}yes{% endif %}\n"],
])
  test("decode template " + JSON.stringify(raw), () => {
    const text = "message: " + raw;
    assert.equal(decodedTemplate(text, text.indexOf("{"))?.value, value);
    assert.equal(selectedTemplate(text, 9, text.length), value);
  });

test("use only the requested expression and no adjacent YAML", () => {
  const text = 'value: "Hello {{ name }}!"\nother: secret';
  assert.equal(selectedTemplate(text, 14, 24), "{{ name }}");
  assert.equal(selectedTemplate(text, 0, text.length), undefined);
  assert.equal(decodedTemplate(text, 0), undefined);
  assert.equal(decodedTemplate("'{{ key }}': 2", 3), undefined);
  assert.equal(decodedTemplate("key: !secret '{{ name }}'", 16), undefined);
  assert.equal(decodedTemplate("key: '{{ name }}", 8), undefined);
});

test("render exactly once even when events arrive before acknowledgement", async () => {
  let disposed = 0;
  const result = await renderOnce(
    {
      async subscribe(type, fields, listener) {
        assert.equal(type, "render_template");
        assert.deepEqual(fields, {
          strict: true,
          timeout: 2,
          report_errors: true,
          template: "{{ x }}",
        });
        listener({ result: false });
        listener({ result: 123 });
        return () => disposed++;
      },
    },
    "{{ x }}",
  );
  assert.deepEqual(result, { result: false });
  assert.equal(disposed, 1);
});

test("bound the wait and release a late subscription", async () => {
  let acknowledge!: (stop: () => void) => void;
  let disposed = 0;
  const result = await renderOnce(
    {
      subscribe: () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    },
    "{{ x }}",
    1,
  );
  assert.ok("error" in result);
  acknowledge(() => disposed++);
  await Promise.resolve();
  assert.equal(disposed, 1);
});

test("surface missing variables instead of inventing a value", async () => {
  const result = await renderOnce(
    {
      async subscribe(_, __, listener) {
        queueMicrotask(() =>
          listener({
            level: "ERROR",
            error: "UndefinedError: trigger is undefined",
          }),
        );
        return () => {};
      },
    },
    "{{ trigger }}",
  );
  assert.match(renderedText(result), /trigger is undefined/);
});

test("distinguish null, empty text, zero, false and structured values", () => {
  const values = [null, "", 0, false, [], {}, "0"];
  assert.equal(
    new Set(values.map((result) => renderedText({ result }))).size,
    values.length,
  );
  assert.match(renderedText({ result: { a: [1] } }), /Mapping\n\n\{\n  "a"/);
});
