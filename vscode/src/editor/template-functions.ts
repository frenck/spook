import { mapping } from "./action-catalog.ts";
import type { Entity } from "./entities.ts";

type Parameter = {
  name: string;
  kind: "positional" | "both" | "keyword" | "args" | "kwargs";
  required: boolean;
};

export type Callable = {
  name: string;
  kind: "function" | "filter" | "test";
  parameters: Parameter[] | null;
  description?: string;
};

const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/;

function parameter(value: unknown): value is Parameter {
  return (
    mapping(value) &&
    typeof value.name === "string" &&
    identifier.test(value.name) &&
    typeof value.required === "boolean" &&
    typeof value.kind === "string" &&
    ["positional", "both", "keyword", "args", "kwargs"].includes(value.kind)
  );
}

export function functionCatalog(reply: unknown): Callable[] {
  if (!Array.isArray(reply)) return [];
  const result: Callable[] = [];
  for (const entry of reply) {
    if (!mapping(entry)) continue;
    const { name, kind, parameters, description } = entry;
    if (
      typeof name !== "string" ||
      !identifier.test(name) ||
      (kind !== "function" && kind !== "filter" && kind !== "test")
    )
      continue;
    result.push({
      name,
      kind,
      parameters:
        Array.isArray(parameters) && parameters.every(parameter)
          ? parameters
          : null,
      description: typeof description === "string" ? description : undefined,
    });
  }
  return result;
}

export function parameterLabel({ name, required, kind }: Parameter) {
  if (kind === "args") return "*" + name;
  if (kind === "kwargs") return "**" + name;
  return required ? name : name + "?";
}

export function signature(fn: Callable) {
  if (!fn.parameters) return fn.name + "(…)";
  const labels: string[] = [];
  let keywordOnly = false;
  for (const [index, param] of fn.parameters.entries()) {
    if (param.kind === "keyword" && !keywordOnly) labels.push("*");
    if (param.kind === "keyword" || param.kind === "args") keywordOnly = true;
    labels.push(parameterLabel(param));
    if (
      param.kind === "positional" &&
      fn.parameters[index + 1]?.kind !== "positional"
    )
      labels.push("/");
  }
  return fn.name + "(" + labels.join(", ") + ")";
}

type Arguments = { index: number; keyword?: string; used: string[] };

export function activeParameter(fn: Callable, call: Arguments) {
  const params = fn.parameters ?? [];
  if (call.keyword) {
    const named = params.findIndex(
      (p) =>
        p.name === call.keyword && (p.kind === "both" || p.kind === "keyword"),
    );
    return named >= 0 ? named : params.findIndex((p) => p.kind === "kwargs");
  }
  const rest = params.findIndex((p) => p.kind === "args");
  if (rest >= 0 && call.index >= rest && !call.used.length) return rest;
  return params.findIndex(
    (p, i) => i >= call.index - call.used.length && !call.used.includes(p.name),
  );
}

export function keywords(fn: Callable, call: Arguments) {
  if (call.keyword) return [];
  return (fn.parameters ?? []).filter(
    (p, index) =>
      (p.kind === "keyword" ||
        (p.kind === "both" && index >= call.index - call.used.length)) &&
      !call.used.includes(p.name),
  );
}

export function argumentValues(entity: Entity, name: string) {
  if (name === "state_attr" || name === "is_state_attr")
    return entity.attributeNames ?? [];
  if (name !== "is_state") return [];
  const choices = new Set([entity.state, ...(entity.options ?? [])]);
  if (
    !entity.options?.length &&
    (entity.state === "on" || entity.state === "off")
  ) {
    choices.add("on");
    choices.add("off");
  }
  return [...choices].filter(
    (choice) => choice.length > 0 && !/['"\\\p{Cc}]/u.test(choice),
  );
}
