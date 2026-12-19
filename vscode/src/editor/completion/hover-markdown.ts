import { ColorThemeKind, MarkdownString, window } from "vscode";
import { cardIcon, compact, type HoverCard } from "./hover-card.ts";
import type { HomeData } from "../home/home-data.ts";
import { iconImage } from "../icons/icon-drawings.ts";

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

// Only the layout and local icons are Markdown. Home-provided text stays inert.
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
  if (card.id) content.appendMarkdown("  \n").appendText(compact(card.id, 100));
  if (card.description)
    content.appendMarkdown("\n\n").appendText(compact(card.description, 240));
  const facts = [
    { icon: "location", text: card.location },
    { icon: "settings", text: card.limits },
    {
      icon: "history",
      text:
        card.changed &&
        "Changed " +
          new Date(card.changed).toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
    },
  ];
  let separator = "\n\n---\n\n";
  for (const { icon, text } of facts) {
    if (!text) continue;
    content
      .appendMarkdown(separator + "$(" + icon + ") ")
      .appendText(compact(text, 100));
    separator = "  \n";
  }
  return content;
}
