import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import {
  Draft,
  type DocumentRef,
  type Snapshot,
} from "../../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, workspace={};
  export class Range {constructor(start,end){this.start=start;this.end=end}}
  export class WorkspaceEdit {
    edits=[];
    replace(uri,range,text){this.edits.push({uri,range,text})}
  }
`);
const { window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { savedTogether } =
  await import("../../../../src/editor/automations/wrap/together.ts");
hooks.deregister();

const home = "https://one.example/";
const calling = (...ids: string[]) =>
  "alias: Evening\nactions:\n" +
  ids.map((id) => `  - action: script.${id}\n`).join("");
const script = (alias: string, ...ids: string[]) =>
  `alias: ${alias}\nsequence:\n  - delay: 1\n` +
  ids.map((id) => `  - action: script.${id}\n`).join("");

type Doc = TextDocument & { text: string };
type Answer = string | undefined | Error;

// A home and the drafts of it. Saving a script gives it the ID of its name,
// like Home Assistant does.
function house() {
  const drafts = new Map<string, Draft>();
  const docs = new Map<string, Doc>();
  const closed = new Map<
    string,
    { ref: DocumentRef; key: string; snapshot: Snapshot }
  >();
  const inHome = new Set(["light.turn_on", "script.taken"]);
  const order: string[] = [];
  const messages: string[] = [];
  const questions: { message: string; detail: string; yes: string }[] = [];
  const state = {
    answer: true,
    starting: false,
    readable: true,
    onSave: undefined as ((name: string) => Answer) | undefined,
  };

  function openDoc(name: string, draft: Draft, text: string) {
    const doc = {
      uri: { toString: () => name },
      text,
      isDirty: false,
      isClosed: false,
      getText: () => doc.text,
      positionAt: (offset: number) => offset,
      save: async () => true,
    } as unknown as Doc;
    docs.set(name, doc);
    drafts.set(name, draft);
    return doc;
  }

  function draftOf(
    ref: DocumentRef,
    key: string,
    snapshot: Partial<Snapshot> & { text: string },
  ) {
    return new Draft(home, ref, {
      key,
      snapshot: { revision: "", ...snapshot },
    });
  }

  const newScript = (name: string, text: string, calledAs?: string) =>
    openDoc(
      name,
      draftOf({ kind: "script", id: name }, "new:" + name, { text, calledAs }),
      text,
    );

  function closedScript(name: string, text: string, calledAs?: string) {
    closed.set("new:" + name, {
      ref: { kind: "script", id: name },
      key: "new:" + name,
      snapshot: { text, revision: "", calledAs },
    });
  }

  workspace.applyEdit = async ({
    edits,
  }: {
    edits: {
      uri: object;
      range: { start: number; end: number };
      text: string;
    }[];
  }) => {
    for (const { uri, range, text } of [...edits].reverse()) {
      const doc = docs.get(String(uri))!;
      doc.text =
        doc.text.slice(0, range.start) + text + doc.text.slice(range.end);
    }
    return true;
  };
  Object.defineProperty(workspace, "textDocuments", {
    configurable: true,
    get: () => [...docs.values()],
  });
  window.showInformationMessage = async (message: string) => {
    messages.push(message);
  };
  window.showWarningMessage = async (
    message: string,
    options?: { detail: string },
    yes?: string,
  ) => {
    if (!options) return void messages.push(message);
    questions.push({ message, detail: options.detail, yes: yes! });
    return state.answer ? yes : undefined;
  };

  const requests: string[] = [];
  const remote = {
    home,
    name: "One",
    get starting() {
      return state.starting;
    },
    client: {
      async request(command: string) {
        requests.push(command);
        if (!state.readable) throw new Error("No answer");
        const services: Record<string, Record<string, object>> = {};
        for (const id of inHome) {
          const [domain, name] = id.split(".");
          (services[domain] ??= {})[name] = {};
        }
        return services;
      },
    },
  };
  let connected: object | undefined = remote;

  const files = {
    lookup: (uri: object) => drafts.get(String(uri)),
    async copies(
      _home: string,
      _current: () => boolean,
      include: (address: object) => boolean,
    ) {
      return [...closed.values()].filter(include).map((local) => ({
        local: { home, ...local },
        text: local.snapshot.text,
        snapshot: local.snapshot,
      }));
    },
    async reopenLocal({ ref, key }: { ref: DocumentRef; key: string }) {
      const { snapshot } = closed.get(key)!;
      closed.delete(key);
      order.push("open " + ref.id);
      return openDoc(ref.id, draftOf(ref, key, snapshot), snapshot.text);
    },
  };

  const together = savedTogether({
    files,
    current: () => connected,
    async save(doc: Doc, draft: Draft) {
      const alias = /alias: (.*)/.exec(doc.text)![1];
      order.push("save " + alias);
      const answer = state.onSave?.(alias);
      if (answer instanceof Error) throw answer;
      if (state.onSave && answer === undefined) return;
      const key = answer ?? alias.toLowerCase().replaceAll(" ", "_");
      inHome.add("script." + key);
      const { calledAs } = draft;
      drafts.set(
        String(doc.uri),
        new Draft(home, { kind: "script", id: "script." + key }, {
          key,
          revision: "r1",
          config: { alias },
        } as never),
      );
      if (calledAs && calledAs !== key)
        await together.follow(home, calledAs, key);
      return key;
    },
  } as unknown as Parameters<typeof savedTogether>[0]);

  function caller(
    text: string,
    base = "alias: Evening\nactions: []\n",
    name = "Evening",
  ) {
    return openDoc(
      name,
      draftOf({ kind: "automation", id: "automation." + name }, name, {
        text,
        base,
        revision: "r1",
      }),
      text,
    );
  }

  return {
    together,
    drafts,
    docs,
    inHome,
    order,
    messages,
    questions,
    requests,
    state,
    newScript,
    closedScript,
    caller,
    disconnect: () => (connected = undefined),
    // The names of the scripts that went first.
    async before(doc: Doc) {
      const ready = await together.before(
        {
          doc,
          draft: drafts.get(String(doc.uri))!,
          remote: remote as never,
          text: doc.text,
        },
        () => {},
      );
      if (ready) assert.equal(ready.text, doc.text);
      return ready?.saved;
    },
  };
}

test("a call to a draft asks to save both, the script first", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  const doc = home.caller(calling("lights"));

  assert.deepEqual(await home.before(doc), ["Lights"]);
  assert.deepEqual(home.order, ["save Lights"]);
  const [question] = home.questions;
  assert.equal(question.message, "Save “Evening” together with “Lights”?");
  assert.equal(question.yes, "Save Both");
  assert.match(question.detail, /saves “Lights” first/);
});

test("cancel saves nothing at all", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.state.answer = false;

  assert.equal(await home.before(home.caller(calling("lights"))), undefined);
  assert.deepEqual(home.order, []);
  assert.deepEqual(home.messages, []);
});

test("a script that was saved by hand first asks nothing", async () => {
  const home = house();
  home.inHome.add("script.lights");
  const doc = home.caller(calling("lights"));

  assert.deepEqual(await home.before(doc), []);
  assert.deepEqual(home.questions, []);
});

test("nothing is asked of the home when no call is new", async () => {
  const home = house();
  const text = calling("long_gone");
  assert.deepEqual(await home.before(home.caller(text + "# Hi\n", text)), []);
  assert.deepEqual(home.requests, []);
});

test("a script that is not accepted keeps the automation out of the home", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.state.onSave = () => new Error("This is not a valid delay.");

  await assert.rejects(home.before(home.caller(calling("lights"))), {
    message:
      "“Lights” was not saved, so “Evening” was not saved either. Both are still drafts in VS Code. This is not a valid delay.",
  });
  assert.deepEqual(home.order, ["save Lights"]);
  assert.equal(home.drafts.get("lights")!.busy, false);
});

test("a no to a question about the script says that both are drafts", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.state.onSave = () => undefined;

  assert.equal(await home.before(home.caller(calling("lights"))), undefined);
  assert.match(home.messages[0], /Both are still drafts in VS Code/);
});

test("without a clear answer about the script, nobody claims to know", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  const doc = home.caller(calling("lights"));
  home.state.onSave = () => {
    home.drafts.get("lights")!.revision = "creating";
    return new Error("Disconnected");
  };
  await assert.rejects(
    home.before(doc),
    /“Evening” was not saved\. Spook does not know whether One has “Lights” now/,
  );

  // And it is never sent again from here.
  home.questions.length = 0;
  await assert.rejects(home.before(doc), /does not know whether One has/);
  assert.deepEqual(home.order, ["save Lights"]);
  assert.deepEqual(home.questions, []);
});

test("an answer that got lost, for a script that did arrive, is no obstacle", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.drafts.get("lights")!.revision = "creating";
  home.inHome.add("script.lights");

  assert.deepEqual(await home.before(home.caller(calling("lights"))), []);
  assert.deepEqual(home.order, []);
});

test("a script with another name now is called by the ID it got", async () => {
  const home = house();
  home.newScript("lights", script("Evening lights"), "lights");
  const doc = home.caller(calling("lights", "taken"));

  assert.deepEqual(await home.before(doc), ["Evening lights"]);
  assert.equal(doc.text, calling("evening_lights", "taken"));
  assert.match(
    home.messages[0],
    /The call in “Evening” is script\.evening_lights now\. That is the ID/,
  );
});

test("the other draft follows when the script is saved by hand", async () => {
  const { caller, together } = house();
  const text = calling("lights");
  const doc = caller(text);
  // This one already called it, so it means something else.
  const other = caller(text + "# Hi\n", text, "Morning");

  await together.follow(home, "lights", "lamps");
  assert.equal(doc.text, calling("lamps"));
  assert.equal(other.text, text + "# Hi\n");
});

test("a call that cannot be changed stops the automation", async () => {
  const home = house();
  home.newScript("lights", script("Evening lights"), "lights");
  workspace.applyEdit = async () => false;

  await assert.rejects(
    home.before(home.caller(calling("lights"))),
    /One now has “Evening lights”\. The call in “Evening” is still script\.lights, but the new script got the ID script\.evening_lights/,
  );
});

test("the draft of a script without a tab is saved too", async () => {
  const home = house();
  home.closedScript("lights", script("Lights"), "lights");

  assert.deepEqual(await home.before(home.caller(calling("lights"))), [
    "Lights",
  ]);
  assert.deepEqual(home.order, ["open lights", "save Lights"]);
});

test("steps that went to two scripts are one question", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.newScript("music", script("Music"), "music");

  assert.deepEqual(
    await home.before(home.caller(calling("lights", "music", "lights"))),
    ["Lights", "Music"],
  );
  assert.equal(home.questions.length, 1);
  assert.equal(
    home.questions[0].message,
    "Save “Evening” together with “Lights” and “Music”?",
  );
  assert.equal(home.questions[0].yes, "Save All");
});

test("when the second script fails, it says that the first one is there", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.newScript("music", script("Music"), "music");
  home.state.onSave = (name) =>
    name === "Music" ? new Error("Not valid.") : "lights";

  await assert.rejects(
    home.before(home.caller(calling("lights", "music"))),
    /^Error: One now has “Lights”\. “Music” was not saved, so “Evening” was not saved either\./,
  );
});

test("a new script that calls a new script goes after it", async () => {
  const home = house();
  home.newScript("lights", script("Lights", "lamp"), "lights");
  // Two that call each other must not go round forever.
  home.newScript("lamp", script("Lamp", "lights"), "lamp");

  await home.before(home.caller(calling("lights")));
  assert.deepEqual(home.order, ["save Lamp", "save Lights"]);
});

test("a script draft that was thrown away is said to be missing", async () => {
  const home = house();
  const doc = home.caller(calling("lights"));
  assert.deepEqual(await home.before(doc), []);
  const [question] = home.questions;
  assert.equal(question.message, "This calls a script that does not exist.");
  assert.match(
    question.detail,
    /“Evening” calls script\.lights\. One does not have that\./,
  );
  assert.equal(question.yes, "Save Anyway");

  home.state.answer = false;
  assert.equal(await home.before(doc), undefined);
});

test("nothing is said to be missing when the home could not tell", async () => {
  for (const state of [{ readable: false }, { starting: true }]) {
    const home = house();
    Object.assign(home.state, state);
    assert.deepEqual(await home.before(home.caller(calling("lights"))), []);
    assert.deepEqual(home.questions, []);
  }
});

test("an ID that the home has given away stops it before anything is sent", async () => {
  const home = house();
  home.newScript("lights", script("Taken"), "lights");

  await assert.rejects(
    home.before(home.caller(calling("lights"))),
    /“Evening” was not saved: One already has another script with the ID script\.taken/,
  );
  assert.deepEqual(home.order, []);
});

test("a new script that only shares its name with one of the home stays out of it", async () => {
  const home = house();
  home.newScript("copy", script("Taken"));

  assert.deepEqual(await home.before(home.caller(calling("taken"))), []);
  assert.deepEqual(home.questions, []);
  assert.deepEqual(home.order, []);
});

test("without a link, the name of a draft tells which script it is", async () => {
  const home = house();
  home.newScript("lights", script("Lights"));

  assert.deepEqual(await home.before(home.caller(calling("lights"))), [
    "Lights",
  ]);
});

test("a connection that drops after the script says where both are", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.state.onSave = () => {
    home.disconnect();
    return "lights";
  };

  await assert.rejects(
    home.before(home.caller(calling("lights"))),
    /^Error: One now has “Lights”\. “Evening” was not saved: the draft or connection changed\./,
  );
});

test("somebody who works on the script right now is not interrupted", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.drafts.get("lights")!.busy = true;

  await assert.rejects(
    home.before(home.caller(calling("lights"))),
    /An operation is already in progress/,
  );
  assert.deepEqual(home.order, []);
  assert.equal(home.drafts.get("lights")!.busy, true);
});

test("an edit to the automation while its script is saved stops it", async () => {
  const home = house();
  home.newScript("lights", script("Evening lights"), "lights");
  home.newScript("music", script("Music"), "music");
  const doc = home.caller(calling("lights", "music"));
  home.state.onSave = () => {
    doc.text = doc.text.replace("alias: Evening", "alias: Night");
    return "evening_lights";
  };

  await assert.rejects(
    home.before(doc),
    /^Error: One now has “Evening lights”\. “Evening” was not saved: the draft or connection changed\./,
  );
  // The next script waits too, because nobody agreed to this automation.
  assert.deepEqual(home.order, ["save Evening lights"]);
});

test("a call that could not follow stops the script it is in", async () => {
  const renamed = () => {
    const home = house();
    home.newScript("lights", script("Lights", "lamp"), "lights");
    home.newScript("lamp", script("Renamed"), "lamp");
    return home;
  };

  const works = renamed();
  await works.before(works.caller(calling("lights")));
  assert.deepEqual(works.order, ["save Renamed", "save Lights"]);
  assert.equal(works.docs.get("lights")!.text, script("Lights", "renamed"));

  const fails = renamed();
  workspace.applyEdit = async () => false;
  await assert.rejects(
    fails.before(fails.caller(calling("lights"))),
    /^Error: One now has “Renamed”\. “Lights” was not saved, so “Evening” was not saved either\. .*The call in “Lights” is still script\.lamp, but the new script got the ID script\.renamed/,
  );
  assert.deepEqual(fails.order, ["save Renamed"]);
});

test("a script that changed after the question is not saved unseen", async () => {
  const home = house();
  home.newScript("lights", script("Lights"), "lights");
  home.newScript("music", script("Music"), "music");
  home.state.onSave = () => {
    home.docs.get("music")!.text = script("Music", "nowhere");
    return "lights";
  };

  await assert.rejects(
    home.before(home.caller(calling("lights", "music"))),
    /“Music” was not saved, so “Evening” was not saved either\..*The draft changed\./,
  );
  assert.deepEqual(home.order, ["save Lights"]);
});

test("the data of an event stays as it is when a script gets another ID", async () => {
  const { caller, together } = house();
  const event =
    "  - event: demo\n    event_data:\n      action: script.lights\n";
  const doc = caller(calling("lights") + event);

  await together.follow(home, "lights", "lamps");
  assert.equal(doc.text, calling("lamps") + event);
});
