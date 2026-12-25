import assert from "node:assert/strict";
import test from "node:test";

import {
  Draft,
  type EditorAPI,
  entityReference,
  identity,
  type ManagedDocument,
  parseDraft,
  render,
} from "../../../src/editor/drafts/draft.ts";

const home = "https://one.example/";
const entity = entityReference("automation.hallway");
const stored: ManagedDocument = {
  key: "123",
  ownership: "managed",
  config: {
    alias: "Hallway",
    actions: [{ action: "light.turn_on", data: { brightness_pct: 100 } }],
  },
  revision: "A",
};
const proposed = render(stored.config).replace("100", "10");

function api(overrides: Partial<EditorAPI> = {}): EditorAPI {
  return {
    async choose() {
      return { home, ref: entity };
    },
    async open() {
      return stored;
    },
    async save() {
      assert.fail("Unexpected save");
    },
    ...overrides,
  };
}

test("document identity belongs to a home and stored ID", async () => {
  const id = await identity(home, "automation", "123");
  assert.equal(id, await identity(home, "automation", "123"));
  assert.notEqual(id, await identity(home, "automation", "12"));
  assert.notEqual(
    id,
    await identity("https://two.example/", "automation", "123"),
  );
});

test("render automation strings without altering scalar types or multiline templates", () => {
  const config = {
    ...stored.config,
    mode: "on",
    description: "{{ 'yes' }}\nnext\n",
    variables: { state: "true", number: "001" },
  };
  assert.deepEqual(parseDraft(render(config)), config);
});

test("text of only spaces, tabs and line breaks opens as it was saved", () => {
  for (const blank of ["  \n", "  \n\n", " \n  \n", "  \n\t\n", "\n  \n"]) {
    const config = { alias: blank, actions: [{ variables: { text: blank } }] };
    assert.deepEqual(parseDraft(render(config)), config);
  }
});

test("a line of one space in long quoted text does not gain a backslash", () => {
  const description = "{% if is_state('light.hall', 'on') %}\n \n  on\n  ";
  const config = { description, actions: [] };
  assert.deepEqual(parseDraft(render(config)), config);
});

test("invalid or lossy drafts do not reach the server", async () => {
  const draft = new Draft(home, entity, stored);
  const localOnly = api({
    async open() {
      assert.fail("Unexpected read");
    },
  });
  for (const text of [
    "- item",
    "null",
    "alias: [",
    "foo: 1\nfoo: 2",
    "value: !secret x",
    "id: 456",
    "foo: .inf",
    "foo: 9007199254740993",
    "a: &a 1\nb: *a",
  ]) {
    draft.text = text;
    await assert.rejects(draft.publish(localOnly, text));
    assert.deepEqual(draft.snapshot, { text, revision: "A" });
  }
});

test("a locally staged edit retains its original revision after reopening or comparing", async () => {
  const draft = new Draft(home, entity, stored);
  assert.equal(draft.snapshot, undefined);
  draft.text = proposed;
  const newer = { ...stored, revision: "B" };
  const restored = new Draft(home, entity, newer, draft.snapshot);
  const other = api({
    async open() {
      return newer;
    },
  });
  assert.equal(await restored.remote(other), newer);
  await assert.rejects(restored.publish(other, proposed), /changed/);
  assert.deepEqual(restored.snapshot, { text: proposed, revision: "A" });
  restored.reset(newer);
  assert.equal(restored.snapshot, undefined);
  assert.equal(restored.revision, "B");
});

test("an entity pointing at another automation cannot redirect a write", async () => {
  const draft = new Draft(home, entity, stored);
  await assert.rejects(
    draft.publish(
      api({
        async open() {
          return { ...stored, key: "other" };
        },
      }),
      proposed,
    ),
    /different automation/,
  );
});

