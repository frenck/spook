// Admit one bounded expression over literal entity IDs. Home Assistant does
// the evaluation. Never subscribe to loops, user-defined calls, dynamic
// entity IDs, or variables that only exist during an automation run.
export function previewExpression(text: string): boolean {
  if (text.length > 512) return false;
  const source = text.trim();
  if (!source.startsWith("{{") || !source.endsWith("}}")) return false;
  const body = source.slice(2, -2).trim();
  let at = 0;
  let reads = 0;
  function take(pattern: RegExp) {
    pattern.lastIndex = at;
    const match = pattern.exec(body);
    if (!match) return false;
    at = pattern.lastIndex;
    while (/\s/.test(body.charAt(at))) at++;
    return true;
  }
  const quoted = () => take(/(?:'[^'{}\\\r\n]*'|"[^"{}\\\r\n]*")/y);
  const number = () => take(/-?\d+(?:\.\d+)?/y);
  function lookup() {
    const pair = take(/(?:state_attr|is_state)\b/y);
    if (!pair && !take(/(?:states|has_value)\b/y)) return false;
    if (++reads > 8 || !take(/\(/y) || !take(/(['"])[a-z0-9_]+\.[a-z0-9_]+\1/y))
      return false;
    if (pair && !(take(/,/y) && quoted())) return false;
    return take(/\)/y);
  }
  function term(depth: number): boolean {
    take(/not\b/y);
    if (take(/\(/y)) {
      if (depth >= 8 || !expression(depth + 1) || !take(/\)/y)) return false;
    } else if (
      !number() &&
      !quoted() &&
      !take(/(?:true|false|True|False)\b/y) &&
      !lookup()
    )
      return false;
    while (take(/\|/y)) {
      if (take(/(?:abs|lower|upper|trim)\b/y)) continue;
      if (!take(/(?:float|int|round)\b/y)) return false;
      if (take(/\(/y)) {
        number();
        if (!take(/\)/y)) return false;
      }
    }
    return true;
  }
  function expression(depth: number): boolean {
    if (!term(depth)) return false;
    while (take(/(?:==|!=|<=|>=|<|>|\+|-|\/|and\b|or\b)/y))
      if (!term(depth)) return false;
    return true;
  }
  if (!expression(0)) return false;
  if (take(/if\b/y) && !(expression(0) && take(/else\b/y) && expression(0)))
    return false;
  return at === body.length && reads > 0;
}
