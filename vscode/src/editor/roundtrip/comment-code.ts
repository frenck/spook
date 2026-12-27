import {
  conditionKeys,
  stepKeys,
  triggerKeys,
} from "../automations/step-keys.ts";

// The keys of an automation or script. After a # each of them is far more
// likely to be something a person switched off than the start of a sentence.
const homeKeys = new Set([
  ...[...stepKeys, ...triggerKeys, ...conditionKeys],
  ...["id", "alias", "description", "mode", "max", "enabled", "metadata"],
  ...["triggers", "conditions", "actions", "fields", "selector"],
  ...["target", "data", "entity", "options", "values", "default"],
  ...["for", "from", "to", "at", "above", "below", "attribute", "state"],
  ...["weekday", "before", "after", "offset", "zone", "topic", "payload"],
  ...["count", "while", "until", "then", "else", "timeout", "error"],
  ...["days", "hours", "minutes", "seconds", "milliseconds"],
  ...["domain", "type", "subtype", "command", "message", "title"],
]);

// Words people put before a remark, also when only one word follows.
const reminders = new Set([
  ...["todo", "fixme", "note", "nb", "ps", "tip", "hint", "why", "reason"],
  ...["info", "warning", "idea", "hinweis", "notiz", "grund", "nota", "ojo"],
  ...["motivo", "raison", "attention", "astuce", "opmerking", "reden", "let"],
  ...["obs", "aviso", "motif", "remarque"],
]);

// Comments that a tool reads instead of a person.
const toolComment =
  /^#\s*(?:#?(?:end)?region\b|yamllint\b|yaml-language-server\b|prettier-ignore|cspell|spell-?checker|vim?:|-\*-|noqa\b|!)/i;

// An ID like light.hall or turn_on. Two checks, because one expression for both
// takes minutes on a long line of underscores.
const idWords = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
const joined = /.[._]./;

function isId(word: string) {
  return idWords.test(word) && joined.test(word);
}

// Whether this reads as YAML or a template that a person switched off, and not
// as something they wrote for people. In doubt it is code: leaving a remark
// alone is a small loss, making a note of a switched-off step is not.
export function looksLikeCode(comments: string[], ownKeys: Set<string>) {
  if (comments.some((comment) => toolComment.test(comment))) return true;

  return comments.some((comment) =>
    codeLine(comment.replace(/^#+/, "").trim(), ownKeys),
  );
}

function codeLine(line: string, ownKeys: Set<string>): boolean {
  if (!line) return false;

  const item = /^-\s+(.*)$/.exec(line);
  if (item) return codeLine(item[1], ownKeys) || !/\s/.test(item[1].trim());

  // Templates, lists and mappings on one line, tags, anchors and aliases.
  if (/^(?:\{|\}|\[|\]|!\w|<<:|[&*]\w+$)/.test(line)) return true;
  if (/[%}]\}$/.test(line) && !/\{[{%]/.test(line)) return true;
  if (/\w\(\s*['"]/.test(line.replace(/\{\{.*?\}\}/g, ""))) return true;

  if (/^(?:true|false|null|on|off|yes|no)$/i.test(line)) return true;
  if (line.split(/[\s,]+/).every(isId)) return true;

  const pair = /^("[^"]*"|'[^']*'|[^\s:]+)\s*:(?:\s+(.*))?$/.exec(line);
  return !!pair && codePair(pair[1], pair[2] ?? "", ownKeys);
}

function codePair(key: string, value: string, ownKeys: Set<string>) {
  if (/^["']/.test(key) || /[_.]/.test(key)) return true;
  if (reminders.has(key.toLowerCase())) return false;
  if (homeKeys.has(key) || ownKeys.has(key)) return true;

  // A name Spook does not know, with one value behind it: "brightness: 50" more
  // than it is "beware: Anna".
  return (
    /^[a-z][a-z0-9-]*$/.test(key) &&
    (!/\s/.test(value) || /^(["'[{|>!&*]|\d)/.test(value))
  );
}
