import { type TextDocument, window, workspace, WorkspaceEdit } from "vscode";

import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { listText, t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { calledScripts, withOtherId } from "../automations/wrap/calls.ts";
import { scriptId } from "../automations/wrap/script.ts";
import { knownActions } from "../home/action-catalog.ts";
import { SpookTooOld } from "../too-old.ts";
import { draftTitle } from "../workspace/changes/title.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { editorText } from "../workspace/editor-text.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { DocumentRef, Draft, Snapshot } from "./draft.ts";
import { stage } from "./stage.ts";

// A draft can call a script that is only a draft itself. Saved alone, it would
// call nothing. So they go to the home together: the script first.

type Host = {
  files: Pick<DraftFiles, "copies" | "lookup" | "reopenLocal">;
  current: () => Remote | undefined;
  // Gives the key of a new script. Nothing when the person said no to it.
  save: (doc: TextDocument, draft: Draft) => Promise<string | undefined>;
};

type DraftText = {
  key: string;
  name: string;
  text: string;
  // The text this draft started from.
  original?: string;
  calledAs?: string;
  // It was sent before, and there was no answer.
  sent: boolean;
  edited: number;
  open: () => Promise<TextDocument>;
};

// A script with the ID that another draft calls it by.
type CalledScript = DraftText & { id: string };

// The call of a script that got another ID than it was called by.
type NewId = { from: string; to: string };

type Caller = { doc: TextDocument; draft: Draft; remote: Remote; text: string };

const callsIn = (text: string) =>
  new Set(calledScripts(text).map(({ id }) => id));

function titled(text: string, { kind, id }: DocumentRef) {
  return draftTitle(text, kind) ?? displayName(id, "");
}

export function savedTogether({ files, current, save }: Host) {
  // The drafts of a home, open or not, with the text the person sees of them.
  async function draftsOf(home: string, kinds: DocumentRef["kind"][]) {
    const found = new Map<string, DraftText>();
    function add(
      ref: DocumentRef,
      key: string,
      { text, base, calledAs, revision, edited = 0 }: Snapshot,
      open: DraftText["open"],
    ) {
      found.set(ref.kind + " " + key, {
        key,
        name: titled(text, ref),
        text,
        original: base,
        calledAs,
        sent: revision === "creating",
        edited,
        open,
      });
    }

    const copies = await files.copies(
      home,
      () => current()?.home === home,
      ({ ref }) => kinds.includes(ref?.kind),
    );
    for (const { local, snapshot } of copies)
      if (snapshot)
        add(local.ref, local.key, snapshot, () => files.reopenLocal(local));

    for (const doc of workspace.textDocuments ?? []) {
      const draft = files.lookup(doc.uri);
      if (draft?.home !== home || !kinds.includes(draft.kind)) continue;
      const { ref, key, original, calledAs, revision, edited } = draft;
      const text = doc.getText();
      if (text !== original)
        add(
          ref,
          key,
          { text, base: original, calledAs, revision, edited },
          () => Promise.resolve(doc),
        );
    }
    return [...found.values()];
  }

  // What these texts call that is only a draft, deepest first, and what they
  // call that is nowhere.
  function planOf(
    { draft, text }: Caller,
    scripts: DraftText[],
    known?: ReadonlySet<string>,
  ) {
    const inHome = (id: string) => known?.has("script." + id);
    function draftFor(id: string) {
      return (
        scripts.find((script) => script.calledAs === id) ??
        // Without that, only the name can tell. It never can for a script the
        // home has, like the one that the person made a copy of.
        scripts.find(
          ({ calledAs, name }) =>
            !calledAs && inHome(id) === false && scriptId(name) === id,
        )
      );
    }

    const chain: CalledScript[] = [];
    const nowhere = new Map<string, string[]>();
    const seen = new Set([draft.key]);
    function follow(name: string, text: string, original = "") {
      const before = callsIn(original);
      for (const id of callsIn(text)) {
        const script = draftFor(id);
        // The answer to an earlier save got lost, but it did arrive.
        if (script?.sent && inHome(id)) continue;
        if (script) {
          if (seen.has(script.key)) continue;
          seen.add(script.key);
          follow(script.name, script.text);
          chain.push({ ...script, id });
        } else if (inHome(id) === false && !before.has(id))
          nowhere.set(name, [...(nowhere.get(name) ?? []), "script." + id]);
      }
    }
    follow(titled(text, draft.ref), text, draft.original);
    return { chain, nowhere };
  }

  // A yes to one that calls something that does not exist.
  async function callsNothing(remote: Remote, nowhere: Map<string, string[]>) {
    const anyway = t("Save Anyway");
    const lines = Array.from(nowhere, ([name, scripts]) =>
      t(
        "“{0}” calls {1}. {2} does not have that.",
        name,
        listText(scripts),
        homeName(remote),
      ),
    );
    return (
      (await window.showWarningMessage(
        t("This calls a script that does not exist."),
        {
          modal: true,
          detail: [
            ...lines,
            t("The call fails until there is a script with that ID."),
          ].join("\n"),
        },
        anyway,
      )) === anyway
    );
  }

  async function agreed(remote: Remote, name: string, chain: DraftText[]) {
    const names = chain.map((script) => script.name);
    const yes = chain.length > 1 ? t("Save All") : t("Save Both");
    return (
      (await window.showWarningMessage(
        t("Save “{0}” together with {1}?", name, quoted(names)),
        {
          modal: true,
          detail: t(
            "“{0}” calls what {1} does not have yet. Spook saves {2} first, and “{0}” only after that worked.",
            name,
            homeName(remote),
            quoted(names),
          ),
        },
        yes,
      )) === yes
    );
  }

  // Why one of them cannot be saved, for as far as that is clear before it is
  // tried.
  function inTheWay(
    remote: Remote,
    name: string,
    chain: DraftText[],
    known?: ReadonlySet<string>,
  ) {
    const home = homeName(remote);
    for (const script of chain) {
      if (script.sent) return unsure(home, name, script.name);
      const id = scriptId(script.name);
      if (id && known?.has("script." + id))
        return t(
          "“{0}” was not saved: {1} already has another script with the ID {2}. Give “{3}” another name, or discard its draft to use the one that is there.",
          name,
          home,
          "script." + id,
          script.name,
        );
    }
  }

  function unsure(home: string, name: string, script: string) {
    return t(
      "“{0}” was not saved. Spook does not know whether {1} has “{2}” now, because there was no clear answer to saving it. Look for it in Home Assistant before you save it again.",
      name,
      home,
      script,
    );
  }

  // Everything that has to be there before this draft can be saved. It says
  // whether the draft can go now, which scripts were saved for it, and the text
  // that can go: the reviewed one, with the IDs that those scripts got.
  async function before(
    caller: Caller,
    check: () => void,
  ): Promise<{ saved: string[]; text: string } | undefined> {
    const { doc, draft, remote, text } = caller;
    const asIs = { saved: [], text };
    const calls = [...callsIn(text)];
    if (!calls.length) return asIs;

    const scripts = (await draftsOf(remote.home, ["script"]))
      .filter(({ key }) => key.startsWith("new:"))
      .sort((a, b) => b.edited - a.edited);
    check();
    const original = callsIn(draft.original ?? "");
    if (!scripts.length && calls.every((id) => original.has(id))) return asIs;

    // A home that still starts does not have everything yet.
    // Without the list, no call is said to go nowhere.
    const raw = remote.starting
      ? undefined
      : await remote.client.request("get_services").catch(() => undefined);
    check();
    const known = knownActions(raw);
    const { chain, nowhere } = planOf(caller, scripts, known);
    const name = titled(text, draft.ref);

    if (nowhere.size) {
      if (!(await callsNothing(remote, nowhere))) return;
      check();
    }
    if (!chain.length) return asIs;
    const problem = inTheWay(remote, name, chain, known);
    if (problem) throw new Error(problem);
    if (!(await agreed(remote, name, chain))) return;
    check();

    const saved: string[] = [];
    const newIds: NewId[] = [];
    let expected = text;
    for (const script of chain) {
      const key = await saveFirst(remote, name, script, saved, newIds);
      if (key === undefined) return;
      saved.push(script.name);

      const { id } = script;
      if (id !== key) {
        if (callsIn(doc.getText()).has(id))
          throw new Error(
            inHomeNow(remote, saved) + " " + stillCalls([name], id, key),
          );
        newIds.push({ from: id, to: key });
        expected = withOtherId(expected, id, key);
      }

      // Anything else that changed meanwhile is not what the person said yes
      // to.
      if (
        current() !== remote ||
        files.lookup(doc.uri) !== draft ||
        doc.getText() !== expected
      )
        throw new Error(
          inHomeNow(remote, saved) +
            " " +
            t(
              "“{0}” was not saved: the draft or connection changed. Save it again.",
              name,
            ),
        );
    }
    return { saved, text: expected };
  }

  // Never sent twice from here. What is not sure stops all of it.
  async function saveFirst(
    remote: Remote,
    name: string,
    script: CalledScript,
    saved: string[],
    newIds: NewId[],
  ) {
    const already = saved.length ? inHomeNow(remote, saved) + " " : "";
    let draft: Draft | undefined;
    try {
      const doc = await script.open();
      draft = files.lookup(doc.uri);
      if (!draft) throw new Error(t("This draft is no longer saved locally."));
      if (draft.busy)
        throw new Error(
          t("An operation is already in progress for this draft."),
        );
      checkUnchanged(script, doc.getText(), newIds);
      draft.busy = true;
      try {
        const key = await save(doc, draft);
        if (key !== undefined) return key;
      } finally {
        draft.busy = false;
      }
    } catch (error) {
      if (error instanceof SpookTooOld) throw error;
      const why = messageOf(error, "");
      throw new Error(
        already +
          (draft?.revision === "creating"
            ? unsure(homeName(remote), name, script.name)
            : t(
                "“{0}” was not saved, so “{1}” was not saved either. Both are still drafts in VS Code.",
                script.name,
                name,
              )) +
          " " +
          why,
      );
    }
    void window.showInformationMessage(
      already +
        t(
          "“{0}” was not saved, so “{1}” was not saved either. Both are still drafts in VS Code.",
          script.name,
          name,
        ),
    );
  }

  // It can call a script that was saved just now under another ID, and the
  // person can have edited it since the question.
  function checkUnchanged(script: CalledScript, text: string, newIds: NewId[]) {
    const now = callsIn(text);
    let expected = script.text;
    for (const { from, to } of newIds) {
      if (now.has(from)) throw new Error(stillCalls([script.name], from, to));
      expected = withOtherId(expected, from, to);
    }
    if (editorText(text) !== editorText(expected))
      throw new Error(
        t("The draft changed. Save again to publish the latest edit."),
      );
  }

  function inHomeNow(remote: Remote, saved: string[]) {
    return t("{0} now has {1}.", homeName(remote), quoted(saved));
  }

  // The name of a script can change between moving steps to it and saving it.
  // The home makes the ID of the name, so then it is not the one that is called.
  async function follow(home: string, from: string, to: string) {
    const changed: string[] = [];
    const left: string[] = [];
    // Without an answer here, saving the other draft says what is wrong.
    const drafts = await draftsOf(home, ["automation", "script"]).catch(
      () => [],
    );
    for (const kept of drafts) {
      // What the home already had is about something else.
      if (callsIn(kept.original ?? "").has(from)) continue;
      if (!callsIn(kept.text).has(from)) continue;
      const done = await retarget(kept, from, to).catch(() => false);
      (done ? changed : left).push(kept.name);
    }

    if (changed.length)
      void window.showInformationMessage(
        t(
          "The call in {0} is {1} now. That is the ID the new script got.",
          quoted(changed),
          "script." + to,
        ),
      );
    if (left.length) void window.showWarningMessage(stillCalls(left, from, to));
  }

  async function retarget(kept: DraftText, from: string, to: string) {
    const doc = await kept.open();
    // A person who is still typing decides when that is kept.
    const typing = doc.isDirty;
    const edit = new WorkspaceEdit();
    for (const call of calledScripts(doc.getText()))
      if (call.id === from)
        edit.replace(doc.uri, rangeOf(doc, call), "script." + to);
    if (!(await workspace.applyEdit(edit))) return false;
    return typing || (await stage(doc));
  }

  return { before, follow, inHomeNow };
}

function stillCalls(names: string[], from: string, to: string) {
  return t(
    "The call in {0} is still {1}, but the new script got the ID {2}. Change that before you save.",
    quoted(names),
    "script." + from,
    "script." + to,
  );
}

function quoted(names: string[]) {
  return listText(names.map((name) => t("“{0}”", name)));
}
