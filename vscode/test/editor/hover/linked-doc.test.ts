import assert from "node:assert/strict";
import test from "node:test";
import type { TextDocument } from "vscode";
import { isDocOfLink } from "../../../src/editor/hover/linked-doc.ts";

const doc = (uri: string) =>
  ({ uri: { toString: () => uri } }) as unknown as TextDocument;

test("a link finds its document, also with a space in the path", () => {
  const spaced = doc("file:///My%20Home/automations.yaml");
  assert.ok(isDocOfLink("file:///My%20Home/automations.yaml", spaced));
  assert.ok(isDocOfLink("file:///My Home/automations.yaml", spaced));
  assert.ok(!isDocOfLink("file:///My Home/scripts.yaml", spaced));
  assert.ok(!isDocOfLink(undefined, spaced));

  // A name that looks encoded by itself is decoded only once.
  const literal = doc("file:///My%2520Home/automations.yaml");
  assert.ok(isDocOfLink("file:///My%20Home/automations.yaml", literal));
  assert.ok(!isDocOfLink("file:///My Home/automations.yaml", literal));
});
