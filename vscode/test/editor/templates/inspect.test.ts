import assert from "node:assert/strict";
import test from "node:test";

import {
  decodedTemplate,
  selectedTemplate,
} from "../../../src/editor/templates/decoded.ts";
import {
  renderedText,
  renderOnce,
} from "../../../src/editor/templates/render.ts";

for (const [raw, value] of [
  [String.raw`"\x7b\x7b name }}"`, "{{ name }}"],
  [
    String.raw`"\u007b% if ok %}yes\u007b% endif %}"`,
    "{% if ok %}yes{% endif %}",
  ],
  ["'{{ states(''light.kitchen'') }}'", "{{ states('light.kitchen') }}"],
  ['"{{ x }}\\n{{ y }}"', "{{ x }}\n{{ y }}"],
  [">-\n  {{ x }}\n  {{ y }}\n", "{{ x }} {{ y }}"],
  ["|+\n  {{ x }}\n  {{ y }}\n\n", "{{ x }}\n{{ y }}\n\n"],
  ["|\r\n  {% if x %}yes{% endif %}\r\n", "{% if x %}yes{% endif %}\n"],
])
  test("decode template " + JSON.stringify(raw), () => {
    const text = "message: " + raw;
    const cursor = text.includes("{") ? text.indexOf("{") : text.indexOf("\\");
    assert.equal(decodedTemplate(text, cursor)?.value, value);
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
  assert.match(renderedText({ result: { a: [1] } }), /Mapping\n\n\{\n {2}"a"/);
});

test("pre-cancelled renders never subscribe", async () => {
  const signal = AbortSignal.abort();
  const result = await renderOnce(
    { subscribe: () => assert.fail("cancelled") },
    "{{ x }}",
    8000,
    signal,
  );
  assert.match(renderedText(result), /cancelled/);
});

test("cancel before acknowledgement drops late events and releases exactly once", async () => {
  let acknowledge!: (stop: () => void) => void;
  let emit!: (value: unknown) => void;
  let disposed = 0;
  const controller = new AbortController();
  const pending = renderOnce(
    {
      subscribe(_, __, listener) {
        emit = listener;
        return new Promise((resolve) => {
          acknowledge = resolve;
        });
      },
    },
    "{{ x }}",
    8000,
    controller.signal,
  );
  controller.abort();
  assert.match(renderedText(await pending), /cancelled/);
  emit({ result: "late" });
  acknowledge(() => disposed++);
  await Promise.resolve();
  controller.abort();
  assert.equal(disposed, 1);
});

test("aborting an acknowledged subscription settles even when cleanup throws", async () => {
  const controller = new AbortController();
  let disposed = 0;
  const pending = renderOnce(
    {
      async subscribe() {
        return () => {
          disposed++;
          throw new Error("already disconnected");
        };
      },
    },
    "{{ x }}",
    8000,
    controller.signal,
  );
  await Promise.resolve();
  controller.abort();
  assert.match(renderedText(await pending), /cancelled/);
  assert.equal(disposed, 1);
});

test("subscription failures stay private whether thrown or rejected", async () => {
  for (const subscribe of [
    () => {
      throw new Error("private");
    },
    async () => {
      throw new Error("private");
    },
  ]) {
    const output = await renderOnce({ subscribe }, "{{ x }}");
    assert.match(renderedText(output), /could not render/);
    assert.doesNotMatch(renderedText(output), /private/);
  }
});

const listeners = {
  all: false,
  time: true,
  entities: ["light.desk"],
  domains: ["sensor"],
};
async function eventResult(event: unknown) {
  const controller = new AbortController();
  let disposed = 0;
  const output = await renderOnce(
    {
      async subscribe(_, __, listener) {
        listener({ level: "WARNING", error: "warning" });
        listener(event);
        return () => disposed++;
      },
    },
    "{{ x }}",
    8000,
    controller.signal,
  );
  controller.abort();
  assert.equal(disposed, 1);
  return output;
}

test("show only reported dependencies after the typed result", async () => {
  const output = await eventResult({
    result: false,
    listeners: { ...listeners, other: "private" },
  });
  assert.deepEqual(output, { result: false, listeners });
  assert.equal(
    renderedText(output),
    "Boolean\n\nfalse\n\nDependencies\n\nEntities · light.desk\nDomains · sensor\nTime · every minute",
  );
  assert.deepEqual(
    await eventResult({
      result: 0,
      listeners: { ...listeners, entities: ["invalid\nprivate"] },
    }),
    { result: 0 },
  );
  assert.deepEqual(
    await eventResult({ level: "ERROR", error: "missing", listeners }),
    { error: "missing" },
  );
  assert.equal(renderedText({ result: null }), "No value\n\nnull");
});

test("keep large, global and empty listener summaries concise", () => {
  const many = Array.from({ length: 200 }, (_, i) => "light.desk_" + i);
  const preview = renderedText({
    result: 0,
    listeners: { ...listeners, entities: many },
  });
  assert.match(preview, /195 more/);
  assert.doesNotMatch(preview, /light.desk_5/);
  const global = renderedText({
    result: "",
    listeners: { ...listeners, all: true },
  });
  assert.match(global, /All entity states\nTime/);
  assert.doesNotMatch(global, /desk/);
  const none = renderedText({
    result: null,
    listeners: { all: false, entities: [], domains: [], time: false },
  });
  assert.match(none, /None reported/);
});

test("a failed late cleanup cannot replace a completed render", async () => {
  const result = await renderOnce(
    {
      async subscribe(_, __, listener) {
        listener({ result: "done" });
        return async () => {
          throw new Error("already disconnected");
        };
      },
    },
    "{{ x }}",
  );
  assert.deepEqual(result, { result: "done" });
});

test("block endings match Home Assistant when the final line has no break", () => {
  for (const style of ["|", "|+", "|-", ">", ">+", ">-"]) {
    const raw = style + "\r\n  {{ name }}  ";
    const text = "message: " + raw;
    assert.equal(
      decodedTemplate(text, text.indexOf("{"))?.value,
      "{{ name }}  ",
      style,
    );
    assert.equal(selectedTemplate(text, 9, text.length), "{{ name }}  ", style);
    const final = style.endsWith("-") ? "" : "\n";
    for (const ending of ["\n", "\r\n", "\n  "])
      assert.equal(
        decodedTemplate(text + ending, text.indexOf("{"))?.value,
        "{{ name }}  " + final,
        style,
      );
  }
  const quoted = String.raw`message: "{{ name }}\n"`;
  assert.equal(
    decodedTemplate(quoted, quoted.indexOf("{"))?.value,
    "{{ name }}\n",
  );
});

test("keep indented whitespace content separate from a real trailing break", () => {
  const block = "message: |+\n  {{ name }}\n    ";
  const cursor = block.indexOf("{");
  assert.equal(decodedTemplate(block, cursor)?.value, "{{ name }}\n  ");
  assert.equal(
    decodedTemplate(block + "\n  ", cursor)?.value,
    "{{ name }}\n  \n",
  );
});