test("an edit during a save stays local against the newly saved revision", async () => {
  const draft = new Draft(home, entity, stored);
  draft.text = proposed;
  const later = "alias: Edited during save\n";
  const result = await draft.publish(
    api({
      async save(...args) {
        assert.deepEqual(args, [
          home,
          "automation",
          "123",
          "A",
          parseDraft(proposed),
        ]);
        draft.text = later;
        return { revision: "B", loaded: true, load_error: null };
      },
    }),
    proposed,
  );
  assert.equal(result.loaded, true);
  assert.deepEqual(draft.snapshot, { text: later, revision: "B" });
});

test("a lost response cannot silently rebase or retry a write", async () => {
  const draft = new Draft(home, entity, stored);
  draft.text = proposed;
  let latest = stored;
  let writes = 0;
  const remote = api({
    async open() {
      return latest;
    },
    async save() {
      writes++;
      latest = { ...stored, revision: "B" };
      throw new Error("Disconnected");
    },
  });
  await assert.rejects(draft.publish(remote, proposed), /Disconnected/);
  await assert.rejects(draft.publish(remote, proposed), /changed/);
  assert.equal(writes, 1);
  assert.deepEqual(draft.snapshot, { text: proposed, revision: "A" });
});

test("a saved automation that failed to load advances the storage revision", async () => {
  const draft = new Draft(home, entity, stored);
  draft.text = proposed;
  const result = await draft.publish(
    api({
      async save() {
        return { revision: "B", loaded: false, load_error: "Reload failed" };
      },
    }),
    proposed,
  );
  assert.equal(result.load_error, "Reload failed");
  assert.equal(draft.revision, "B");
  assert.equal(draft.snapshot, undefined);
});

test("script drafts have separate recovery keys and save their sequence under the original key", async () => {
  assert.notEqual(
    await identity(home, "script", stored.key),
    await identity(home, "automation", stored.key),
  );
  const script = {
    ...stored,
    config: { sequence: [{ action: "light.turn_off" }] },
  };
  const draft = new Draft(home, entityReference("script.hallway"), script);
  draft.text = draft.text.replace("turn_off", "turn_on");
  await draft.publish(
    api({
      async open(_, id) {
        assert.deepEqual(id, entityReference("script.hallway"));
        return script;
      },
      async save(...args) {
        assert.deepEqual(args, [
          home,
          "script",
          stored.key,
          stored.revision,
          { sequence: [{ action: "light.turn_on" }] },
        ]);
        return { revision: "B", loaded: true, load_error: null };
      },
    }),
    draft.text,
  );
  assert.equal(draft.snapshot, undefined);
});

test("dashboard edits preserve opaque card data, view order and root IDs", async () => {
  const ref = { kind: "dashboard", id: "test-home" } as const;
  const custom = {
    type: "custom:unfamiliar",
    options: {
      numeric: "001",
      flag: false,
      items: [null, 1, "off"],
      body: "one\ntwo\n",
    },
  };
  const config = {
    id: "owned-by-dashboard",
    views: [
      { title: "Before", cards: [custom] },
      { title: "Second", cards: [] },
    ],
  };
  const item = { ...stored, config };
  const draft = new Draft(home, ref, item);
  const text = draft.text.replace("Before", "After");
  await draft.publish(
    api({
      async open(_, target) {
        assert.deepEqual(target, ref);
        return item;
      },
      async save(_, kind, key, revision, value) {
        assert.equal(kind, "dashboard");
        assert.equal(key, item.key);
        assert.equal(revision, item.revision);
        assert.deepEqual(value, {
          ...config,
          views: [{ title: "After", cards: [custom] }, config.views[1]],
        });
        return { revision: "next", loaded: true, load_error: null };
      },
    }),
    text,
  );
  assert.notEqual(
    await identity(home, "dashboard", item.key),
    await identity(home, "script", item.key),
  );
});

