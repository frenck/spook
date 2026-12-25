export type Tag = {
  start: number;
  end: number;
  // Only statements have a name, like if or endfor.
  name?: string;
  nameStart: number;
  rest: string;
};

const anyTag =
  /\{#[\s\S]*?#\}|\{\{(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^"'])*?\}\}|\{%[-+]?\s*(\w*)((?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^"'])*?)%\}/g;

// Every comment, expression and statement of a template, in order.
export function templateTags(source: string): Tag[] {
  const found: Tag[] = [];
  const pattern = new RegExp(anyTag);
  let match;
  while ((match = pattern.exec(source))) {
    const [text, name, rest = ""] = match;
    const start = match.index;
    const nameStart = name ? start + text.indexOf(name) : start;
    found.push({ start, end: start + text.length, name, nameStart, rest });

    // Whatever stands in a raw block only looks like a tag.
    if (name !== "raw") continue;
    const end = /\{%[-+]?\s*endraw\b/g;
    end.lastIndex = pattern.lastIndex;
    const closing = end.exec(source);
    if (!closing) break;
    pattern.lastIndex = closing.index;
  }
  return found;
}

const openers = new Set([
  ...["if", "for", "macro", "call", "filter", "set", "raw"],
  ...["with", "block", "autoescape"],
]);

// The tags that belong together: {% if %}, its {% else %} and its {% endif %}.
export function templateBlocks(source: string): Tag[][] {
  const blocks: Tag[][] = [];
  const open: Tag[][] = [];
  for (const tag of templateTags(source)) {
    const { name } = tag;
    if (!name) continue;
    if (name === "elif" || name === "else") {
      const owner = open.at(-1);
      const takes = owner?.[0].name;
      if (takes === "if" || (takes === "for" && name === "else"))
        owner!.push(tag);
    } else if (name.startsWith("end")) {
      const at = open.map(([first]) => "end" + first.name).lastIndexOf(name);
      if (at < 0) continue;
      const [block] = open.splice(at);
      blocks.push([...block, tag]);
    } else if (openers.has(name)) {
      // {% set a = 1 %} is complete, {% set a %} is not.
      if (name !== "set" || !tag.rest.includes("=")) open.push([tag]);
    }
  }
  return blocks;
}

// The block whose tag the cursor is on. Inside a condition it is about
// something else, so only the braces and the name count.
export function blockAt(source: string, offset: number) {
  for (const tags of templateBlocks(source)) {
    const index = tags.findIndex(({ start, end, name, nameStart }) => {
      const nameEnd = nameStart + name!.length;
      return (
        (offset >= start && offset <= nameEnd) ||
        (offset >= end - 2 && offset <= end)
      );
    });
    if (index >= 0) return { tags, index };
  }
}
