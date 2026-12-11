import { readFileSync } from "node:fs";
import { defineNuxtModule } from "@nuxt/kit";

type Node = string | [string, Record<string, unknown>, ...Node[]];

// What an integration page can offer, by the anchor of the heading it is
// listed under. The anchor, not the text: a translated page says "Reparaties",
// and still has `repairs` as its anchor.
const FEATURES: Record<string, string> = {
  repairs: "repairs",
  actions: "actions",
  "devices-entities": "entities",
};

// Where the integration links each of its repairs: one page and heading per
// repair, and a test there holds it to every repair Spook has.
const REPAIR_DOCUMENTATION = new URL(
  "../../custom_components/spook/issues/documentation.py",
  import.meta.url,
);

/**
 * Every check Spook has, as `page#anchor`, read from the integration.
 *
 * A heading under Repairs is not a check by itself: the panel page explains
 * its Repairs tab under one, and a helper page explains a check another page
 * owns. Only the heading the integration links a repair to counts.
 */
export function documentedChecks(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/"([a-z0-9-]+#[a-z0-9-]+)"/g)].map((match) => match[1]),
  );
}

function textOf(node: Node): string {
  if (typeof node === "string") {
    return node;
  }

  const [, , ...children] = node;
  return children.map(textOf).join("");
}

// A link to another page of the site, not to a heading on this one or to
// another site.
const isPageLink = (href: unknown): boolean =>
  typeof href === "string" && href.startsWith("/") && !href.startsWith("//");

/**
 * What one page offers, from its parsed body.
 *
 * Walks every heading, also the ones inside a component, in the order they
 * are on the page. `slug` is the page's file name without its number, the
 * way the integration names a page in `checks`.
 *
 * A section offers what it is about when it has an entry below it, or when
 * it points to another page of the site for them. The Home Assistant page
 * does the latter: its actions are too many for one page, and are on pages
 * of their own. Such a section offers, but counts no entries: what it links
 * to are pages, not actions.
 */
export function pageFeatures(nodes: Node[], slug: string, checks: Set<string>) {
  const counts: Record<string, number> = {};
  const offers = new Set<string>();
  const repairs: {
    id: string;
    title: string;
    summary: string;
    check: boolean;
  }[] = [];
  let sections = 0;
  let checksHere = 0;
  let current: string | undefined;

  const visit = (node: Node): void => {
    if (typeof node === "string") {
      return;
    }

    const [tag, props, ...children] = node;
    if (tag === "h2") {
      sections += 1;
      current = FEATURES[props.id as string];
      return;
    }

    if (tag === "h3" && current) {
      counts[current] = (counts[current] ?? 0) + 1;
      offers.add(current);

      if (current === "repairs") {
        const check = checks.has(`${slug}#${props.id}`);
        repairs.push({
          id: props.id as string,
          title: textOf(node).trim(),
          summary: "",
          check,
        });

        if (check) {
          checksHere += 1;
        }
      }
      return;
    }

    if (tag === "a" && current && isPageLink(props.href)) {
      offers.add(current);
    }

    if (tag === "p" && current === "repairs") {
      // What is wrong, in a line or two: the first paragraph of a repair.
      const repair = repairs.at(-1);
      if (repair && !repair.summary) {
        repair.summary = textOf(node).trim();
      }
      return;
    }

    children.forEach(visit);
  };
  nodes.forEach(visit);

  return {
    offers: [...offers],
    counts,
    repairs,
    sections,
    checks: checksHere,
  };
}

/**
 * Note what each page offers, for the integration catalog to filter on.
 *
 * Every integration page has a Repairs, an Actions and a Devices & entities
 * section, also when there is nothing in it ("Spook does not provide any new
 * devices"). A section counts when it has at least one entry below it, or
 * points to the pages that have them.
 *
 * Every repair is kept by name too, with its anchor, what it says is wrong,
 * and whether it is the check the integration links to. The page that lists
 * all of them shows only those, so a check is in there once.
 *
 * Alongside, each page gets how many entries it has per section, and how many
 * sections it has at all. On the reference pages every section is one
 * action, trigger or condition, which is what the home page counts. The home
 * page counts checks too: the repairs on the page the integration links to,
 * so a check explained on two pages still counts once.
 */
export default defineNuxtModule({
  meta: { name: "page-features" },
  setup(_options, nuxt) {
    const checks = documentedChecks(
      readFileSync(REPAIR_DOCUMENTATION, "utf-8"),
    );

    nuxt.hook("content:file:afterParse", ({ content }) => {
      const body = content.body as { type?: string; value?: Node[] };
      if (body?.type !== "minimark" || !body.value) {
        return;
      }

      const slug = String(content.stem ?? "")
        .split("/")
        .at(-1)!
        .replace(/^\d+\./, "");
      const {
        offers,
        counts,
        repairs,
        sections,
        checks: checksHere,
      } = pageFeatures(body.value, slug, checks);

      content.meta = {
        ...(content.meta as object),
        offers,
        counts,
        repairs,
        sections,
        checks: checksHere,
      };
    });
  },
});
