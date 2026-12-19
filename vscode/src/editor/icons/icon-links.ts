import {
  CodeAction,
  CodeActionKind,
  CodeActionTriggerKind,
  ColorThemeKind,
  commands,
  Disposable,
  DocumentLink,
  Hover,
  languages,
  MarkdownString,
  Range,
  Uri,
  window,
  type TextDocument,
} from "vscode";
import { yamlSelector, type ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconImage } from "./icon-drawings.ts";
import { pickIcon } from "./icon-picker.ts";
import { iconValues } from "./icon-position.ts";
import { iconTooltip } from "./icon-preview.ts";
import { relatedIcons } from "./related.ts";

const command = "spook.followIcon";
type Value = ReturnType<typeof iconValues>[number];

function range(doc: TextDocument, value: Value) {
  return new Range(doc.positionAt(value.start), doc.positionAt(value.end));
}

// A command URI carries no file path, replacement text or cursor coordinates.
// Only a token issued for the active document and home can open or edit it.
function bindings(doc: TextDocument, data: HomeData) {
  const version = doc.version;
  const values = iconValues(doc.getText());
  const actions = new Map<string, { value: Value; replacement?: string }>();
  const tokens = new Map<string, string>();
  function identifier(value: Value, replacement?: string) {
    const key = value.start + ":" + (replacement ?? "");
    let token = tokens.get(key);
    if (!token) {
      token = crypto.randomUUID();
      actions.set(token, { value, replacement });
      tokens.set(key, token);
    }
    return token;
  }
  function link(value: Value, replacement?: string) {
    return (
      "command:" +
      command +
      "?" +
      encodeURIComponent(JSON.stringify([identifier(value, replacement)]))
    );
  }
  return { version, data, values, actions, link, identifier };
}

type Bindings = ReturnType<typeof bindings>;

async function iconCard(value: Value, bound: Bindings) {
  const { data, link } = bound;
  const catalog = await data.iconCatalog?.().catch(() => []);
  const variants = relatedIcons(catalog ?? [], value.name);
  const paths = await data
    .icons?.([value.name, ...variants.map((v) => v.id)])
    .catch(() => undefined);
  const theme = window.activeColorTheme.kind;
  const dark =
    theme === ColorThemeKind.Dark || theme === ColorThemeKind.HighContrast;
  const image = iconImage(paths?.get(value.name), dark, 36);
  if (!data.iconCatalog)
    return image ? iconTooltip(value.name, image) : undefined;

  const search = link(value);
  const card = new MarkdownString("", true);
  card.isTrusted = { enabledCommands: [command] };
  if (image)
    card.appendMarkdown(
      `[![Choose icon](${image})](${search} "Search icons")  `,
    );
  card.appendMarkdown("**").appendText(value.name).appendMarkdown("**");
  const choices = [];
  for (const variant of variants) {
    const drawing = iconImage(paths?.get(variant.id), dark, 24);
    if (drawing)
      choices.push(
        `[![${variant.id}](${drawing})](${link(value, variant.id)} "Use ${variant.id}")`,
      );
  }
  if (choices.length)
    card.appendMarkdown("\n\nReplace with  \n" + choices.join("   "));
  card.appendMarkdown(`\n\n$(search) [Search icons…](${search})`);
  return card;
}

export function registerIconLinks(resolve: ResolveSource) {
  const documents = new WeakMap<TextDocument, Bindings>();
  function get(doc: TextDocument, data: HomeData) {
    let bound = documents.get(doc);
    if (!bound || bound.version !== doc.version || bound.data !== data) {
      bound = bindings(doc, data);
      documents.set(doc, bound);
    }
    return bound;
  }
  const links = languages.registerDocumentLinkProvider(yamlSelector, {
    async provideDocumentLinks(doc, token) {
      if (!doc.getText().includes("icon")) return;
      const source = await resolve(doc, 0);
      if (
        !source?.data?.iconCatalog ||
        !source.current() ||
        token.isCancellationRequested
      )
        return;
      const bound = get(doc, source.data);
      return bound.values.map((value) => {
        const item = new DocumentLink(
          range(doc, value),
          Uri.parse(bound.link(value)),
        );
        item.tooltip = "Search Home Assistant icons";
        return item;
      });
    },
  });
  const hover = languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      if (!doc.lineAt(position.line).text.includes(":")) return;
      const offset = doc.offsetAt(position);
      const source = await resolve(doc, offset);
      if (
        !source?.data?.icons ||
        !source.current() ||
        token.isCancellationRequested
      )
        return;
      const bound = get(doc, source.data);
      const value = bound.values.find(
        (v) =>
          (v.start <= offset && offset <= v.end) ||
          (offset === v.start - 1 && /["']/.test(doc.getText()[offset])),
      );
      if (!value) return;
      const card = await iconCard(value, bound);
      if (card && !token.isCancellationRequested && source.current())
        return new Hover(card, range(doc, value));
    },
  });
  const quickFix = languages.registerCodeActionsProvider(
    yamlSelector,
    {
      async provideCodeActions(doc, range, context, token) {
        if (
          context.triggerKind === CodeActionTriggerKind.Automatic ||
          (context.only && !context.only.contains(CodeActionKind.QuickFix))
        )
          return;
        const offset = doc.offsetAt(range.start);
        const source = await resolve(doc, offset);
        if (
          !source?.data?.iconCatalog ||
          !source.current() ||
          token.isCancellationRequested
        )
          return;
        const bound = get(doc, source.data);
        const value = bound.values.find(
          (v) => v.start <= offset && offset <= v.end,
        );
        if (!value) return;
        const title = "Choose Home Assistant icon…";
        const action = new CodeAction(title, CodeActionKind.QuickFix);
        action.command = {
          title,
          command,
          arguments: [bound.identifier(value)],
        };
        return [action];
      },
    },
    { providedCodeActionKinds: [CodeActionKind.QuickFix] },
  );
  const follow = commands.registerCommand(command, async (token: unknown) => {
    const editor = window.activeTextEditor;
    if (!editor || typeof token !== "string") return;
    const doc = editor.document;
    const bound = documents.get(doc);
    const action = bound?.actions.get(token);
    if (!bound || !action) return;
    const { value, replacement } = action;
    const source = await resolve(doc, value.start);
    if (
      !source?.current() ||
      source.data !== bound.data ||
      doc.version !== bound.version ||
      window.activeTextEditor !== editor
    )
      return;
    if (!replacement)
      return pickIcon(editor, bound.data, source.current, value.start);
    const changed = await editor.edit((builder) =>
      builder.replace(range(doc, value), replacement),
    );
    if (!changed)
      void window.showWarningMessage(
        "The editor changed. Choose an icon again.",
      );
  });
  return Disposable.from(links, hover, quickFix, follow);
}
