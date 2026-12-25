import {
  ColorThemeKind,
  commands,
  env,
  MarkdownString,
  Uri,
  window,
  workspace,
} from "vscode";

import { locale, t } from "../../i18n.ts";
import { documentationUrl } from "../home/documentation.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconImage } from "../icons/icon-drawings.ts";
import { attributeHandle } from "./attribute-link.ts";
import { cardIcon, compact, type HoverCard } from "./hover-card.ts";

export async function cardImage(data: HomeData, name?: string, size = 16) {
  if (!name || !data.icons) return;
  const paths = await data.icons([name]).catch(() => undefined);
  const theme = window.activeColorTheme.kind;
  return iconImage(
    paths?.get(name),
    theme === ColorThemeKind.Dark || theme === ColorThemeKind.HighContrast,
    size,
  );
}

export async function hoverImage(data: HomeData, card: HoverCard, id: string) {
  const { kind } = card;
  let icon = card.icon;
  if (
    data.icons &&
    !icon &&
    (kind === "action" || kind === "trigger" || kind === "condition")
  )
    icon = await data.operationIcon(kind, id);
  return cardImage(data, icon, 20);
}

// The answer in the first line, then why, and only then the details. Only the
// layout and local icons are Markdown. Home-provided text stays inert.
export function cardMarkdown(card: HoverCard, image?: string) {
  const icon = image ? `![](${image})` : `$(${cardIcon(card)})`;
  const content = new MarkdownString(icon + " **", true);
  content.appendText(compact(card.title, 80)).appendMarkdown("**");
  if (card.value)
    content
      .appendMarkdown("  ·  **")
      .appendText(compact(card.value, 80))
      .appendMarkdown("**");
  for (const { label, color } of card.colors ?? []) {
    if (!/^#([\da-f]{3}|[\da-f]{6})$/i.test(color)) continue;
    const swatch = btoa(
      `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"><rect width="14" height="14" rx="3" fill="${color}"/></svg>`,
    );
    content
      .appendMarkdown(`  \n![](data:image/svg+xml;base64,${swatch}) `)
      .appendText(label + " · " + color);
  }
  if (card.description)
    content.appendMarkdown("\n\n").appendText(compact(card.description, 240));
  if (card.id) content.appendMarkdown("  \n").appendText(compact(card.id, 100));
  let separator = "\n\n---\n\n";
  function row(prefix: string, value?: string) {
    if (!value) return;
    content.appendMarkdown(separator + prefix).appendText(compact(value, 110));
    separator = "  \n";
  }
  row("$(location) ", card.location);
  for (const fact of card.facts?.slice(0, 3) ?? []) {
    content
      .appendMarkdown(separator + "**")
      .appendText(compact(fact.label, 32))
      .appendMarkdown("**  ·  ")
      .appendText(compact(fact.value, 110));
    separator = "  \n";
  }
  row("$(settings) ", card.limits);
  for (const [label, stamp] of [
    [t("Changed"), card.changed],
    [t("Updated"), card.updated],
  ]) {
    if (!stamp || !Number.isFinite(Date.parse(stamp))) continue;
    row(
      "$(history) ",
      label +
        " " +
        new Date(stamp).toLocaleString(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
    );
  }
  return content;
}

const openDocs = "spook.openDocumentation";

export function registerDocumentation() {
  return commands.registerCommand(openDocs, async (path: unknown) => {
    const url = documentationUrl(path);
    if (!url) return;
    if (
      workspace.getConfiguration("spook.documentation").get("openIn") !==
      "external"
    ) {
      const browser = "workbench.action.browser.open";
      if ((await commands.getCommands(true)).includes(browser)) {
        try {
          await commands.executeCommand(browser, {
            url,
            openToSide: true,
            reuseUrlFilter: url,
          });
          return;
        } catch {
          // Some hosts expose the command without providing a browser.
        }
      }
    }
    if (!(await env.openExternal(Uri.parse(url))))
      void window.showErrorMessage(t("Could not open the documentation."));
  });
}

// One quiet row with what else there is to know about an entity. A link that
// this home cannot answer is not there.
function entityLinks(home: HomeData, handle: string, question?: string) {
  const known: [label: string, command: string, supported: boolean][] = [
    [question ?? "", "spook.whyState", !!question && home.answersWhy],
    [t("Where Used"), "spook.entityReferences", home.supportsSearch],
    [t("Runs"), "spook.entityRuns", home.supportsEntityRuns],
  ];
  const links = known.filter(([, , supported]) => supported);
  if (!links.length) return [];

  const args = encodeURIComponent(JSON.stringify([handle]));
  const row = new MarkdownString();
  links.forEach(([label, command], index) =>
    row
      .appendMarkdown(index ? "  ·  [" : "[")
      .appendText(label)
      .appendMarkdown(`](command:${command}?${args})`),
  );
  row.isTrusted = { enabledCommands: links.map(([, command]) => command) };
  return [row];
}

// Keep home-provided text separate from the only trusted part of the hover.
export function hoverContents(
  card: HoverCard,
  image?: string,
  home?: HomeData,
) {
  const body = cardMarkdown(card, image);
  const links: MarkdownString[] = [];
  if (home && card.kind === "entity") {
    const handle = attributeHandle(home, card.id ?? card.title);
    if (handle) links.push(...entityLinks(home, handle, card.question));
    if (handle && card.inspectAttributes) {
      const args = encodeURIComponent(JSON.stringify([handle]));
      const link = new MarkdownString("$(list-tree) [", true)
        .appendText(t("Inspect attributes…"))
        .appendMarkdown(`](command:spook.inspectHoverAttributes?${args})`);
      link.isTrusted = { enabledCommands: ["spook.inspectHoverAttributes"] };
      links.push(link);
    }
  }
  const path = card.docs;
  if (!path || !documentationUrl(path))
    return links.length ? [body, ...links] : body;
  const args = encodeURIComponent(JSON.stringify([path]));
  const label =
    path === "spook"
      ? t("Spook documentation")
      : path.startsWith("/actions/")
        ? t("Action documentation")
        : path.startsWith("/integrations/")
          ? t("Integration documentation")
          : t("Home Assistant documentation");
  const link = new MarkdownString("$(book) [", true)
    .appendText(label)
    .appendMarkdown(`](command:${openDocs}?${args})`);
  link.isTrusted = { enabledCommands: [openDocs] };
  return [body, ...links, link];
}
