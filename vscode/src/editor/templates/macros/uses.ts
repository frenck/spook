import type { Call } from "../../used-by/fit.ts";
import { identifier, tags, templatePath, type Token } from "../imports.ts";
import { bracketed, macroDefinitions } from "./definitions.ts";

type Target = {
  path: string;
  // Not there for a whole file that was imported under one name.
  macro?: string;
  // Home Assistant hands such a macro its own way to return a value.
  returns?: boolean;
};

export type MacroUse = {
  path: string;
  macro: string;
  start: number;
  // The macro this is in, when the text is a file with macros itself.
  owner?: string;
  // Not there when the macro is handed on without calling it here.
  call?: Call;
};

type Names = Map<string, Target>;

function imports(words: Token[], names: Names) {
  const [tag, file, operation] = words;
  const path = file && templatePath(file.value);
  const whole = tag.value === "import";
  // The name of the file can come from somewhere else. Then nobody knows it.
  if (!path || operation?.value !== (whole ? "as" : "import")) return;
  for (let i = 3; words[i] && identifier.test(words[i].value); i++) {
    const name = words[i];
    if (!whole && words[i + 1]?.value === "as") i += 2;
    const alias = words[i];
    if (!alias || !identifier.test(alias.value)) return;
    names.set(alias.value, whole ? { path } : { path, macro: name.value });
    if (whole || words[i + 1]?.value !== ",") return;
    i++;
  }
}

function callAt(words: Token[], open: number): Call | undefined {
  if (words[open]?.value !== "(") return;
  const list = bracketed(words, open);
  if (!list) return;
  const call: Call = { names: [], positions: 0 };
  for (const [first, second, third] of list.parts) {
    if (first.value === "*") call.open = true;
    else if (
      identifier.test(first.value) &&
      second?.value === "=" &&
      third?.value !== "="
    )
      call.names.push(first.value);
    else call.positions++;
  }
  return call;
}

// Another name for the same macro, like the function made of it.
function sameMacro(words: Token[], names: Names): Target | undefined {
  const [, , equals, value, pipe, filter] = words;
  if (equals?.value !== "=" || !value) return;
  const target = names.get(value.value);
  if (!target?.macro) return;
  if (pipe?.value === "|" && filter?.value === "as_function")
    return { ...target, returns: true };
  if (!pipe || pipe.value === "-" || pipe.value === "+") return target;
}

// Every macro of a file this template uses. A template that is a file with
// macros itself passes its own path, so those that use each other count too.
export function macroUses(source: string, self?: string): MacroUse[] {
  if (!self && !source.includes("import")) return [];
  const uses: MacroUse[] = [];
  let names: Names = new Map();
  if (self)
    for (const { name } of macroDefinitions(source))
      names.set(name, { path: self, macro: name });

  // A loop and a macro have names of their own, until they end.
  const outside: { names: Names; owner?: string }[] = [];
  let owner: string | undefined;

  function collect(words: Token[], from: number) {
    let depth = 0;
    for (let i = from; i < words.length; i++) {
      const { value, start } = words[i];
      if (value === "(") depth++;
      if (value === ")") depth--;
      const target = identifier.test(value) ? names.get(value) : undefined;
      const before = words[i - 1]?.value;
      if (!target || before === "." || before === "|" || before === "is")
        continue;
      // This is the name of an argument, with the same spelling.
      if (depth && words[i + 1]?.value === "=" && words[i + 2]?.value !== "=")
        continue;

      let macro = target.macro;
      let next = i + 1;
      if (!macro) {
        const member = words[i + 2]?.value;
        if (words[i + 1]?.value !== "." || !member || !identifier.test(member))
          continue;
        macro = member;
        next = i + 3;
      }
      const call = callAt(words, next);
      if (call && target.returns) call.names.push("returns");
      uses.push({
        path: target.path,
        macro,
        start,
        ...(owner && { owner }),
        ...(call && { call }),
      });
    }
  }

  for (const { statement, words } of tags(source)) {
    const [tag, name] = words;
    if (!tag) continue;
    if (!statement) {
      collect(words, 0);
      continue;
    }

    switch (tag.value) {
      case "import":
      case "from":
        imports(words, names);
        break;
      case "for": {
        const list = words.findIndex(({ value }) => value === "in");
        collect(words, list < 0 ? words.length : list + 1);
        outside.push({ names, owner });
        names = new Map(names);
        for (const { value } of words.slice(1, Math.max(list, 1)))
          names.delete(value);
        break;
      }
      case "macro": {
        const parameters = bracketed(words, 2)?.parts ?? [];
        // Only a default can use a macro. The names in front are new ones.
        for (const [, , ...value] of parameters) collect(value, 0);
        outside.push({ names, owner });
        names = new Map(names);
        for (const [parameter] of parameters) names.delete(parameter.value);
        owner ??= name?.value;
        break;
      }
      case "endfor":
      case "endmacro": {
        const last = outside.pop();
        if (last) ({ names, owner } = last);
        break;
      }
      case "set": {
        const same = name && sameMacro(words, names);
        if (!same) collect(words, 2);
        if (!name) break;
        if (same) names.set(name.value, same);
        else names.delete(name.value);
        break;
      }
      default:
        collect(words, 1);
    }
  }
  return uses;
}
