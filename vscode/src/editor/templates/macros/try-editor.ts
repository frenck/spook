import {
  EventEmitter,
  Uri,
  ViewColumn,
  commands,
  window,
  workspace,
  type Disposable,
  type TextDocument,
} from "vscode";
import type { Away } from "../../../connection/away.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { tellAway } from "../../away-notice.ts";
import type { ResolveSource } from "../../completion/source.ts";
import { pickEntity } from "../../explore/entity-picker.ts";
import type { Leaf } from "../../explore/tree/inventory.ts";
import { showFailure } from "../../open-update.ts";
import { readsToTheEnd } from "../imports.ts";
import { renderOnce } from "../render.ts";
import { isJinjaFile } from "../source.ts";
import { askValues } from "./ask-values.ts";
import { macroDefinitions, type Macro } from "./definitions.ts";
import { tryTemplate, tryText } from "./try-macro.ts";

const scheme = "spook-macro";
export const tryMacroCommand = "spook.tryMacro";
export const tryMacroTitle = () => t("Try This Macro…");

type Options = {
  current(): Remote | undefined;
  away(): Away | undefined;
  resolve: ResolveSource;
  entities(): Promise<Iterable<Leaf>>;
};

// The one somebody selected, or else the one the cursor is in or below.
async function chosen(doc: TextDocument, name?: string) {
  const macros = macroDefinitions(doc.getText());
  if (name !== undefined) return macros.find((macro) => macro.name === name);
  const editor = window.activeTextEditor;
  if (editor?.document !== doc || macros.length < 2) return macros[0];
  const cursor = doc.offsetAt(editor.selection.active);
  const line = doc.positionAt(cursor).line;
  return (
    macros.filter(({ start }) => doc.positionAt(start).line <= line).at(-1) ??
    macros[0]
  );
}

export function registerTryMacro(options: Options): Disposable & {
  clear(): void;
} {
  const { current, away, resolve, entities } = options;
  const results = new Map<string, string>();
  const changed = new EventEmitter<Uri>();
  let pending: AbortController | undefined;

  function clear() {
    pending?.abort();
    pending = undefined;
    const shown = [...results.keys()];
    results.clear();
    for (const key of shown) changed.fire(Uri.parse(key));
  }

  async function show(name: string, text: string) {
    const uri = Uri.from({
      scheme,
      authority: crypto.randomUUID(),
      path: "/" + name + ".txt",
    });
    results.set(uri.toString(), text);
    await window.showTextDocument(uri, {
      viewColumn: ViewColumn.Beside,
      preview: true,
      preserveFocus: true,
    });
  }

  // The home can go away during the questions. An answer would never come.
  function lost(remote: Remote) {
    const gone = away();
    if (gone) void tellAway(gone);
    return remote !== current();
  }

  async function fromEntity(
    remote: Remote,
    title: string,
    signal: AbortSignal,
  ) {
    const choice = await pickEntity(
      homeName(remote),
      await entities(),
      title,
      signal,
    );
    if (!choice || signal.aborted) return;
    const { id } = choice.leaf;
    const what = await window.showQuickPick(
      [
        { label: t("State"), value: `states('${id}')` },
        { label: t("Entity ID"), value: `'${id}'` },
      ].map((item) => ({ ...item, description: item.value })),
      { title: title + " · " + id },
      undefined,
    );
    return what?.value;
  }

  async function attempt(doc: TextDocument, name?: string) {
    pending?.abort();
    const request = (pending = new AbortController());
    const macro = await chosen(doc, name);
    if (!macro) {
      void window.showInformationMessage(t("There is no macro here to try."));
      return;
    }

    const gone = away();
    if (gone) return tellAway(gone);
    const remote = current();
    const linked = await resolve(doc, 0);
    // The home shares this file itself, so there is no folder to link.
    const ours = doc.uri.scheme === "spook-shared" || !!linked?.data;
    if (!remote || remote !== current() || !workspace.isTrusted || !ours) {
      void window.showInformationMessage(
        t(
          "Connect to the home linked to this document in a trusted workspace.",
        ),
      );
      return;
    }

    const values = await askValues(macro, doc.getText(), macro.name, (title) =>
      fromEntity(remote, title, request.signal),
    );
    if (!values || request.signal.aborted) return;
    await run(doc, macro, values, remote, request);
  }

  // What is on the screen counts, also when it changed during the questions.
  async function run(
    doc: TextDocument,
    { name }: Macro,
    values: NonNullable<Awaited<ReturnType<typeof askValues>>>,
    remote: Remote,
    request: AbortController,
  ) {
    const source = doc.getText();
    const macro = macroDefinitions(source).find((item) => item.name === name);
    if (!macro || !readsToTheEnd(source)) {
      void window.showInformationMessage(
        t("Finish the text of this macro first. Then try it again."),
      );
      return;
    }
    if (lost(remote)) return;
    const mark = "spook-" + crypto.randomUUID() + ":";
    const output = await renderOnce(
      remote.client,
      tryTemplate(source, macro, values, mark),
      undefined,
      request.signal,
    );
    if (request.signal.aborted || !workspace.isTrusted || lost(remote)) return;
    const file = doc.uri.path.split("/").at(-1) ?? "";
    await show(
      name,
      tryText({
        home: homeName(remote),
        source,
        file,
        macro,
        values,
        output,
        mark,
      }),
    );
  }

  const listeners = [
    changed,
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => results.get(uri.toString()) ?? "",
    }),
    workspace.onDidCloseTextDocument(({ uri }) => {
      results.delete(uri.toString());
    }),
    commands.registerCommand(
      tryMacroCommand,
      async (uri?: Uri, name?: unknown) => {
        const doc =
          uri instanceof Uri
            ? await workspace.openTextDocument(uri)
            : window.activeTextEditor?.document;
        if (!doc || !isJinjaFile(doc.uri.path)) return;
        try {
          await attempt(doc, typeof name === "string" ? name : undefined);
        } catch (error) {
          showFailure(error, t("Could not try this macro."));
        }
      },
    ),
  ];
  return {
    clear,
    dispose() {
      clear();
      for (const listener of listeners) listener.dispose();
    },
  };
}
