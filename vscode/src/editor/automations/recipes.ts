import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { integrationMaps } from "../configuration/package-scope.ts";
import { rows } from "../completion/action-position.ts";
import { automationSlots } from "./automation-rows.ts";

type Kind = "automation" | "script";
type Recipe = { label: string; snippet: string };

const automation: Recipe = {
  label: "New automation",
  snippet:
    'alias: "${1:Hall motion}"\ntriggers:\n  - trigger: state\n    entity_id: ${2:binary_sensor.motion}\n    to: "on"\nconditions: []\nactions:\n  - action: ${3:light.turn_on}\n    target:\n      entity_id: ${4:light.hall}\nmode: single',
};

const script: Recipe = {
  label: "New script",
  snippet:
    'alias: "${1:Hall lights}"\nsequence:\n  - action: ${2:light.turn_on}\n    target:\n      entity_id: ${3:light.hall}\nmode: single',
};

const keyedScript: Recipe = {
  label: "New script with ID",
  snippet:
    '${1:hall_lights}:\n  alias: "${2:Hall lights}"\n  sequence:\n    - action: ${3:light.turn_on}\n      target:\n        entity_id: ${4:light.hall}\n  mode: single',
};

function listItem({ label, snippet }: Recipe) {
  return { label, snippet: "- " + snippet.replaceAll("\n", "\n  ") };
}

