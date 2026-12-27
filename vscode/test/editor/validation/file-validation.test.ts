import assert from "node:assert/strict";
import test from "node:test";

import { checkSections } from "../../../src/editor/configuration/check-sections.ts";
import { documentSections } from "../../../src/editor/configuration/sections.ts";
import { validateSection } from "../../../src/editor/validation/validation.ts";
import { fakeDocument } from "../../document.ts";
import { fakeRemote } from "../../home.ts";

test("validate one file automation with its own ID and original UTF-16 offsets", async () => {
  const text = `automation:
  - alias: Private sibling
    actions: !include private.yaml
  - id: '01234'
    alias: 💡
    triggers: []
    actions: []
    mode: invalid
script:
  private:
    sequence: !secret private`.replaceAll("\n", "\r\n");
  const doc = fakeDocument(text);
  const sections = checkSections(doc, documentSections(doc));
  assert.equal(sections.length, 1);
  const remote = fakeRemote({
    capabilities: ["editor.validate"],
    async request(type: string, payload: unknown) {
      assert.equal(type, "spook/editor/validate");
      assert.deepEqual(payload, {
        kind: "automation",
        key: "01234",
        config: { alias: "💡", triggers: [], actions: [], mode: "invalid" },
      });
      return {
        issues: [
          {
            path: ["mode"],
            message: "Invalid mode",
            code: "invalid_config",
            severity: "error",
          },
        ],
        truncated: false,
      };
    },
  });
  const {
    findings: [{ span }],
  } = await validateSection(remote, sections[0]);
  assert.equal(
    text.slice(sections[0].start + span.start, sections[0].start + span.end),
    "invalid",
  );
});

test("file checks reject indirect, sensitive and stale sections", () => {
  for (const body of [
    "sequence: !include actions.yaml",
    "sequence: &steps []",
    "use_blueprint: {path: sample.yaml}",
    "sequence: [{data: {password: private}}]",
    "sequence: [{data: {token: !secret value}}]",
  ]) {
    const doc = fakeDocument("example:\n  " + body);
    const sections = documentSections(doc, "script");
    assert.equal(sections.length, 1);
    assert.deepEqual(checkSections(doc, sections), []);
  }
  const doc = fakeDocument("example:\n  sequence: []");
  const sections = documentSections(doc, "script");
  assert.equal(checkSections(doc, sections).length, 1);
  doc.version++;
  assert.deepEqual(checkSections(doc, sections), []);
});
