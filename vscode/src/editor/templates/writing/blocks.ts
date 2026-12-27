import { everyTag, type Tag } from "../tags.ts";

// A tag of a block, like if or endfor, with where its name is.
export type BlockTag = Tag & { name: string; nameStart: number };

// Every finished statement. One that is not finished does not take the ones
// behind it along.
export function* statements(source: string): Generator<BlockTag> {
  for (const tag of everyTag(source)) {
    const [name] = tag.words;
    if (tag.kind === "statement" && tag.finished && name)
      yield { ...tag, name: name.value, nameStart: name.start };
  }
}

// {% set a = 1 %} is complete, {% set a %} goes on until its {% endset %}.
export const setsAtOnce = ({ name, words }: BlockTag) =>
  name === "set" && words.some(({ value }) => value === "=");

const openers = new Set([
  ...["if", "for", "macro", "call", "filter", "set", "raw"],
  ...["with", "block", "autoescape"],
]);

// The tags that belong together: {% if %}, its {% else %} and its {% endif %}.
export function templateBlocks(source: string): BlockTag[][] {
  const blocks: BlockTag[][] = [];
  const open: BlockTag[][] = [];
  for (const tag of statements(source)) {
    const { name } = tag;
    if (name === "elif" || name === "else") {
      const owner = open.at(-1);
      if (!owner) continue;
      const takes = owner[0].name;
      if (takes === "if" || (takes === "for" && name === "else"))
        owner.push(tag);
    } else if (name.startsWith("end")) {
      const at = open.map(([first]) => "end" + first.name).lastIndexOf(name);
      if (at < 0) continue;
      const [block] = open.splice(at);
      blocks.push([...block, tag]);
    } else if (openers.has(name) && !setsAtOnce(tag)) open.push([tag]);
  }
  return blocks;
}

// The block whose tag the cursor is on. Inside a condition it is about
// something else, so only the braces and the name count.
export function blockAt(source: string, offset: number) {
  for (const tags of templateBlocks(source)) {
    const index = tags.findIndex(({ start, end, name, nameStart }) => {
      const nameEnd = nameStart + name.length;
      return (
        (offset >= start && offset <= nameEnd) ||
        (offset >= end - 2 && offset <= end)
      );
    });
    if (index >= 0) return { tags, index };
  }
}
