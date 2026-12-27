import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import { docOfLink } from "../../../src/editor/hover/linked-doc.ts";

const doc = (uri: string) =>
  ({ uri: { toString: () => uri } }) as unknown as TextDocument;

const spaced = doc("file:///My%20Home/automations.yaml");
// A name that looks encoded by itself is decoded only once.
const literal = doc("file:///My%2520Home/automations.yaml");

test("a link finds its document, also with a space in the path", () => {
  const find = (link: unknown) => docOfLink(link, [spaced]);
  assert.equal(find("file:///My%20Home/automations.yaml"), spaced);
  assert.equal(find("file:///My Home/automations.yaml"), spaced);
  assert.equal(find("file:///My Home/scripts.yaml"), undefined);
  assert.equal(find(undefined), undefined);

  const encoded = "file:///My%20Home/automations.yaml";
  assert.equal(docOfLink(encoded, [literal]), literal);
});

test("a link that fits two documents is about neither", () => {
  const both = [spaced, literal];
  assert.equal(
    docOfLink("file:///My%20Home/automations.yaml", both),
    undefined,
  );
  assert.equal(docOfLink("file:///My Home/automations.yaml", both), spaced);
});

test("one document in two editors is still one document", () => {
  const link = "file:///My Home/automations.yaml";
  assert.equal(docOfLink(link, [spaced, spaced]), spaced);
});