const recipes: Record<"trigger" | "condition" | "step", Recipe[]> = {
  trigger: [
    {
      label: "State trigger",
      snippet:
        'trigger: state\nentity_id: ${1:binary_sensor.motion}\nto: "${2:on}"',
    },
    {
      label: "Numeric state trigger",
      snippet:
        "trigger: numeric_state\nentity_id: ${1:sensor.temperature}\nabove: ${2:25}",
    },
    {
      label: "Sun trigger",
      snippet: "trigger: sun\nevent: ${1|sunset,sunrise|}",
    },
    { label: "Time trigger", snippet: 'trigger: time\nat: "${1:07:00:00}"' },
    {
      label: "Time pattern trigger",
      snippet: 'trigger: time_pattern\nminutes: "/${1:15}"',
    },
    {
      label: "Template trigger",
      snippet:
        "trigger: template\nvalue_template: \"{{ is_state('${1:binary_sensor.motion}', '${2:on}') }}\"",
    },
    {
      label: "Conversation trigger",
      snippet:
        'trigger: conversation\ncommand: "${1:Turn on the hallway lights}"',
    },
    {
      label: "Event trigger",
      snippet: "trigger: event\nevent_type: ${1:event_name}",
    },
  ],
  condition: [
    {
      label: "State condition",
      snippet:
        'condition: state\nentity_id: ${1:binary_sensor.motion}\nstate: "${2:on}"',
    },
    {
      label: "Numeric state condition",
      snippet:
        "condition: numeric_state\nentity_id: ${1:sensor.temperature}\nbelow: ${2:20}",
    },
    {
      label: "Template condition",
      snippet: 'condition: template\nvalue_template: "{{ ${1:true} }}"',
    },
    {
      label: "Time condition",
      snippet:
        'condition: time\nafter: "${1:07:00:00}"\nbefore: "${2:22:00:00}"',
    },
    {
      label: "Sun condition",
      snippet: "condition: sun\nafter: ${1:sunrise}\nbefore: ${2:sunset}",
    },
    {
      label: "Logical condition",
      snippet:
        'condition: ${1|or,and,not|}\nconditions:\n  - condition: state\n    entity_id: ${2:binary_sensor.motion}\n    state: "${3:on}"',
    },
  ],
  step: [
    {
      label: "Perform action",
      snippet:
        "action: ${1:light.turn_on}\ntarget:\n  entity_id: ${2:light.hall}",
    },
    { label: "Delay", snippet: 'delay: "${1:00:00:05}"' },
    {
      label: "Wait for trigger",
      snippet:
        'wait_for_trigger:\n  - trigger: state\n    entity_id: ${1:binary_sensor.motion}\n    to: "${2:off}"\ntimeout: "${3:00:05:00}"',
    },
    {
      label: "Wait for template",
      snippet:
        "wait_template: \"{{ is_state('${1:binary_sensor.motion}', '${2:off}') }}\"\ntimeout: \"${3:00:05:00}\"\ncontinue_on_timeout: false",
    },
    {
      label: "If then else",
      snippet:
        'if:\n  - condition: state\n    entity_id: ${1:binary_sensor.motion}\n    state: "${2:on}"\nthen:\n  - action: ${3:light.turn_on}\n    target:\n      entity_id: ${4:light.hall}\nelse: []',
    },
    {
      label: "Repeat actions",
      snippet:
        'repeat:\n  count: ${1:3}\n  sequence:\n    - ${2:delay: "00:00:01"}',
    },
    {
      label: "Choose actions",
      snippet:
        'choose:\n  - conditions:\n      - condition: state\n        entity_id: ${1:binary_sensor.motion}\n        state: "${2:on}"\n    sequence:\n      - action: ${3:light.turn_on}\n        target:\n          entity_id: ${4:light.hall}\ndefault: []',
    },
    {
      label: "Parallel actions",
      snippet:
        "parallel:\n  - action: ${1:light.turn_on}\n    target:\n      entity_id: ${2:light.hall}\n  - action: ${3:switch.turn_on}\n    target:\n      entity_id: ${4:switch.fan}",
    },
    {
      label: "Repeat for each",
      snippet:
        'repeat:\n  for_each:\n    - ${1:binary_sensor.hall_motion}\n    - ${2:binary_sensor.kitchen_motion}\n  sequence:\n    - wait_template: "{{ is_state(repeat.item, \'off\') }}"\n      timeout: "${3:00:01:00}"\n      continue_on_timeout: false',
    },
    {
      label: "Repeat while",
      snippet:
        "repeat:\n  while:\n    - condition: template\n      value_template: \"{{ is_state('${1:binary_sensor.motion}', 'on') and repeat.index <= ${2:3} }}\"\n  sequence:\n    - delay: \"${3:00:00:05}\"",
    },
    {
      label: "Repeat until",
      snippet:
        "repeat:\n  sequence:\n    - delay: \"${1:00:00:05}\"\n  until:\n    - condition: template\n      value_template: \"{{ is_state('${2:binary_sensor.motion}', 'off') or repeat.index >= ${3:3} }}\"",
    },
  ],
};

function rowRecipes(section: keyof typeof recipes, domain: Kind) {
  const options = recipes[section].map(listItem);
  if (section === "condition" && domain === "automation")
    options.push(
      listItem({
        label: "Trigger ID condition",
        snippet: 'condition: trigger\nid: "${1:0}"',
      }),
    );
  return options;
}

function* documents(root: unknown, kind: Kind): Generator<YAMLMap> {
  if (kind === "automation") {
    yield* rows(
      isMap(root) && root.has("automation")
        ? root.get("automation", true)
        : root,
    );
  } else if (isMap(root)) {
    if (root.has("sequence")) yield root;
    else {
      const scripts = root.get("script", true) ?? root;
      if (isMap(scripts))
        for (const { value } of scripts.items)
          if (isMap(value) && value.has("sequence")) yield value;
    }
  }
}

function lineAt(text: string, offset: number) {
  const start = offset ? text.lastIndexOf("\n", offset - 1) + 1 : 0;
  const next = text.indexOf("\n", offset);
  const line = text
    .slice(start, next < 0 ? undefined : next)
    .replace(/\r$/, "");
  return { start, line };
}

