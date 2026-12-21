import assert from "node:assert/strict";
import test from "node:test";
import type { Diagnostic, Uri } from "vscode";
import {
  syntaxProblems,
  originalMessages,
} from "../../../src/editor/yaml/syntax-problems.ts";
import { diagnostics } from "../../../src/editor/yaml/diagnostics.ts";

const uri = {
  toString: () => "spook://fixture/automation/example.yaml",
} as Uri;
const message = diagnostics("alias: First\nalias: Second\n", "automation")[0];
const spook = {
  range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
  message: message.message,
  code: message.code,
  source: "Spook",
  severity: 0,
} as Diagnostic;
const other = {
  ...spook,
  source: "YAML",
  code: 0,
  range: { start: spook.range.start, end: { line: 1, character: 14 } },
} as Diagnostic;

function host() {
  let outside: Diagnostic[] = [];
  let shown: Diagnostic[] = [];
  let writes = 0;
  let changed: ((event: { uris: Uri[] }) => void) | undefined;
  const collection = syntaxProblems(
    {
      getDiagnostics: () => [...outside, ...shown],
      onDidChangeDiagnostics(fn: typeof changed) {
        changed = fn;
        return {
          dispose() {
            changed = undefined;
          },
        };
      },
      createDiagnosticCollection: () => ({
        set(_: Uri, values: Diagnostic[]) {
          shown = values;
          writes++;
          changed?.({ uris: [uri] });
        },
        delete() {
          shown = [];
        },
        clear() {
          shown = [];
        },
        dispose() {
          shown = [];
        },
      }),
    } as unknown as Parameters<typeof syntaxProblems>[0],
    "spook",
  );
  return {
    collection,
    shown: () => shown,
    writes: () => writes,
    external(...items: Diagnostic[]) {
      outside = items;
      changed?.({ uris: [uri] });
    },
  };
}

test("a second YAML provider can arrive or disappear without triggering a feedback loop", () => {
  const h = host();
  assert.equal(spook.code, "yaml.syntax");
  h.collection.set(uri, [spook]);
  h.external(other);
  assert.deepEqual(h.shown(), []);
  h.external(other);
  assert.equal(h.writes(), 2);
  h.external();
  assert.deepEqual(h.shown(), [spook]);
  assert.equal(h.writes(), 3);
});

test("only identical syntax errors at the same start are hidden", () => {
  const h = host();
  const action = { ...spook, code: "action.field" };
  h.external(other);
  h.collection.set(uri, [spook, action]);
  assert.deepEqual(h.shown(), [action]);
  for (const different of [
    { message: "Other" },
    { severity: 1 },
    { source: "Spook" },
    { range: { start: { line: 1, character: 1 } } },
  ]) {
    h.external({ ...other, ...different } as Diagnostic);
    assert.deepEqual(h.shown(), [spook, action]);
  }
  h.external(other);
  h.collection.set(uri, [action]);
  h.external();
  assert.deepEqual(h.shown(), [action]);
});

test("deleted and closed collections never restore old findings", () => {
  for (const method of ["delete", "clear", "dispose"] as const) {
    const h = host();
    h.external(other);
    h.collection.set(uri, [spook]);
    h.collection[method](uri);
    h.external();
    assert.deepEqual(h.shown(), []);
  }
});

test("localized syntax errors still match the original YAML provider message", () => {
  const h = host();
  const localized = { ...spook, message: "Dubbele YAML-sleutel." };
  originalMessages.set(localized, spook.message);
  h.collection.set(uri, [localized]);
  h.external(other);
  assert.deepEqual(h.shown(), []);
  h.external();
  assert.deepEqual(h.shown(), [localized]);
});
