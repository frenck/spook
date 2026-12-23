// Enough of VS Code's when clauses to ask what a menu shows for a document.
export type Context = Record<string, unknown>;

const token =
  /\s*(\|\||&&|==|!=|=~|[!()]|\/(?:\\.|[^/\\])+\/|[^\s()!=&|]+)\s*/y;

export function applies(when: string, context: Context) {
  const tokens: string[] = [];
  token.lastIndex = 0;
  while (token.lastIndex < when.length) {
    const match = token.exec(when);
    if (!match) throw new Error("Cannot read this when clause: " + when);
    tokens.push(match[1]);
  }

  function either(): boolean {
    let value = both();
    while (tokens[0] === "||") {
      tokens.shift();
      // Read the other side first, also when the answer is already known.
      value = both() || value;
    }
    return value;
  }

  function both(): boolean {
    let value = single();
    while (tokens[0] === "&&") {
      tokens.shift();
      value = single() && value;
    }
    return value;
  }

  function single(): boolean {
    const name = tokens.shift()!;
    if (name === "!") return !single();
    if (name === "(") {
      const value = either();
      if (tokens.shift() !== ")") throw new Error("Unclosed group: " + when);
      return value;
    }

    if (name === "true" || name === "false") return name === "true";
    const actual = context[name];
    if (!["==", "!=", "=~", ">", "in"].includes(tokens[0])) return !!actual;
    const operator = tokens.shift();
    const expected = tokens.shift()!;
    if (operator === "==") return String(actual) === expected;
    if (operator === "!=") return String(actual) !== expected;
    if (operator === "=~")
      return new RegExp(expected.slice(1, -1)).test(String(actual ?? ""));
    if (operator === ">") return Number(actual ?? 0) > Number(expected);
    const list = context[expected];
    return Array.isArray(list) && list.includes(actual);
  }

  const value = either();
  if (tokens.length) throw new Error("Cannot read this when clause: " + when);
  return value;
}