// What a file has for each of the two, wherever it keeps them.
function* domains(
  root: unknown,
  kind: Kind | "package",
): Generator<[Kind, unknown]> {
  if (kind !== "package") {
    yield [kind, root];
    return;
  }
  for (const map of integrationMaps(root)) {
    for (const pair of map.items) {
      if (!isScalar(pair.key) || pair.key.tag) continue;
      const domain = String(pair.key.value).split(" ")[0];
      if (domain === "automation" || domain === "script")
        yield [domain, pair.value];
    }
  }
}

const parsed = (text: string) =>
  parseDocument(text, { stringKeys: true, logLevel: "error" });

// Probe an unfinished row with a real mapping and verify its exact offset.
// This excludes lookalikes in templates, comments, variables and action data.
function slot(
  text: string,
  key: string,
  start: number,
  kind: Kind | "package",
) {
  const doc = parsed(text);
  if (doc.errors.length) return;
  for (const [domain, value] of domains(doc.contents, kind)) {
    const found = find(value, domain);
    if (found) return found;
  }

  function find(value: unknown, domain: Kind) {
    if (key === "sequence") {
      // A keyed starter must be a sibling of scripts, never of script options.
      if (domain !== "script" || !isMap(value)) return;
      const scripts = value.get("script", true) ?? value;
      if (
        !isMap(scripts) ||
        !scripts.items.every(
          ({ value }) =>
            isMap(value) &&
            (value.has("sequence") || value.has("use_blueprint")),
        )
      )
        return;
    }
    for (const root of documents(value, domain)) {
      const found = slotIn(root, domain, key, start);
      if (found) return found;
    }
  }
}

function slotIn(root: YAMLMap, domain: Kind, key: string, start: number) {
  if (root.has("use_blueprint")) return;
  for (const [section, row] of automationSlots(root, domain)) {
    const value = row.get(key, true);
    if (
      isScalar(value) &&
      value.range?.[0] === start &&
      (key !== "id" || value.value === "generated")
    )
      return { section, row, domain };
  }
}

type Tree = ReturnType<typeof parsed>;

// The one automation or script around this place, on lines of its own.
function around(
  text: string,
  offset: number,
  kind: Kind | "package",
  tree: Tree,
) {
  if (tree.errors.length) return;
  for (const [domain, value] of domains(tree.contents, kind))
    for (const { range, flow } of documents(value, domain)) {
      if (!range || offset < range[0] || offset >= range[1]) continue;
      const { start } = lineAt(text, range[0]);
      // Further to the left, a new row ends this one.
      if (offset - lineAt(text, offset).start < range[0] - start) return;
      const block = !flow && /^ *(?:- +)?$/.test(text.slice(start, range[0]));
      return block
        ? { domain, start, from: range[0], end: range[1] }
        : undefined;
    }
}

// A long file has hundreds of them. The unfinished row can only change the one
// that it is in, so that is all there is to read again.
function slotInside(
  text: string,
  probe: string,
  from: number,
  offset: number,
  own: NonNullable<ReturnType<typeof around>>,
) {
  const lead = " ".repeat(own.from - own.start) + text.slice(own.from, from);
  const doc = parsed(lead + probe + "true" + text.slice(offset, own.end));
  if (doc.errors.length || !isMap(doc.contents)) return;
  return slotIn(
    doc.contents,
    own.domain,
    "spook_recipe",
    lead.length + probe.length,
  );
}