test("recover the merge base offline and guard the next save with the reviewed revision", async () => {
  const draft = new Draft(home, entity, stored);
  draft.text = proposed;
  const restored = new Draft(home, entity, {
    key: stored.key,
    snapshot: JSON.parse(JSON.stringify(draft.recovery)),
  });
  assert.equal(restored.original, render(stored.config));
  const updated = {
    ...stored,
    revision: "B",
    config: { ...stored.config, mode: "queued" },
  };
  restored.receive(updated, proposed, false);
  assert.equal(restored.conflict, true);
  const merged = proposed + "mode: queued\n";
  restored.rebase(updated, merged);
  assert.equal(restored.conflict, false);
  assert.equal(restored.recovery?.base, render(updated.config));
  assert.equal(restored.recovery?.revision, "B");
  await assert.rejects(restored.publish(api(), merged), { code: "conflict" });
  assert.equal(restored.conflict, true);
  assert.equal(restored.text, merged);
  assert.throws(() => restored.rebase({ ...stored, key: "other" }, proposed));
});

test("successful save history is opt-in and never enters draft recovery", async () => {
  for (const keep of [undefined, false, true]) {
    const draft = new Draft(home, entity, stored);
    draft.text = proposed;
    let latest = stored;
    const remote = api({
      async open() {
        return latest;
      },
      async save() {
        latest = { ...stored, revision: "B", config: parseDraft(proposed) };
        return { revision: "B", loaded: true, load_error: null };
      },
    });
    await draft.publish(
      remote,
      proposed,
      undefined,
      keep === undefined
        ? undefined
        : () => {
            assert.equal(latest.revision, "B");
            return keep;
          },
    );
    assert.equal(draft.hasPrevious, !!keep);
    assert.equal(draft.recovery, undefined);
    if (!keep) continue;
    assert.deepEqual((await draft.reviewPrevious(remote)).previous, {
      revision: "A",
      text: render(stored.config),
    });
    draft.text = "alias: Newer edit\n";
    assert.deepEqual(draft.snapshot, { text: draft.text, revision: "B" });
    assert.deepEqual(draft.recovery, {
      text: draft.text,
      revision: "B",
      base: proposed,
    });
    draft.forgetSuccessfulRevision();
    assert.equal(draft.hasPrevious, false);
  }
});

test("successful save history requires a changed revision and expires on reset or remote change", async () => {
  for (const action of ["unchanged", "reset", "receive", "review"]) {
    const draft = new Draft(home, entity, stored);
    const unchanged = action === "unchanged";
    if (!unchanged) draft.text = proposed;
    const remote = api({
      async save() {
        return {
          revision: unchanged ? "A" : "B",
          loaded: true,
          load_error: null,
        };
      },
    });
    await draft.publish(remote, draft.text, undefined, () => true);
    assert.equal(draft.hasPrevious, !unchanged);
    if (action === "reset")
      draft.reset({ ...stored, revision: "B", config: parseDraft(proposed) });
    if (action === "receive") draft.receive(stored, proposed, false);
    if (action === "review")
      await assert.rejects(draft.reviewPrevious(remote), /changed/);
    assert.equal(draft.hasPrevious, false);
  }
});

test("the history can give the previous version back, for the same save only", () => {
  const previous = { text: "alias: Before\n", revision: "0" };
  const draft = new Draft(home, entity, stored);
  assert.equal(draft.recallPrevious(previous, "B"), false);
  assert.equal(draft.hasPrevious, false);
  assert.equal(draft.recallPrevious(previous, "A"), true);
  assert.equal(draft.hasPrevious, true);
  assert.equal(draft.recallPrevious({ ...previous, text: "" }, "A"), false);
  // It says nothing about edits, so there is nothing to recover.
  assert.equal(draft.recovery, undefined);
  assert.equal(draft.snapshot, undefined);
});

