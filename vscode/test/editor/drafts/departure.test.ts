import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," + encodeURIComponent("export const window={}");
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { draftDeparture } =
  await import("../../../src/editor/drafts/departure.ts");
hooks.deregister();

const home = "https://one.example/";
const other = "https://other.example/";
const draft = {
  home,
  id: "private",
  ref: { kind: "script" as const, id: "script.private" },
  key: "private",
  dirty: true,
};
function setup(choice?: string, mode = "drafts") {
  const actions: string[] = [];
  const messages: string[] = [];
  window.showWarningMessage = async (
    title: string,
    options?: { detail: string },
    ...buttons: { title: string }[]
  ) => {
    messages.push(
      [title, options?.detail, ...buttons.map((b) => b.title)].join(" "),
    );
    if (choice && options) assert.ok(buttons.some((b) => b.title === choice));
    return buttons.find((b) => b.title === choice);
  };
  const guard = draftDeparture(
    {
      async localChanges(cache, selected) {
        assert.equal(cache, undefined);
        actions.push("check:" + selected);
        if (mode === "failed") throw new Error("private");
        return {
          found:
            mode === "drafts"
              ? [draft, { ...draft, id: "second", dirty: false }]
              : [],
          unreadable: mode === "unreadable" ? 1 : 0,
        };
      },
    },
    async (selected) => {
      actions.push("review:" + selected);
    },
  );
  return {
    ...guard,
    actions,
    messages,
    leave: async () => {
      actions.push("leave");
    },
  };
}

test("review and cancel keep the session, while confirming leaves once", async () => {
  for (const choice of [undefined, "Review Drafts", "Sign Out", "Forget"]) {
    const h = setup(choice);
    await h.depart(home, choice === "Forget" ? "forget" : "signOut", h.leave);
    assert.deepEqual(h.actions, [
      "check:" + home,
      ...(!choice
        ? []
        : choice === "Review Drafts"
          ? ["review:" + home]
          : ["leave"]),
    ]);
    assert.equal(h.messages.length, 1);
    assert.match(h.messages[0], /2 unpublished drafts/);
    assert.match(h.messages[0], /One editor has unsaved/);
    assert.match(h.messages[0], /Earlier versions .* are deleted as well/);
    assert.doesNotMatch(h.messages[0], /private/);
  }
});

test("clean sign-out is silent, forget always explains the session stays valid", async () => {
  const h = setup(undefined, "clean");
  await h.depart(home, "signOut", h.leave);
  assert.deepEqual(h.messages, []);
  await h.depart(home, "forget", h.leave);
  assert.deepEqual(h.actions, ["check:" + home, "leave", "check:" + home]);
  assert.match(h.messages[0], /session stays valid/);
});

test("unreadable recovery warns without exposing data or claiming the workspace is clean", async () => {
  for (const mode of ["failed", "unreadable"]) {
    const h = setup(undefined, mode);
    await h.depart(home, "signOut", h.leave);
    assert.deepEqual(h.actions, ["check:" + home]);
    assert.match(h.messages[0], /could not be checked/);
    assert.doesNotMatch(h.messages[0], /private|Review Drafts/);
  }
});

test("a write blocks departure for its home through errors and overlapping operations", async () => {
  const h = setup(undefined, "clean");
  await assert.rejects(
    h.writing(home, async () => {
      await h.writing(home, async () => {});
      await h.depart(home, "signOut", h.leave);
      assert.deepEqual(h.actions, []);
      await h.depart(other, "signOut", h.leave);
      throw Error("failed");
    }),
    /failed/,
  );
  await h.depart(home, "signOut", h.leave);
  assert.deepEqual(h.actions, [
    "check:" + other,
    "leave",
    "check:" + home,
    "leave",
  ]);
});

test("departure blocks concurrent writes until cleanup and releases on failure", async () => {
  const h = setup(undefined, "clean");
  await assert.rejects(
    h.depart(home, "signOut", async () => {
      await assert.rejects(h.writing(home, h.leave), /session change/);
      await h.depart(home, "forget", h.leave);
      await h.writing(other, async () => {
        h.actions.push("other");
      });
      throw Error("failed");
    }),
    /failed/,
  );
  await h.writing(home, async () => {
    h.actions.push("write");
  });
  assert.deepEqual(h.actions, ["check:" + home, "other", "write"]);
});
