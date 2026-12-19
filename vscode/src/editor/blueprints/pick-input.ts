import { window, type QuickPickItem } from "vscode";
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import { displayName } from "../../connection/home.ts";
import { mapping } from "../../protocol/values.ts";
import {
  fieldDetail,
  selectorKind,
  selectorOptions,
} from "../completion/action-fields.ts";
import { entityDomains } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import { acceptsDevice, acceptsEntity } from "./selectors.ts";
import type { BlueprintInput } from "./catalog.ts";

type Choice = QuickPickItem & { value: unknown; targetKind?: TargetKind };
type Answer = { value: unknown };
const kinds: TargetKind[] = ["entity", "device", "area", "floor", "label"];

async function targets(
  data: HomeData,
  kind: TargetKind | undefined,
  settings: Record<string, unknown>,
) {
  const [registry, states] = await Promise.all([
    data.targets(),
    !kind || kind === "entity" ? data.entities() : [],
  ]);
  const entity = kind === "entity" ? settings : settings.entity;
  const domains = entityDomains({ entity });
  const filters = mapping(entity) ? entity : { filter: entity };
  const device =
    kind === "device" ? (settings.filter ?? settings) : settings.device;
  const choices: Choice[] = [];
  for (const type of kind ? [kind] : kinds) {
    if (type === "entity") {
      for (const state of states) {
        const { id } = state;
        const entry = registry?.lookup(type, id);
        if (!acceptsEntity(filters, state, entry)) continue;
        choices.push({
          targetKind: type,
          label: displayName(state.name ?? entry?.name, id),
          description: id,
          detail:
            [entry?.detail, entry?.integrations?.join(", ")]
              .filter(Boolean)
              .join(" · ") || undefined,
          value: id,
        });
      }
    } else {
      for (const item of registry?.list(type, domains) ?? []) {
        if (
          item.disabled ||
          (type === "device" && !acceptsDevice(device, item))
        )
          continue;
        choices.push({
          targetKind: type,
          label: displayName(item.name, item.id),
          description: type + " · " + item.id,
          detail:
            [item.detail, item.integrations?.join(", ")]
              .filter(Boolean)
              .join(" · ") || undefined,
          value: item.id,
        });
      }
    }
  }
  return choices;
}

// The generated document stores JSON-compatible values. Never resolve a
// custom tag or expand an alias supplied in the single-line YAML editor.
function yaml(text: string): Answer | undefined {
  const doc = parseDocument(text, {
    resolveKnownTags: false,
    prettyErrors: false,
    logLevel: "error",
  });
  if (!doc.contents || doc.errors.length || doc.warnings.length) return;
  let unsafe = false;
  visit(doc, (_, node) => {
    if (
      isAlias(node) ||
      ((isScalar(node) || isMap(node) || isSeq(node)) &&
        (node.tag || node.anchor)) ||
      (isScalar(node) &&
        typeof node.value === "number" &&
        !Number.isFinite(node.value)) ||
      (isMap(node) &&
        node.items.some(
          ({ key }) =>
            !isScalar(key) ||
            typeof key.value !== "string" ||
            ["<<", "__proto__"].includes(key.value),
        ))
    ) {
      unsafe = true;
      return visit.BREAK;
    }
  });
  if (!unsafe) return { value: doc.toJS({ maxAliasCount: 0 }) };
}

export async function pickInput(
  input: BlueprintInput,
  previous: unknown,
  data: HomeData,
  current: () => boolean,
): Promise<Answer | undefined> {
  if (!current()) return;
  const selector = input.selector ?? {};
  const [type, raw] = Object.entries(selector)[0] ?? [];
  const settings = mapping(raw) ? raw : {};
  const title = [input.section, input.name].filter(Boolean).join(" · ");
  const prompt = displayName(input.description, "");
  const initial = previous === undefined ? input.default : previous;
  const kind = selectorKind(selector);
  const target = type === "target";
  const multiple = target || settings.multiple === true;
  const options =
    type === "select" ? { select: { ...settings, multiple: false } } : selector;
  const choices: Choice[] =
    kind || target
      ? await targets(data, kind, settings).catch(() => [])
      : selectorOptions(options).map((option) => {
          const value =
            option.type === "boolean"
              ? option.value === "true"
              : option.type === "number"
                ? Number(option.value)
                : option.value;
          return {
            value,
            label: displayName(
              option.label,
              typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : option.value,
            ),
            description: option.label ? option.value : undefined,
          };
        });
  if (!current()) return;
  if (choices.length) {
    for (const choice of choices) {
      const selected =
        target && mapping(initial)
          ? initial[choice.targetKind + "_id"]
          : initial;
      choice.picked = Array.isArray(selected)
        ? selected.includes(choice.value)
        : selected === choice.value;
      if (choice.picked && !multiple)
        choice.detail = ["Current selection", choice.detail]
          .filter(Boolean)
          .join(" · ");
    }
    const config = {
      title,
      placeHolder:
        prompt || (multiple ? "Choose one or more values" : "Choose a value"),
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
    };
    if (!multiple) {
      // VS Code only honors picked for multi-select lists.
      choices.sort((a, b) => Number(b.picked) - Number(a.picked));
      const picked = await window.showQuickPick(choices, config);
      if (picked && current()) return { value: picked.value };
      return;
    }
    const picked = await window.showQuickPick(choices, {
      ...config,
      canPickMany: true,
    });
    if (!picked || !current() || (!picked.length && input.required)) return;
    if (!target) return { value: picked.map((item) => item.value) };
    if (picked.length === 1)
      return { value: { [picked[0].targetKind + "_id"]: picked[0].value } };
    const value: Record<string, unknown[]> = {};
    for (const item of picked)
      (value[item.targetKind + "_id"] ??= []).push(item.value);
    return { value };
  }

  const text = type === "text" && !multiple;
  const number = type === "number";
  const hint = fieldDetail(selector);
  function parse(value: string): Answer | undefined {
    if (input.required && !value.trim()) return;
    if (text) return { value };
    if (!number) return yaml(value);
    const n = Number(value);
    if (
      !value.trim() ||
      !Number.isFinite(n) ||
      (typeof settings.min === "number" && n < settings.min) ||
      (typeof settings.max === "number" && n > settings.max)
    )
      return;
    return { value: n };
  }
  const value = await window.showInputBox({
    title,
    prompt: [
      kind || target
        ? "No matching choices available. Enter YAML manually."
        : undefined,
      prompt,
      hint,
    ]
      .filter(Boolean)
      .join(" · "),
    ignoreFocusOut: true,
    password: text && settings.type === "password",
    value:
      initial === undefined
        ? undefined
        : text || number
          ? String(initial)
          : JSON.stringify(initial),
    placeHolder: text
      ? "Enter text"
      : number
        ? "Enter a number"
        : "Enter a YAML value, list or mapping",
    validateInput: (value) =>
      parse(value)
        ? undefined
        : text
          ? "Enter a value."
          : number
            ? "Enter a number within the allowed range."
            : "Enter valid YAML without tags, anchors or aliases.",
  });
  if (current() && value !== undefined) return parse(value);
}
