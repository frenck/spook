import { compareText } from "../../../i18n.ts";
import { displayName } from "../../../connection/home.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch } from "../../targets/entity-filter.ts";
import type { Call } from "./calls.ts";
import { targetMismatch } from "./target.ts";

type Choice = {
  label: string;
  description: string;
  detail?: string;
  id: string;
};

export async function replacements(
  data: HomeData,
  call: Call,
  offset: number,
): Promise<Choice[]> {
  const target = call.targets.find(
    ({ start, end }) => start <= offset && offset <= end,
  );
  if (!target) return [];

  // A diagnostic may outlive the service registration or entity capabilities.
  const catalog = await data.actions().catch(() => undefined);
  const selector = actionMetadata(catalog?.services, call.action)?.target;
  if (!selector) return [];
  const [states, registry] = await Promise.all([
    data.entities().catch(() => undefined),
    data.targets(),
  ]);
  if (!states || (data.supportsTargets && !registry?.complete)) return [];
  const current = states.find(({ id }) => id === target.id);
  const entry = registry?.lookup("entity", target.id);
  if (!current || !targetMismatch(call.action, selector, current, entry))
    return [];

  const selected = new Set(call.targets.map(({ id }) => id));
  const options: Choice[] = [];
  for (const state of states) {
    const { id } = state;
    const candidate = registry?.lookup("entity", id);
    if (
      selected.has(id) ||
      id.startsWith("group.") ||
      candidate?.integrations?.includes("group") ||
      candidate?.disabled ||
      !state.state ||
      state.state === "unknown" ||
      state.state === "unavailable" ||
      entityMatch(selector, state, candidate) !== "yes"
    )
      continue;
    const name = displayName(state.name ?? candidate?.name, "");
    const location = displayName(candidate?.detail, "");
    const reading = displayName(
      [state.state, state.unit].filter(Boolean).join(" "),
      "",
    );
    options.push({
      id,
      label: name || id,
      description: name ? id : "",
      detail: [location, reading].filter(Boolean).join(" · "),
    });
  }
  return options.sort((a, b) => compareText(a.label, b.label));
}