export function recipePosition(
  text: string,
  offset: number,
  kind: Kind | "package",
  single = false,
  // The text as it is now, when somebody parsed it already.
  tree?: Tree,
) {
  const { start, line } = lineAt(text, offset);
  const match = /^( *)(?:- *)?[a-zA-Z_]*$/.exec(line);
  if (!match || offset !== start + line.length) return;
  const from = start + match[1].length;
  const at = (recipes: Recipe[]) => ({ start: from, end: offset, recipes });
  const mapping = !line.includes("-");
  if (
    mapping &&
    kind !== "package" &&
    // A heading or commented example should survive inserting the first row.
    !text
      .slice(0, from)
      .replace(/^ *#.*$/gm, "")
      .trim() &&
    !text
      .slice(offset)
      .replace(/^ *#.*$/gm, "")
      .trim()
  ) {
    if (kind === "script") return at(single ? [script] : [keyedScript]);
    if (single) return at([automation]);
  }
  const probe = "- spook_recipe: ";
  const own = tree && around(text, from, kind, tree);
  const found = own
    ? slotInside(text, probe, from, offset, own)
    : slot(
        text.slice(0, from) + probe + "true" + text.slice(offset),
        "spook_recipe",
        from + probe.length,
        kind,
      );
  // A new script goes next to the others, never inside one.
  if (!found && !own && mapping && !single && kind !== "automation") {
    const prefix = "hall_lights:\n" + match[1] + "  sequence: ";
    const entry = slot(
      text.slice(0, from) + prefix + "true" + text.slice(offset),
      "sequence",
      from + prefix.length,
      kind,
    );
    if (
      entry?.domain === "script" &&
      entry.section === "root" &&
      entry.row.items.length === 1
    )
      return at([keyedScript]);
  }
  if (!found || found.row.items.length !== 1) return;
  if (!single && found.domain === "automation" && found.section === "root")
    return at([listItem(automation)]);
  const { section } = found;
  if (section !== "trigger" && section !== "condition" && section !== "step")
    return;
  return at(rowRecipes(section, found.domain));
}

// Expand only a real, empty list. The snippet editor supplies the line's
// leading whitespace, but a mapping after a sequence dash needs extra indent.
export function emptyRecipePosition(
  text: string,
  offset: number,
  kind: Kind | "package",
) {
  const { start, line } = lineAt(text, offset);
  const match =
    /^( *)((?:- +)*)(?:triggers?|conditions?|actions?|sequence|if|then|else|default|parallel|wait_for_trigger|while|until|and|or|not):[ \t]+\[ *\]([ \t]+#.*)?[ \t]*$/.exec(
      line,
    );
  if (!match || offset > start + line.length) return;
  const [, leading, dashes, comment] = match;
  if (comment && offset >= start + line.indexOf("#")) return;
  const from = start + line.indexOf(":") + 1;
  const end = start + line.length;
  const indent = " ".repeat(dashes.length + 2);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const probe = newline + leading + indent + "- spook_recipe: ";
  const found = slot(
    text.slice(0, from) + probe + "true" + text.slice(end),
    "spook_recipe",
    from + probe.length,
    kind,
  );
  if (!found) return;
  const { section } = found;
  if (section !== "trigger" && section !== "condition" && section !== "step")
    return;
  const prefix = (comment ?? "").replace(/[\\$}]/g, "\\$&");
  return {
    start: from,
    end,
    recipes: rowRecipes(section, found.domain).map(({ label, snippet }) => ({
      label,
      snippet:
        prefix + newline + indent + snippet.replaceAll("\n", newline + indent),
    })),
  };
}

export function idPosition(
  text: string,
  offset: number,
  kind: Kind | "package",
  managed: boolean,
) {
  const { start, line } = lineAt(text, offset);
  const match = /^( *(?:- +)?id:)( *)(["']?)\3( *| +#.*)$/.exec(line);
  if (!match || (line.includes("#") && offset >= start + line.indexOf("#")))
    return;
  const quote = match[3];
  if (quote && !match[2]) return;
  const value = start + match[1].length + match[2].length;
  const prefix = match[2] ? "" : " ";
  const insert = value + quote.length;
  const probe =
    text.slice(0, value) + prefix + quote + "generated" + text.slice(insert);
  const found = slot(probe, "id", value + prefix.length, kind);
  if (!found) return;
  const allowed =
    found.section === "trigger" ||
    (!managed && found.domain === "automation" && found.section === "root");
  if (allowed && !found.row.has("<<") && !found.row.anchor && !found.row.tag)
    return { offset: insert, prefix, section: found.section };
}
