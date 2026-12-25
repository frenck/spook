import { validLinkId } from "../../connection/entity-link.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

// What the home answers: facts, never sentences. They are worded here, in the
// language of who reads them.
export type Fact = Record<string, unknown>;

export type Named = {
  name: string;
  state?: string;
  deviceClass?: string;
  unit?: string;
};

type Answer = {
  id: string;
  // When the home was asked. The answer is as old as that.
  askedAt: number;
  keepDays?: number;
  leftOut: boolean;
  limits: string[];
  entities: Map<string, Named>;
  problem?: string;
};

export type WhyAnswer = Answer & { chain: Fact[]; end?: Fact };

export type WhyNotAnswer = Answer & {
  key?: string;
  mode?: string;
  start: number;
  end: number;
  findings: Fact[];
};

export function text(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

export function moment(value: unknown) {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : undefined;
}

export function amount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export function facts(value: unknown): Fact[] {
  return Array.isArray(value) ? value.filter(mapping) : [];
}

export function texts(value: unknown): string[] {
  return [value].flat().filter((item) => typeof item === "string");
}

export function unreadable(): never {
  throw new Error(t("Spook gave an answer this extension cannot read."));
}

export function named(value: unknown) {
  const entities = new Map<string, Named>();
  if (!mapping(value)) return entities;
  for (const [id, entity] of Object.entries(value)) {
    if (!validLinkId("entity", id) || !mapping(entity)) continue;
    entities.set(id, {
      name: text(entity.name) ?? id,
      state: text(entity.state),
      deviceClass: text(entity.device_class),
      unit: text(entity.unit),
    });
  }
  return entities;
}

function answer(value: unknown, id: string): Answer & { raw: Fact } {
  if (!mapping(value) || value.entity_id !== id) return unreadable();
  const askedAt = moment(value.asked_at);
  if (askedAt === undefined) return unreadable();
  return {
    raw: value,
    id,
    askedAt,
    keepDays: amount(value.keep_days),
    leftOut: value.left_out === true,
    limits: texts(value.limits),
    entities: named(value.entities),
    problem: text(value.problem),
  };
}

export function whyAnswer(value: unknown, id: string): WhyAnswer {
  const { raw, ...common } = answer(value, id);
  const chain = facts(raw.chain);
  if (!common.problem && !chain.length) return unreadable();
  return { ...common, chain, end: mapping(raw.end) ? raw.end : undefined };
}

export function whyNotAnswer(value: unknown, id: string): WhyNotAnswer {
  const { raw, ...common } = answer(value, id);
  const window = mapping(raw.window) ? raw.window : {};
  const start = moment(window.start);
  const end = moment(window.end);
  if (start === undefined || end === undefined) return unreadable();
  if (!common.problem && !Array.isArray(raw.findings)) return unreadable();
  return {
    ...common,
    key: text(raw.item_id),
    mode: text(raw.mode),
    start,
    end,
    findings: facts(raw.findings),
  };
}
