import { registerHooks } from "node:module";
import type { ExtensionContext, QuickPickItem } from "vscode";
import { sections } from "../../../../src/editor/configuration/sections.ts";
import type { DocumentKind } from "../../../../src/editor/drafts/draft.ts";
import { homeData } from "../../../../src/editor/home/home-data.ts";
import {
  configurationTargets,
  targetReferences,
} from "../../../../src/editor/targets/target-references.ts";
import { templateEntityReferences } from "../../../../src/editor/targets/template-references.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={registerCommand(id,run){this[id]=run}}, window={}, workspace={};
export const QuickInputButtons={Back:{}}, QuickPickItemKind={Separator:-1};
export class Range {constructor(start,end){this.start=start;this.end=end}}
export class WorkspaceEdit {
  changes=[];
  replace(uri,{start,end},text){this.changes.push({start,end,text})}
}
export function registerYamlReview(){return (...args)=>window.review(...args)}
`);
const { commands, window, workspace, QuickInputButtons } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" || name.endsWith("/yaml/review.ts")
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerMissingReplacement } =
  await import("../../../../src/editor/targets/missing/editor.ts");
hooks.deregister();

export type Row = QuickPickItem & { answer?: unknown };
export type Picker = {
  title: string;
  placeholder: string;
  items: Row[];
  activeItems: Row[];
  selectedItems: Row[];
  ignoreFocusOut: boolean;
  buttons: unknown[];
};
// What somebody does with a question: choose an ID or a row, or press a key.
type Move = string | ((picker: Picker) => string | Promise<string>);

const lists = {
  entities: [] as object[],
  devices: [] as object[],
  areas: [] as object[],
  floors: [] as object[],
  labels: [] as object[],
  entity_renames: {} as Record<string, string>,
  states: [] as object[],
  services: {} as object,
};
export type Home = typeof lists;

export function missingHost(
  text: string,
  options: Partial<Home> = {},
  kind: DocumentKind | "linked" = "automation",
) {
  const home = structuredClone({ ...lists, ...options });
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") return structuredClone(home.states) as T;
        if (type === "get_services") return home.services as T;
        if (type === "spook/editor/target_registry")
          return structuredClone(home) as T;
        return {} as T;
      },
    },
    ["target.registry"],
  );
  const uri = {
    scheme: kind === "linked" ? "file" : "spook",
    toString: () => "page",
  };
  const doc = {
    uri,
    version: 1,
    isClosed: false,
    getText: () => host.text,
    positionAt: (offset: number) => offset,
  };
  const host = {
    text,
    home,
    doc,
    connected: true,
    ignored: undefined as ((ref: { id: string }) => boolean) | undefined,
    pickers: [] as Picker[],
    said: [] as string[],
    warned: [] as string[],
    reviews: [] as { next: string; question: string }[],
    edits: [] as { start: number; end: number; text: string }[][],
    shown: 0,
    approve: true as boolean | (() => boolean),
    // Selects Continue in the message, once.
    continue: undefined as (() => void) | undefined,
    clear: () => {},
    async run(...moves: Move[]) {
      queue = moves;
      await commands["spook.replaceMissing"](uri);
      await settled();
    },
    async again(...moves: Move[]) {
      queue = moves;
      host.continue?.();
      await settled();
    },
  };
  let queue: Move[] = [];

  // Everything here answers at once, so a few turns are enough.
  async function settled() {
    for (let turn = 0; turn < 30; turn++)
      await new Promise((resolve) => setImmediate(resolve));
  }

  window.activeTextEditor = { document: doc, viewColumn: 1 };
  workspace.openTextDocument = async () => doc;
  window.showTextDocument = async () => {
    host.shown++;
    return (window.activeTextEditor = { document: doc, viewColumn: 1 });
  };
  window.showWarningMessage = (message: string) => {
    host.warned.push(message);
  };
  window.showInformationMessage = (message: string, ...buttons: string[]) => {
    host.said.push(message);
    return new Promise<string | undefined>((resolve) => {
      host.continue = () => resolve(buttons[0]);
    });
  };
  window.review = async (
    _editor: unknown,
    _title: string,
    next: string,
    current: () => boolean,
    question: string,
  ) => {
    host.reviews.push({ next, question });
    const approved =
      typeof host.approve === "function" ? host.approve() : host.approve;
    return approved && current();
  };
  workspace.applyEdit = async ({
    changes,
  }: {
    changes: { start: number; end: number; text: string }[];
  }) => {
    host.edits.push(changes);
    host.text = changes.reduceRight(
      (result, { start, end, text }) =>
        result.slice(0, start) + text + result.slice(end),
      host.text,
    );
    doc.version++;
    return true;
  };
  window.createQuickPick = () => {
    const events: Record<string, (value?: unknown) => void> = {};
    const picker = {
      selectedItems: [] as Row[],
      items: [] as Row[],
      onDidAccept: (run: () => void) => (events.accept = run),
      onDidHide: (run: () => void) => (events.hide = run),
      onDidTriggerButton: (run: (value: unknown) => void) =>
        (events.button = run),
      hide: () => events.hide(),
      dispose() {},
      show() {
        host.pickers.push(picker as unknown as Picker);
        const move = queue.shift() ?? "Escape";
        void (async () => {
          const choice =
            typeof move === "string"
              ? move
              : await move(picker as unknown as Picker);
          if (choice === "Escape") return events.hide();
          if (choice === "Back") return events.button(QuickInputButtons.Back);
          const row = picker.items.find(
            (item) =>
              item.label === choice ||
              (item.answer as { id?: string } | undefined)?.id === choice,
          );
          if (!row) throw new Error("Nothing to select: " + choice);
          picker.selectedItems = [row];
          events.accept();
        })();
      },
    };
    return picker;
  };

  host.clear = registerMissingReplacement(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      async resolve() {
        if (!host.connected || doc.isClosed) return;
        const { version } = doc;
        const parts =
          kind === "linked" ? sections(host.text, undefined) : undefined;
        return {
          data,
          kind: kind === "linked" ? { domain: undefined } : kind,
          sections: parts,
          refs: parts
            ? configurationTargets(parts)
            : targetReferences(host.text, kind as DocumentKind),
          templates: parts
            ? parts.flatMap((part) =>
                templateEntityReferences(part.text, part.kind).map((ref) => ({
                  ...ref,
                  start: part.start + ref.start,
                  end: part.start + ref.end,
                })),
              )
            : kind === "automation" || kind === "script"
              ? templateEntityReferences(host.text, kind)
              : [],
          ignored: (ref) => !!host.ignored?.(ref),
          current: () =>
            host.connected && !doc.isClosed && doc.version === version,
        };
      },
      renamed: () => undefined,
    },
  );
  return host;
}

export const ids = (picker: Picker) =>
  picker.items.flatMap(
    ({ answer }) => (answer as { id?: string } | undefined)?.id ?? [],
  );
export const entities = (...list: string[]) => list.map((id) => ({ id }));
export { window };
