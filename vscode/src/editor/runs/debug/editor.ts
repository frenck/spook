import {
  commands,
  debug,
  DebugAdapterInlineImplementation,
  type DebugConfiguration,
  type ExtensionContext,
  type Position,
  type TextDocument,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName, homeNameAndAddress } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import type { DocumentRef, Draft } from "../../drafts/draft.ts";
import { debugAdapter } from "./adapter.ts";
import { attach } from "./session.ts";
import { type DebugProblem, debugSource } from "./source.ts";

const enabled = () =>
  workspace.isTrusted &&
  workspace.getConfiguration("spook").get("debug.enabled", true);

const remedies = {
  save: ["Save to Home Assistant", "spook.saveDocument"],
  runs: ["Show Recorded Runs (Traces)…", "spook.runHistory"],
  compare: ["Compare with Saved", "spook.compareDocument"],
  resolve: ["Resolve Changes…", "spook.resolveChanges"],
  open: ["Open by Name…", "spook.openDocument"],
  connect: ["Connect…", "spook.connect"],
} as const;

type Counterpart = {
  ref: DocumentRef;
  open: (selected: () => boolean) => Promise<unknown>;
};

export function registerDebugger(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  counterpart?: (
    remote: Remote,
    doc: TextDocument,
    cursor: Position,
  ) => Promise<Counterpart | { message: string } | undefined>,
) {
  type Adapter = ReturnType<typeof debugAdapter>;
  let pending: { nonce: string; create: () => Promise<Adapter> } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function clearApproval() {
    clearTimeout(expiry);
    pending = undefined;
  }
  let attaching = false;
  let active: Adapter | undefined;
  let closing: Promise<void> | undefined;
  let busy = false,
    disposed = false;
  let valid: (() => boolean) | undefined;
  function refresh() {
    if (valid && !valid()) active?.dispose();
  }
  async function start(
    native: boolean,
  ): Promise<DebugConfiguration | undefined> {
    if (
      disposed ||
      !enabled() ||
      busy ||
      attaching ||
      active ||
      closing ||
      !debug?.registerDebugAdapterDescriptorFactory
    )
      return;
    clearApproval();
    const remote = current();
    const editor = window.activeTextEditor;
    const document = editor?.document;
    const version = document?.version;
    const unchanged = () =>
      !disposed &&
      enabled() &&
      current() === remote &&
      window.activeTextEditor?.document === document &&
      !document?.isClosed &&
      document?.version === version;
    async function explain(
      message: string,
      action?: DebugProblem["action"] | "connect",
    ): Promise<undefined> {
      if (!unchanged()) return;
      if (!action) {
        void window.showWarningMessage(message);
        return;
      }
      const [sourceLabel, command] = remedies[action];
      const label = t(sourceLabel);
      if (
        (await window.showWarningMessage(message, label)) !== label ||
        !unchanged()
      )
        return;
      if (action === "open" || action === "connect")
        await commands.executeCommand(command);
      else if (
        document &&
        draft &&
        lookup(document.uri) === draft &&
        draft.revision === revision
      )
        await commands.executeCommand(command, document.uri);
    }
    const draft = document?.uri.scheme === "spook" && lookup(document.uri);
    const revision = draft ? draft.revision : undefined;
    if (!remote)
      return explain(
        t("Connect to Home Assistant before attaching the debugger."),
        "connect",
      );
    if (!document || !editor)
      return explain(
        t("Open a UI-managed automation or script to debug its next run."),
        "open",
      );
    if (!draft) {
      if (document.uri.scheme === "spook")
        return explain(
          t(
            "Reopen the saved automation or script from Home Assistant to debug it.",
          ),
          "open",
        );
      const cursor = editor.selection.active;
      try {
        const match = await counterpart?.(remote, document, cursor);
        const selected = () =>
          unchanged() && editor.selection.active.isEqual(cursor);
        if (!selected()) return;
        if (!match)
          return explain(
            t(
              "Live debugging needs a UI-managed automation or script. Place the cursor inside one with a matching saved ID, or choose an item from Home Assistant.",
            ),
            "open",
          );
        if ("message" in match) return explain(match.message, "open");
        const label = t("Open {0}", match.ref.id);
        if (
          (await window.showWarningMessage(
            t(
              "Live debugging attaches to the saved item in Home Assistant. Open its managed YAML and press F5 there. Edits in this file stay separate.",
            ),
            label,
          )) === label &&
          selected()
        )
          await match.open(selected);
      } catch {
        if (unchanged())
          return explain(
            t(
              "Could not verify the matching item in Home Assistant. Check the connection or choose a saved item.",
            ),
            "open",
          );
      }
      return;
    }
    const { uri } = document;
    const unavailable = t(
      "The draft or connection changed. Review the saved version and try again.",
    );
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
      let problem: DebugProblem | undefined;
      const source = await debugSource(
        remote,
        draft,
        document.getText(),
        (issue) => {
          problem = issue;
        },
        document.isDirty,
      );
      if (!source)
        return explain(problem?.message ?? unavailable, problem?.action);
      if (!selected()) return;
      const choice = t("Attach Debugger");
      if (
        (await window.showWarningMessage(
          t(
            "Attach to {0} on {1}?",
            uri.path.split("/").at(-1) ?? uri.path,
            // A breakpoint stops what runs in this home.
            homeNameAndAddress(remote),
          ),
          {
            modal: true,
            detail:
              t(
                "Attaching won’t start a run. Breakpoints are shared across clients and can pause real actions. Detaching resumes paused runs.",
              ) +
              ([...source.paths.keys()].some((path) =>
                path.includes("/parallel/"),
              )
                ? " " +
                  t(
                    "Continue, Step and Stop affect all paused branches of the same run.",
                  )
                : ""),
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
      const config = {
        type: "spook",
        request: "attach",
        name: "Home Assistant · " + homeName(remote),
        nonce,
      };
      // F5 owns the launch. Expire an approval if VS Code cancels before
      // asking for its adapter. No subscription exists until that request.
      if (native) {
        expiry = setTimeout(clearApproval, 30000);
        return config;
      }
      try {
        if (
          !(await debug.startDebugging(undefined, config, {
            suppressSaveBeforeStart: true,
            suppressDebugView: false,
          }))
        )
          closeCreated();
      } catch {
        closeCreated();
        void window.showWarningMessage(
          t(
            "Could not attach the debugger. Check the saved revision and Home Assistant connection.",
          ),
        );
      }
      function closeCreated() {
        if (created) active?.dispose();
      }
    } finally {
      if (!native) clearApproval();
      busy = false;
    }
  }
  context.subscriptions.push(
    commands.registerCommand("spook.attachDebugger", () => start(false)),
    commands.registerCommand("spook.stopDebugRun", () => active?.stop()),
    workspace.onDidChangeTextDocument(refresh),
    workspace.onDidCloseTextDocument(refresh),
    workspace.onDidChangeConfiguration(refresh),
    {
      dispose: () => {
        disposed = true;
        clearApproval();
        active?.dispose();
      },
    },
  );
  if (debug?.registerDebugAdapterDescriptorFactory)
    context.subscriptions.push(
      debug.registerDebugConfigurationProvider("spook", {
        resolveDebugConfiguration(_, config) {
          if (config.type || config.request || config.name)
            return pending &&
              config.nonce === pending.nonce &&
              config.request === "attach"
              ? config
              : undefined;
          if (config.noDebug) return;
          return start(true);
        },
      }),
      debug.registerDebugAdapterDescriptorFactory("spook", {
        async createDebugAdapterDescriptor(session) {
          const approval = pending;
          if (
            !approval ||
            session.configuration.request !== "attach" ||
            session.configuration.nonce !== approval.nonce
          )
            throw new Error(
              t(
                "Use Spook: Attach Debugger from a saved automation or script.",
              ),
            );
          clearApproval();
          attaching = true;
          try {
            return new DebugAdapterInlineImplementation(
              await approval.create(),
            );
          } finally {
            attaching = false;
          }
        },
      }),
    );
  return refresh;
}
