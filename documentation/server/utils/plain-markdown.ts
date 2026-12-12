/**
 * Turn a parsed page (a minimark tree) into one that prints as plain
 * Markdown, for the Markdown copies of the pages and `llms-full.txt`.
 *
 * On the site, the components in the docs (`:term[...]`, `::screenshot`,
 * `::fold` and friends) render into something a person sees. In a
 * Markdown copy, they would print as MDC syntax: noise a model has to guess
 * at. Each one becomes the plain Markdown closest to what it shows.
 */

import icons from "../../public/data/icons.json" with { type: "json" };
import type {
  AgentToolGroup,
  AgentToolKind,
} from "../../app/utils/agentTools.ts";
import type {
  DiscoveryDevice,
  DiscoveryProtocol,
} from "../../app/utils/discovery.ts";

export type MinimarkNode = string | MinimarkElement;
export type MinimarkElement = [
  string,
  Record<string, unknown>,
  ...MinimarkNode[],
];

// What plain Markdown can print. Anything else is a component.
const MARKDOWN_TAGS = new Set([
  "a",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "input",
  "li",
  "ol",
  "p",
  "pre",
  "strong",
  "style",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

// The callouts, and the word they start with.
const CALLOUTS: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  caution: "Caution",
  important: "Important",
};

// Components that fill themselves from data, not from the Markdown. The
// copy has nothing to show for them, so it sends the reader to the page.
const DATA_COMPONENTS = new Set([
  "blueprint-list",
  "docs-hub",
  "integration-catalog",
  "media-list",
  "release-notes",
  "repair-index",
]);

// The screenshots in the copies are the English ones, in the light theme.
const SCREENSHOTS = "/images/screenshots/en/light";

function isElement(node: MinimarkNode): node is MinimarkElement {
  return Array.isArray(node);
}

function childrenOf(node: MinimarkElement): MinimarkNode[] {
  return node.slice(2) as MinimarkNode[];
}

/** The contents of a card, as one line: its paragraphs run together. */
function inline(nodes: MinimarkNode[]): MinimarkNode[] {
  return nodes.flatMap((node, index) => {
    const separator = index > 0 ? [" "] : [];
    if (isElement(node) && node[0] === "p") {
      return [...separator, ...childrenOf(node)];
    }

    return [...separator, node];
  });
}

/** A link to a card's page, with what the card says about it. */
function card(node: MinimarkElement, convert: Convert): MinimarkNode[] {
  const { title, to } = node[1] as { title?: string; to?: string };
  const text = inline(convert(childrenOf(node)));
  const link: MinimarkNode = to
    ? ["a", { href: to }, title ?? to]
    : ["strong", {}, title ?? ""];

  return text.length ? [link, ": ", ...text] : [link];
}

/** A callout: a quote that starts with what kind it is, in bold. */
function callout(label: string, children: MinimarkNode[]): MinimarkElement {
  const lead: MinimarkNode[] = [["strong", {}, `${label}:`], " "];
  const [first, ...rest] = children;
  if (first && isElement(first) && first[0] === "p") {
    return [
      "blockquote",
      {},
      ["p", {}, ...lead, ...childrenOf(first)],
      ...rest,
    ];
  }

  return ["blockquote", {}, ["p", {}, ...lead], ...children];
}

// What a tool can do to the house, the way the panel's badges say it.
const AGENT_TOOL_KINDS: Record<AgentToolKind, string> = {
  looks: "Only looks",
  changes: "Can change things",
  removes: "Can overwrite or remove things",
};

/** Spook's tools for AI agents: a heading per group, a line per tool. */
function agentToolList(groups: AgentToolGroup[]): MinimarkNode[] {
  return groups.flatMap((group): MinimarkNode[] => [
    ["h2", { id: group.id }, group.title],
    ["p", {}, group.description],
    [
      "ul",
      {},
      ...group.tools.map((tool): MinimarkNode => [
        "li",
        {},
        ["strong", {}, tool.title],
        " (",
        ["code", {}, tool.name],
        `, ${[
          AGENT_TOOL_KINDS[tool.kind],
          ...(tool.asksFirst ? ["asks first"] : []),
          ...(tool.needs ? [`needs ${tool.needs}`] : []),
        ].join(", ")}): `,
        ...(tool.body as MinimarkNode[]),
      ]),
    ],
  ]);
}

// How Spook hears a device, by the anchor of its heading on `/discovery`.
const DISCOVERY_PROTOCOLS: Record<DiscoveryProtocol, string> = {
  zeroconf: "Zeroconf",
  ssdp: "SSDP",
  bluetooth: "Bluetooth",
  dhcp: "DHCP",
  apps: "Apps",
  infrared: "Infrared",
};

/** Every device Spook discovers, one row each, as a Markdown table. */
function discoveryTable(devices: DiscoveryDevice[]): MinimarkElement {
  const cell = (tag: string, ...content: MinimarkNode[]): MinimarkNode => [
    tag,
    {},
    ...content,
  ];

  return [
    "table",
    {},
    [
      "thead",
      {},
      [
        "tr",
        {},
        cell("th", "Device"),
        cell("th", "Integration"),
        cell("th", "Found over"),
      ],
    ],
    [
      "tbody",
      {},
      ...devices.map((row): MinimarkNode => [
        "tr",
        {},
        cell("td", row.device),
        cell(
          "td",
          ["a", { href: row.url }, row.integration],
          ...(row.builtIn ? [" (built into Home Assistant)"] : []),
        ),
        cell(
          "td",
          row.protocols
            .map((protocol) => DISCOVERY_PROTOCOLS[protocol])
            .join(", "),
        ),
      ]),
    ],
  ];
}

type Convert = (nodes: MinimarkNode[]) => MinimarkNode[];

/**
 * The plain Markdown version of a page's nodes. Returns new nodes, and
 * leaves the ones it was given alone.
 *
 * `page` is the address of the page, for components that only exist on it.
 * `screenshotFormat` is what the English screenshots are.
 */
export function plainMarkdown(
  nodes: MinimarkNode[],
  {
    page,
    screenshotFormat = "avif",
  }: { page: string; screenshotFormat?: string },
): MinimarkNode[] {
  const convert: Convert = (list) => list.flatMap(one);

  function one(node: MinimarkNode): MinimarkNode[] {
    if (!isElement(node)) {
      return [node];
    }

    const [tag, props] = node;

    // A code block prints from its own source, whatever is inside it.
    if (tag === "pre") {
      return [node];
    }

    // Plain Markdown, with only the attributes Markdown has a place for:
    // `{class="mx-auto"}` after an image is MDC too.
    if (MARKDOWN_TAGS.has(tag)) {
      if (tag === "img") {
        const { src, alt, title } = props;
        return [["img", { src, alt, ...(title ? { title } : {}) }]];
      }

      if (tag === "code") {
        return [["code", {}, ...childrenOf(node)]];
      }

      return [[tag, props, ...convert(childrenOf(node))]];
    }

    const children = convert(childrenOf(node));

    if (tag in CALLOUTS) {
      return [callout(CALLOUTS[tag]!, children)];
    }

    // The answer at the top of a page reads like a callout in a copy too.
    if (tag === "in-short") {
      return [callout("In short", children)];
    }

    // A word from the glossary: just the word. A link on every one of them
    // would add far more than it tells, and the glossary is a page of its
    // own.
    if (tag === "term") {
      return children;
    }

    if (tag === "screenshot") {
      const { name, alt } = props as { name?: string; alt?: string };
      return [
        [
          "p",
          {},
          ["img", { src: `${SCREENSHOTS}/${name}.${screenshotFormat}`, alt }],
        ],
        ...children,
      ];
    }

    // What sits behind a fold or a tab is all there in the copy, below its
    // label.
    if (tag === "accordion-item" || tag === "tabs-item" || tag === "fold") {
      const { label } = props as { label?: string };
      return label ? [["p", {}, ["strong", {}, label]], ...children] : children;
    }

    if (tag === "card-group") {
      const cards = childrenOf(node).filter(isElement);
      return [
        [
          "ul",
          {},
          ...cards.map((item): MinimarkNode => [
            "li",
            {},
            ...card(item, convert),
          ]),
        ],
      ];
    }

    if (tag === "card") {
      return [["p", {}, ...card(node, convert)]];
    }

    if (tag === "iframe") {
      const { src, title } = props as { src?: string; title?: string };
      return src ? [["p", {}, ["a", { href: src }, title ?? src]]] : [];
    }

    // The icon browser draws the icons in the browser. A copy lists them by
    // name, with what they are found by: that is what a model needs to
    // answer which icon to use.
    if (tag === "icon-browser") {
      return [
        [
          "ul",
          {},
          ...icons.icons.map((icon): MinimarkNode => [
            "li",
            {},
            ["code", {}, `spook:${icon.name}`],
            `: ${icon.keywords.join(", ")}`,
          ]),
        ],
      ];
    }

    // The devices Spook discovers came along from its catalog, see
    // `modules/discovery-catalog.ts`. A copy prints them as a table: a
    // model asked whether Spook finds a device needs every row.
    if (tag === "discovery-catalog") {
      const { devices = [] } = props as { devices?: DiscoveryDevice[] };
      return [discoveryTable(devices)];
    }

    // Spook's tools came along from the code and the sentences written for
    // them, see `modules/ai-agent-tools.ts`. A model reading the copy wants
    // every one of them.
    if (tag === "ai-agent-tools") {
      const { groups = [] } = props as { groups?: AgentToolGroup[] };
      return agentToolList(groups);
    }

    if (DATA_COMPONENTS.has(tag)) {
      return [
        [
          "p",
          {},
          "The list is on ",
          ["a", { href: page }, "the page itself"],
          ".",
        ],
      ];
    }

    // Anything else (`::accordion`, `::tabs`, a slot, a component with
    // nothing to say like `::star-ask`): what is inside it, or nothing.
    return children;
  }

  return convert(nodes);
}
