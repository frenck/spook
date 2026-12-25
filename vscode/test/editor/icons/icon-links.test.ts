import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const { commands, languages, window } = fakeVscode({
  Uri: { parse: (value: string) => value },
  DocumentLink: class {
    range;
    target;

    constructor(range: unknown, target: unknown) {
      this.range = range;
      this.target = target;
    }
  },
});
commands.registerCommand = (name: string, run: unknown) => {
  commands[name] = run;
};
window.activeColorTheme = { kind: 2 };
Object.assign(languages, {
  registerCodeActionsProvider(_: unknown, provider: unknown) {
    languages.fixes = provider;
  },
  registerDocumentLinkProvider(_: unknown, provider: unknown) {
    languages.links = provider;
  },
  registerHoverProvider(_: unknown, provider: unknown) {
    languages.hover = provider;
  },
});
const { registerIconLinks } =
  await import("../../../src/editor/icons/icon-links.ts");

function host() {
  const text = "icon: mdi:home\nicon_on: 'mdi:message-text' # leave me";
  const doc = {
    version: 1,
    getText: () => text,
    positionAt: (i: number) => i,
    offsetAt: (p: { offset: number }) => p.offset,
    lineAt: (n: number) => ({ text: text.split("\n")[n] }),
  };
  const edits: string[] = [];
  window.activeTextEditor = {
    document: doc,
    selection: { active: { offset: 6 } },
    edit: async (fn: Function) => {
      fn({
        replace: (
          { start, end }: { start: number; end: number },
          value: string,
        ) => edits.push(text.slice(0, start) + value + text.slice(end)),
      });
      return true;
    },
  };
  window.createQuickPick = () => ({
    onDidHide(fn: () => void) {
      this.hide = fn;
    },
    hide: () => {},
    dispose() {},
    show() {},
    onDidChangeValue() {},
    onDidAccept(fn: () => void) {
      this.accept = fn;
    },
    accept: () => {},
  });
  let data = {
    iconCatalog: async () =>
      [
        "mdi:home",
        "mdi:message-text",
        "mdi:message-text-outline",
        "custom:lamp",
      ].map((id) => ({ id, keywords: [] })),
    icons: async (ids: string[]) => new Map(ids.map((id) => [id, "M0 0L1 1"])),
  } as unknown as HomeData;
  registerIconLinks(async () => ({
    text,
    start: 0,
    data,
    current: () => true,
  }));
  const offset = text.indexOf("mdi:message");
  const hover = () =>
    languages.hover.provideHover(doc, { line: 1, offset }, {});
  const click = (url: string) =>
    commands["spook.followIcon"](
      ...JSON.parse(decodeURIComponent(url.split("?")[1])),
    );
  return {
    doc,
    text,
    edits,
    hover,
    click,
    offset,
    switchHome: () => {
      data = { ...data };
    },
  };
}

test("Quick Fix and hover open a visual picker for the clicked range, regardless of the caret", async () => {
  const { doc, text, edits, click, offset, hover } = host();
  assert.equal(languages.links, undefined);
  const { contents } = await hover();
  const target = contents.value.match(
    /\[Search icons…\]\((command:[^)]+)\)/,
  )?.[1];
  assert.ok(target && !target.includes("message"));
  const [fix] = await languages.fixes.provideCodeActions(
    doc,
    { start: { offset } },
    { triggerKind: 1 },
    {},
  );
  assert.equal(fix.command.command, "spook.followIcon");
  assert.deepEqual(
    fix.command.arguments,
    JSON.parse(decodeURIComponent(target.split("?")[1])),
  );
  assert.deepEqual(contents.isTrusted, {
    enabledCommands: ["spook.followIcon"],
  });
  assert.ok(contents.value.includes("[Search icons…](" + target + ")"));
  const picker = window.createQuickPick();
  window.createQuickPick = () => picker;
  await click(target);
  await setImmediate();
  assert.equal(picker.items[0].id, "mdi:message-text");
  assert.deepEqual(edits, []);
  picker.selectedItems = [
    picker.items.find((item: { id: string }) => item.id === "custom:lamp"),
  ];
  await picker.accept();
  assert.deepEqual(edits, [text.replace("mdi:message-text", "custom:lamp")]);
});

test("only an offered variant can replace its own icon in the original document", async () => {
  const { doc, text, edits, hover, click, switchHome } = host();
  const card = await hover();
  const url = card.contents.value.match(
    /\((command:[^ ]+) "Use mdi:message-text-outline"\)/,
  )?.[1];
  assert.ok(url);
  await commands["spook.followIcon"]("forged", "mdi:other");
  await click(url);
  assert.deepEqual(edits, [
    text.replace("mdi:message-text", "mdi:message-text-outline"),
  ]);
  doc.version++;
  await click(url);
  doc.version--;
  switchHome();
  await click(url);
  assert.equal(edits.length, 1);
});
