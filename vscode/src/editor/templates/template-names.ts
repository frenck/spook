type Reference = { name: string; start: number; end: number };

const reserved = new Set([
  "true",
  "True",
  "false",
  "False",
  "none",
  "None",
  "and",
  "or",
  "not",
  "is",
  "in",
  "if",
  "else",
]);

// Keep offsets in the original YAML. A space before a decoded quote does
// not change the boundaries of identifiers outside Jinja strings.
function scalar(source: string) {
  if (source.startsWith("'")) return source.replaceAll("''", " '");
  if (source.startsWith('"')) {
    if (/\\[^"]/.test(source)) return;
    return source.replaceAll('\\"', ' "');
  }
  if (/^[>|]/.test(source)) {
    const header = source.indexOf("\n");
    if (header < 0) return;
    return " ".repeat(header) + source.slice(header);
  }
  return source;
}

export function templateNames(source: string): Reference[] {
  return scanTemplateNames(source) ?? [];
}

// Every name a template may read. When what it reads is uncertain, like when
// it sets names of its own, that is every word in its expressions.
export function possibleNames(source: string, value: string): Set<string> {
  const certain = scanTemplateNames(source, true);
  if (certain) return new Set(certain.map(({ name }) => name));

  const names = new Set<string>();
  const quoted = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g;
  const expression =
    /\{[{%]((?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|(?![%}]\})[^])*)/g;
  for (const [, inside] of value.matchAll(expression))
    for (const [word] of inside
      .replace(quoted, "''")
      .matchAll(/(?<![.\p{ID_Continue}])[_\p{ID_Start}][_\p{ID_Continue}]*/gu))
      names.add(word);
  return names;
}

// Rename needs to distinguish an uncertain parse from an empty expression.
export function scanTemplateNames(
  source: string,
  includeCalls = false,
): Reference[] | undefined {
  const text = scalar(source);
  if (!text) return;
  const result: Reference[] = [];
  const open = /\{[#{%]/g;
  const token =
    /\s+|[_\p{ID_Start}][_\p{ID_Continue}]*|0[xX][\da-fA-F_]+|0[bBoO][\d_]+|[\d_]+(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?|==|./uy;
  let match;
  while ((match = open.exec(text))) {
    if (match[0] === "{#") {
      const end = text.indexOf("#}", open.lastIndex);
      if (end < 0) return;
      open.lastIndex = end + 2;
      continue;
    }
    const statement = match[0] === "{%";
    const close = statement ? "%}" : "}}";
    let i = open.lastIndex;
    // A binding anywhere in this scalar can shadow a YAML variable.
    if (statement) {
      const tag = /^[-+]?\s*(if|elif|else|endif|do)\b/.exec(text.slice(i));
      if (!tag) return;
      i += tag[0].length;
    }

    let previous = "";
    let before = "";
    let braces = 0;
    while (braces || !text.startsWith(close, i)) {
      token.lastIndex = i;
      const word = token.exec(text)?.[0];
      if (!word) return;
      const start = i;
      i = token.lastIndex;
      if (/^\s/.test(word)) continue;
      if (word === "'" || word === '"') {
        while (i < text.length && text[i] !== word) {
          if (text[i] === "\\") i++;
          i++;
        }
        if (i >= text.length) return;
        i++;
      } else if (word === "{") braces++;
      else if (word === "}") {
        if (!braces) return;
        braces--;
      } else if (
        /^[_\p{ID_Start}]/u.test(word) &&
        !reserved.has(word) &&
        previous !== "." &&
        previous !== "|" &&
        previous !== "is" &&
        !(before === "is" && previous === "not") &&
        !/^\s*=(?!=)/.test(text.slice(i)) &&
        (includeCalls || !/^\s*\(/.test(text.slice(i)))
      ) {
        result.push({ name: word, start, end: i });
      }
      before = previous;
      previous = word;
    }
    open.lastIndex = i + close.length;
  }
  return result;
}
