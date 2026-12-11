import assert from "node:assert/strict";
import { test } from "node:test";

import { docsTabs } from "../app/utils/docsTabs.ts";

const page = (path: string, language = "") => ({
  path: `${language}${path}`,
  canonical: path,
});

const groups = [
  {
    title: "Start here",
    path: "/getting-started",
    children: [page("/docs"), page("/installation"), page("/usage")],
  },
  {
    title: "Automate",
    path: "/automate",
    children: [page("/actions"), page("/triggers")],
  },
  { title: "Empty", path: "/empty", children: [] },
];

test("every group is a tab, opening on its first page", () => {
  assert.deepEqual(
    docsTabs(groups, "/triggers", "/docs").map(({ title, to }) => ({
      title,
      to,
    })),
    [
      { title: "Start here", to: "/installation" },
      { title: "Automate", to: "/actions" },
    ],
  );
});

test("the tab of the group you are in is active, and only that one", () => {
  const active = docsTabs(groups, "/triggers", "/docs").filter(
    (tab) => tab.active,
  );

  assert.deepEqual(
    active.map((tab) => tab.key),
    ["/automate"],
  );
});

test("on the overview no tab is active, though its file is in a group", () => {
  assert.ok(docsTabs(groups, "/docs", "/docs").every((tab) => !tab.active));
});

test("a tab is the current page only on the page it links to", () => {
  const onFirst = docsTabs(groups, "/actions", "/docs")[1]!;
  const further = docsTabs(groups, "/triggers", "/docs")[1]!;

  assert.deepEqual([onFirst.active, onFirst.current], [true, true]);
  assert.deepEqual([further.active, further.current], [true, false]);
});

test("in another language a tab links there, and still knows the page", () => {
  const dutch = groups.map((group) => ({
    ...group,
    children: group.children.map((child) => page(child.canonical, "/nl")),
  }));
  const tabs = docsTabs(dutch, "/actions", "/docs");

  assert.equal(tabs[1]!.to, "/nl/actions");
  assert.equal(tabs[1]!.active, true);
});
