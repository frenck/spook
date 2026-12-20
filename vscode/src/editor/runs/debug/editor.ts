import { confirmationAddress } from "../../../connection/home.ts";
import {
  commands,
  debug,
  DebugAdapterInlineImplementation,
  window,
  workspace,
  type ExtensionContext,
  type Uri,
} from "vscode";
import type { Remote } from "../../../connection/session.ts";
import type { Draft } from "../../drafts/draft.ts";
import { debugAdapter } from "./adapter.ts";
import { attach } from "./session.ts";
import { debugSource } from "./source.ts";

const enabled = () =>
  workspace.isTrusted &&
  workspace.getConfiguration("spook").get("debug.enabled", false);

export function registerDebugger(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
) {
  type Adapter = ReturnType<typeof debugAdapter>;
  let pending: { nonce: string; create: () => Promise<Adapter> } | undefined;
  let active: Adapter | undefined;
  let closing: Promise<void> | undefined;
  let busy = false,
    disposed = false;
  let valid: (() => boolean) | undefined;
  function refresh() {
    if (valid && !valid()) active?.dispose();
  }
  async function start() {
    if (
      disposed ||
      !enabled() ||
      busy ||
      active ||
      closing ||
      !debug?.registerDebugAdapterDescriptorFactory
    )
      return;
    const remote = current();
    const document = window.activeTextEditor?.document;
    const draft = document?.uri.scheme === "spook" && lookup(document.uri);
    const unavailable =
      "Open a saved, unchanged Home Assistant automation or script with stored traces. Blueprints and parallel branches are unsupported.";
    if (!remote || !document || !draft)
      return window.showWarningMessage(unavailable);
    const { version, uri } = document;
    const { revision } = draft;
    const clean = () =>
      !disposed &&
      enabled() &&
      current() === remote &&
      !document.isClosed &&
      !document.isDirty &&
      document.version === version &&
      lookup(uri) === draft &&
      !draft.busy &&
      !draft.accessIssue &&
      !draft.conflict &&
      draft.revision === revision;
    const selected = () =>
      clean() && window.activeTextEditor?.document === document;
    busy = true;
    try {
      if (
        !selected() ||
        !(await debugSource(remote, draft, document.getText()))
      )
        return window.showWarningMessage(unavailable);
      if (!selected()) return;
      const choice = "Attach to Test Home";
      if (
        (await window.showWarningMessage(
          `Attach to ${uri.path.split("/").at(-1)} on ${remote.name} (${confirmationAddress(remote.home)})?`,
          {
            modal: true,
            detail:
              "Experimental. Use only a disposable home. Breakpoints are shared across clients and can pause real actions. Detaching resumes paused runs. Losing the last debugger can clear all breakpoints and resume runs. With another client connected, runs can stay paused. Attaching does not start a run.",
          },
          choice,
        )) !== choice ||
        !selected()
      )
        return;
      const nonce = crypto.randomUUID();
      let created = false;
      pending = {
        nonce,
        async create() {
          const source =
            selected() &&
            (await debugSource(remote, draft, document.getText()));
          if (!source || !selected()) throw new Error(unavailable);
          let adapter: Adapter | undefined;
          const link = await attach(
            remote,
            source,
            clean,
            (event) => void adapter?.hit(event),
            (message) => {
              adapter?.dispose();
              void window.showWarningMessage(message);
            },
          );
          if (!clean()) {
            await link.close();
            throw new Error(unavailable);
          }
          valid = clean;
          adapter = debugAdapter(uri, source, link, clean, () => {
            active = undefined;
            valid = undefined;
            closing = link.close().finally(() => {
              closing = undefined;
            });
          });
          active = adapter;
          created = true;
          return adapter;
        },
      };
      try {
        if (
          !(await debug.startDebugging(
            undefined,
            {
              type: "spook",
              request: "attach",
              name: "Home Assistant · " + remote.name,
              nonce,
            },
            { suppressSaveBeforeStart: true, suppressDebugView: false },
          ))
        )
          closeCreated();
      } catch {
        closeCreated();
        void window.showWarningMessage(
          "Could not attach the debugger. Check the saved revision and Home Assistant connection.",
        );
      }
      function closeCreated() {
        if (created) active?.dispose();
      }
    } finally {
      pending = undefined;
      busy = false;
    }
  }
  context.subscriptions.push(
    commands.registerCommand("spook.attachDebugger", start),
    commands.registerCommand("spook.stopDebugRun", () => active?.stop()),
    workspace.onDidChangeTextDocument(refresh),
    workspace.onDidCloseTextDocument(refresh),
    workspace.onDidChangeConfiguration(refresh),
    {
      dispose: () => {
        disposed = true;
        pending = undefined;
        active?.dispose();
      },
    },
  );
  if (debug?.registerDebugAdapterDescriptorFactory)
    context.subscriptions.push(
      debug.registerDebugAdapterDescriptorFactory("spook", {
        async createDebugAdapterDescriptor(session) {
          const approval = pending;
          if (
            !approval ||
            session.configuration.request !== "attach" ||
            session.configuration.nonce !== approval.nonce
          )
            throw new Error(
              "Use Spook: Attach Debugger from a saved automation or script.",
            );
          pending = undefined;
          return new DebugAdapterInlineImplementation(await approval.create());
        },
      }),
    );
  return refresh;
}