test("review a partial save without replaying it or overwriting newer edits", async () => {
  const draft = new Draft(home, entity, stored);
  draft.text = proposed;
  let latest = stored;
  let writes = 0;
  const remote = api({
    async open() {
      return latest;
    },
    async save() {
      writes++;
      latest = { ...stored, revision: "B", config: parseDraft(proposed) };
      return { revision: "B", loaded: false, load_error: "Reload failed" };
    },
  });
  await draft.publish(remote, proposed);
  draft.forgetSuccessfulRevision();
  assert.equal(draft.hasPrevious, true);
  assert.equal(draft.recovery?.previous?.revision, "A");
  const review = await draft.reviewPrevious(remote);
  assert.deepEqual(review.previous, {
    revision: "A",
    text: render(stored.config),
  });
  assert.equal(review.saved.revision, "B");
  draft.text = "alias: Local\n";
  await assert.rejects(draft.reviewPrevious(remote), /local changes/);
  draft.text = proposed;
  latest = { ...latest, key: "replaced" };
  await assert.rejects(draft.reviewPrevious(remote), /different automation/);
  latest = { ...stored, revision: "C" };
  await assert.rejects(draft.reviewPrevious(remote), /changed/);
  assert.equal(writes, 1);
  assert.equal(draft.text, proposed);
  draft.reset(latest);
  assert.equal(draft.recovery, undefined);
});

test("a conflict after preflight leaves the original and local automation available for review", async () => {
  for (const code of ["conflict", "timeout", "invalid_config"]) {
    const draft = new Draft(home, entity, stored);
    draft.text = proposed;
    const failure = Object.assign(new Error("Save rejected"), { code });
    let writes = 0;
    const remote = api({
      async save(_home, _kind, _key, revision) {
        writes++;
        assert.equal(revision, stored.revision);
        throw failure;
      },
    });
    await assert.rejects(
      draft.publish(remote, proposed),
      (error) => error === failure,
    );
    assert.equal(writes, 1);
    assert.equal(draft.conflict, code === "conflict");
    assert.equal(draft.original, render(stored.config));
    assert.deepEqual(draft.snapshot, {
      text: proposed,
      revision: stored.revision,
    });
  }
});

test("draft errors give a location without copying YAML or tag names into notifications", () => {
  for (const invalid of [
    "value: [PRIVATE_SENTINEL}",
    "value: !PRIVATE_SENTINEL test",
  ]) {
    assert.throws(() => parseDraft("alias: Test\r\n" + invalid), {
      message:
        /^Check the YAML at line 2, column [1-9]\d*\. See Problems for details\.$/,
    });
  }
});

test("merging the saved document into a CRLF buffer leaves no pending edits", () => {
  const draft = new Draft(home, entity, stored);
  const text = render(stored.config).replaceAll("\n", "\r\n");
  draft.rebase({ ...stored, revision: "B" }, text);
  assert.equal(draft.original, text);
  assert.equal(draft.snapshot, undefined);
});

test("formatting-only saves preserve the previous revision", async () => {
  for (const loaded of [true, false]) {
    const draft = new Draft(home, entity, stored);
    let latest = stored;
    const remote = api({
      async open() {
        return latest;
      },
      async save() {
        latest = { ...stored, revision: "B", config: parseDraft(proposed) };
        return { revision: "B", loaded, load_error: null };
      },
    });
    draft.text = proposed;
    await draft.publish(remote, draft.text, undefined, () => true);
    draft.text = "# comment\n" + proposed;
    await draft.publish(remote, draft.text, undefined, () => true);
    assert.equal((await draft.reviewPrevious(remote)).previous.revision, "A");
    assert.equal(draft.recovery?.previous?.revision, loaded ? undefined : "A");
  }
});

test("a draft from before Spook wrote quotes has no edits because of them", () => {
  const config = {
    alias: "Hallway",
    triggers: [{ trigger: "state", to: "on" }],
  };
  const before = render(config).replace('"on"', "on");
  const saved = { ...stored, config };

  const same = new Draft(home, entity, saved, { text: before, revision: "A" });
  assert.equal(same.original, before);
  assert.equal(same.snapshot, undefined);

  const edited = before.replace("Hallway", "Landing");
  const other = new Draft(home, entity, saved, { text: edited, revision: "A" });
  assert.equal(other.original, before);
  assert.equal(other.snapshot?.text, edited);

  // Taking over a newer version that only the quotes tell apart.
  other.rebase({ ...saved, revision: "B" }, before);
  assert.equal(other.snapshot, undefined);

  assert.match(new Draft(home, entity, saved).text, /to: "on"/);
});
