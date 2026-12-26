const roots = new Set([
  "trigger",
  "states",
  "repeat",
  "wait",
  "context",
  "this",
  "loop",
]);

// Walk back from the final dot. A suffix of another object, filter or
// test is not a Home Assistant variable.
export function receiver(before: string) {
  let index = before.length;
  const path: string[] = [];
  function spaces() {
    while (index && /\s/.test(before[index - 1])) index--;
  }
  spaces();
  while (before[index - 1] === ".") {
    if (path.length >= 5) return;
    index--;
    spaces();
    const end = index;
    while (index && /\w/.test(before[index - 1])) index--;
    if (index === end || /^\d/.test(before[index])) return;
    path.unshift(before.slice(index, end));
    if (index && /[\p{ID_Continue}]/u.test(before[index - 1])) return;
    spaces();
  }
  if (
    !roots.has(path[0]) ||
    /(?:\||\bis(?:\s+not)?)$/.test(before.slice(0, index))
  )
    return;
  return path;
}

// Only completed Jinja statements in this YAML scalar affect later expressions.
export class Bindings {
  private readonly scopes = [new Map<string, string>()];

  statement(raw: string, separators: number[]) {
    const code = raw.replace(/^[-+]|[-+]$/g, "").trim();
    const current = this.scopes[this.scopes.length - 1];
    const assignment = /^set\s+(\w[\w,\s]*)=/.exec(code);
    if (assignment) {
      for (const name of assignment[1].split(","))
        current.set(name.trim(), "Template variable");
    } else if (/^with\b/.test(code)) {
      const local = new Map<string, string>();
      // Only commas outside strings and nested expressions start bindings.
      let start = 0;
      for (const end of [...separators, raw.length]) {
        const part = raw.slice(start, end);
        const binding = start ? part : part.replace(/^[-+]?\s*with\b/, "");
        const name = /^\s*(\w+)\s*=(?!=)/.exec(binding)?.[1];
        if (name) local.set(name, "Template variable");
        start = end + 1;
      }
      this.scopes.push(local);
    } else if (/^for\s/.test(code)) {
      const local = new Map([["loop", "Jinja loop"]]);
      const names = /^for\s+(.+?)\s+in\s/s.exec(code)?.[1];
      for (const name of names?.match(/\w+/g) ?? [])
        local.set(name, "Loop variable");
      this.scopes.push(local);
    } else if (/^macro\s/.test(code)) {
      const params = /^macro\s+\w+\s*\(([^)]*)\)/s.exec(code)?.[1];
      const local = new Map<string, string>();
      for (const param of params?.split(",") ?? []) {
        const name = /^\s*(\w+)/.exec(param)?.[1];
        if (name) local.set(name, "Macro parameter");
      }
      this.scopes.push(local);
    } else if (
      /^(?:endfor|endmacro|endwith)\b/.test(code) &&
      this.scopes.length > 1
    )
      this.scopes.pop();
  }

  names() {
    const result = new Map<string, string>();
    for (const scope of this.scopes)
      for (const [name, detail] of scope) if (name) result.set(name, detail);
    return result;
  }
}
