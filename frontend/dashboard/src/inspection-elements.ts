type Path = (string | number)[];
type Targets = Map<Element, Path>;
const hosts = {
  automation: "manual-automation-editor",
  script: "manual-script-editor",
  dashboard: "hui-root",
};
type Kind = keyof typeof hosts;

interface Host extends Element {
  config?: Record<string, unknown>;
  dirty?: boolean;
  lovelace?: { editMode?: boolean };
}

const configProperties = new Map([
  ["hui-section", "config"],
  ["hui-card", "config"],
  ["hui-badge", "config"],
  ["ha-automation-trigger-row", "trigger"],
  ["ha-automation-condition-row", "condition"],
  ["ha-automation-action-row", "action"],
]);

// Home Assistant renders across open shadow roots. The rows and card wrappers
// keep the exact config objects even when layout and visibility change order.
function* descendants(parent: ParentNode): Generator<Element> {
  for (const element of parent.querySelectorAll("*")) {
    yield element;
    if (element.shadowRoot) yield* descendants(element.shadowRoot);
  }
}

function entityRows(
  card: Element,
  entities: unknown,
  path: Path,
  targets: Targets,
) {
  if (!Array.isArray(entities)) return;
  // The native entities card renders one wrapper per entry, including
  // hidden rows. A different layout cannot safely be indexed this way.
  const rows = card
    .querySelector(":scope > hui-entities-card")
    ?.shadowRoot?.querySelectorAll("#states > div");
  if (rows?.length !== entities.length) return;
  rows.forEach((row, i) => targets.set(row, [...path, "entities", i]));
}

function collect(host: Host, targets: Targets) {
  if (
    !host.config ||
    host.dirty ||
    host.lovelace?.editMode ||
    host.config.strategy ||
    host.config.use_blueprint
  )
    return;
  const elements = new Map<object, Element | null>();
  for (const element of descendants(host.shadowRoot ?? host)) {
    const property = configProperties.get(element.localName);
    if (!property) continue;
    const value = Reflect.get(element, property);
    if (value && typeof value === "object") {
      elements.set(value, elements.has(value) ? null : element);
    }
  }

  function match(config: unknown, path: Path) {
    if (!config || typeof config !== "object") return;
    const element = elements.get(config);
    if (element) {
      targets.set(element, path);
      if (element.localName === "hui-card") {
        entityRows(element, Reflect.get(config, "entities"), path, targets);
      }
    }
    if (Array.isArray(config)) {
      config.forEach((item, index) => match(item, [...path, index]));
    } else {
      for (const [key, value] of Object.entries(config)) {
        if (value && typeof value === "object") match(value, [...path, key]);
      }
    }
  }
  match(host.config, []);
}

export function inspectionElements(root: Document, kind: Kind): Targets {
  const name = hosts[kind];
  const targets: Targets = new Map();
  for (const element of descendants(root)) {
    if (element.localName === name) {
      collect(element, targets);
      break;
    }
  }
  return targets;
}
