/**
 * The index on top of a page of entries, like `/other-features`: every `###`
 * under its `##`, with the sentence right below it that says what it is.
 *
 * Read from the page's own Markdown, in whatever language it is read in. A
 * new entry is in the index once it has a heading, and a reworded sentence
 * shows there as soon as it changes on the page. Nothing to keep up to date.
 */
import type { InjectionKey, Ref } from "vue";

type Node = string | [string, Record<string, unknown>, ...Node[]];

interface Body {
  type?: string;
  value?: Node[];
}

export interface IndexEntry {
  // The heading's anchor, exactly as the page has it: links from the
  // integration and other sites point at these.
  id: string;
  title: string;
  // The first paragraph under the heading, as plain words.
  summary: string;
}

export interface IndexGroup {
  id: string;
  title: string;
  entries: IndexEntry[];
}

/**
 * The page being shown, for a component in its Markdown that reads the page
 * itself. Provided by the page, so the body is not fetched a second time.
 */
export const shownPageKey: InjectionKey<Ref<{ body?: unknown } | null>> =
  Symbol("shown page");

function textOf(node: Node): string {
  if (typeof node === "string") {
    return node;
  }

  const [, , ...children] = node;
  return children.map(textOf).join("");
}

/** The groups of a page (its `##`), each with its entries (the `###`). */
export function entryIndex(body?: Body): IndexGroup[] {
  const groups: IndexGroup[] = [];
  let waiting: IndexEntry | undefined;

  for (const node of body?.value ?? []) {
    if (typeof node === "string") {
      continue;
    }

    const [tag, props] = node;

    if (tag === "h2") {
      groups.push({
        id: props.id as string,
        title: textOf(node).trim(),
        entries: [],
      });
      waiting = undefined;
      continue;
    }

    const group = groups.at(-1);
    if (tag === "h3" && group) {
      waiting = {
        id: props.id as string,
        title: textOf(node).trim(),
        summary: "",
      };
      group.entries.push(waiting);
      continue;
    }

    // Only the paragraph straight under the heading says what it is. One
    // that comes after a picture is already part of the story.
    if (waiting && tag === "p") {
      waiting.summary = textOf(node).trim();
    }
    waiting = undefined;
  }

  return groups.filter((group) => group.entries.length);
}
