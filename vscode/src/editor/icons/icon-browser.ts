import { iconChoices, type IconChoice } from "./icon-catalog.ts";

// The drawings endpoint accepts at most 64 names. Browsing a large set
// should only download the drawings for the pages the user expands.
const pageSize = 64;
export type IconGroup = {
  label: string;
  choices: IconChoice[];
};

function name(icon: IconChoice) {
  return icon.id.split(":")[1];
}

export function iconPages(choices: IconChoice[], ranked = false) {
  const pages: IconGroup[] = [];
  for (let i = 0; i < choices.length; i += pageSize) {
    const page = choices.slice(i, i + pageSize);
    const label = ranked
      ? `${i + 1}–${i + page.length}`
      : name(page[0]) + " … " + name(page[page.length - 1]);
    pages.push({ label, choices: page });
  }
  return pages;
}

export function iconBrowser(icons: IconChoice[]) {
  const ordered = icons.slice().sort((a, b) => a.id.localeCompare(b.id));
  const sets = new Map<string, IconChoice[]>();
  for (const icon of ordered) {
    const prefix = icon.id.split(":")[0];
    const group = sets.get(prefix);
    if (group) group.push(icon);
    else sets.set(prefix, [icon]);
  }
  return {
    sets: [...sets].map(([label, choices]) => ({ label, choices })),
    search(query: string) {
      return iconChoices(ordered, query, ordered.length);
    },
  };
}
