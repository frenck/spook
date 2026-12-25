import {
  commands,
  type ExtensionContext,
  Hover,
  languages,
  type TextDocument,
  window,
  workspace,
} from "vscode";

import type { ResolveSource } from "../completion/source.ts";
import { hoverContents } from "../hover/hover-markdown.ts";
import { templateHover } from "../templates/template-hover.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { isScratch, scratchScheme } from "./address.ts";
import { tabUri } from "./files.ts";
import { type Host, Scratchpad } from "./scratchpad.ts";

const selector = { scheme: scratchScheme };

const registerHover = (resolve: ResolveSource) =>
  languages.registerHoverProvider(selector, {
    async provideHover(doc, position, token) {
      const offset = doc.offsetAt(position);
      const source = await resolve(doc, offset);
      if (!source || token.isCancellationRequested) return;
      const found = await templateHover(source, offset);
      if (!found || token.isCancellationRequested) return;
      return new Hover(
        hoverContents(found.card, undefined, source.data),
        rangeOf(doc, found),
      );
    },
  });

export function registerScratchpad(context: ExtensionContext, host: Host) {
  const scratchpad = new Scratchpad(context, host);
  const { panel, checks } = scratchpad;

  const command = (id: string, work: (guard?: unknown) => Promise<unknown>) =>
    commands.registerCommand("spook." + id, (guard?: unknown) =>
      scratchpad.guarded(() => work(guard)),
    );
  context.subscriptions.push(
    scratchpad,
    command("openScratchpad", () => scratchpad.open()),
    command("scratches", () => scratchpad.choose()),
    command("nameScratch", () => scratchpad.nameActive()),
    command("tryInScratchpad", (guard) => scratchpad.tryTemplate(guard)),
    command("putItBack", () => scratchpad.putBack()),
    languages.registerCodeLensProvider(selector, {
      onDidChangeCodeLenses: scratchpad.lensesChanged.event,
      provideCodeLenses: (doc) => scratchpad.lenses(doc),
    }),
    window.onDidChangeActiveTextEditor((editor) => {
      if (editor) scratchpad.follow(editor.document);
    }),
    window.tabGroups.onDidChangeTabs(({ closed }) => {
      const uris = closed.flatMap((tab) => tabUri(tab) ?? []);
      const ids = uris.filter(isScratch).map(({ authority }) => authority);
      scratchpad.closed(new Set(ids));
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) panel.edited(document);
    }),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.live.feedback")) panel.settings();
    }),
    workspace.onDidGrantWorkspaceTrust(() => {
      panel.connect();
      checks.refresh();
    }),
  );

  return {
    // What the editor knows about a scratch, like for a file with macros.
    sourceOf: (doc: TextDocument) => ({
      samples: panel.samples(doc.uri.authority),
    }),
    openText: (text: string) =>
      scratchpad.guarded(() => scratchpad.openText(text)),
    hover: registerHover,
    changeHome() {
      panel.connect();
      checks.refresh();
    },
    goodbye: () => scratchpad.goodbye(),
  };
}
