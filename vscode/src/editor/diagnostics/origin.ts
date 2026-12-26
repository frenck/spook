import {
  type Integration,
  type Integrations,
  unknownToHome,
} from "./integrations.ts";
import { redact } from "./redaction.ts";
import { framesOf } from "./traceback.ts";

// A log entry as Home Assistant wrote it, before anything is hidden or cut.
export type WrittenEntry = {
  logger: string;
  messages: string[];
  exception: string;
};

// What an entry says about where it comes from. Only names, so it can be kept
// until the home has said which integrations those are.
export type Clues = {
  // The nearest to the line that broke first, and whether it is a custom one. A
  // sentence of Home Assistant does not say that.
  named: Map<string, boolean | undefined>;
  // It was in a custom integration as well, in a folder that says nothing.
  nameless: boolean;
  libraries: string[];
};

// Which integration an entry comes from: the one where it broke. That says
// nothing about whose fault it is. "Probably" has every one it can be.
export type Origin = {
  certainty: "sure" | "probably" | "unknown";
  integrations: Integration[];
};

const maximumChoices = 8;

// In a path or the name of a module. A folder can have another name than a
// domain, like `homeassistant-sma-sw-main`. Then it says nothing.
const place =
  /(custom_components|homeassistant[/.]components)[/.]([a-z0-9_]{1,64})(?![\w-])/g;

// Home Assistant writes these itself, with the integration in it.
const sentences = [
  /^Error (?:setting up|unloading|migrating) entry .*? for ([a-z0-9_]+)(?::|$)/gm,
  /^(?:Error )?[Ww]hile setting up ([a-z0-9_]+) platform for /gm,
  / with platform ([a-z0-9_]+)\b/g,
  /^Setup failed for (?:custom integration )?'?([a-z0-9_]+)'?:/gm,
  /^Error during setup of component ([a-z0-9_]+)/gm,
  /^([a-z0-9_]+): Error on device update!/gm,
  /by (?:custom )?integration '([a-z0-9_]+)'/g,
];

const library = /site-packages\/([A-Za-z0-9_]+)\//g;

export function cluesIn({ logger, messages, exception }: WrittenEntry): Clues {
  const frames = framesOf(exception);
  const named: Clues["named"] = new Map();
  let nameless = false;
  for (const text of [...[...frames].reverse(), logger, ...messages]) {
    const places = [...text.matchAll(place)]
      // Something that looks like a secret is no domain.
      .filter(([, , domain]) => redact(domain) === domain)
      .reverse();
    const custom = ([, folder]: string[]) => folder.startsWith("custom");
    if (/custom_components[/.]/.test(text) && !places.some(custom))
      nameless = true;
    for (const found of places)
      named.set(found[2], named.get(found[2]) || custom(found));
  }

  for (const message of messages)
    for (const sentence of sentences)
      for (const [, domain] of message.matchAll(sentence))
        if (!named.has(domain) && redact(domain) === domain)
          named.set(domain, undefined);

  const libraries = new Set([logger.split(".")[0]]);
  for (const frame of frames)
    for (const [, name] of frame.matchAll(library)) libraries.add(name);
  return { named, nameless, libraries: [...libraries] };
}

// A custom one in the place of a built-in one, while the home names the other.
function whichOne(manifest: Integration, custom: boolean | undefined) {
  const { domain, name } = manifest;
  return manifest.custom || !custom
    ? manifest
    : { ...unknownToHome(domain), name, replacesBuiltIn: true };
}

// Only a library that a single integration uses points at that integration.
function usersOf(libraries: string[], known: Integrations) {
  const users = new Set<Integration>();
  for (const name of libraries) {
    const uses = [...known.values()].filter((integration) =>
      integration.libraries.includes(name),
    );
    if (uses.length === 1) users.add(uses[0]);
  }
  return [...users];
}

// Nothing when the home did not say what the entry names. A custom copy looks
// like the built-in one until it does.
export function originOf(
  { named, nameless, libraries }: Clues,
  known: Integrations,
): Origin | undefined {
  const answered = [...named].flatMap(([domain, custom]) => {
    const manifest = known.get(domain);
    return manifest ? [whichOne(manifest, custom)] : [];
  });
  const unanswered = answered.length < named.size;
  const found = answered.filter(
    ({ custom, foundation }) => custom || !foundation,
  );
  if (found.length === 1 && !nameless && !unanswered)
    return { certainty: "sure", integrations: found };
  if (found.length) {
    found.sort((a, b) => Number(b.custom) - Number(a.custom));
    return {
      certainty: "probably",
      integrations: found.slice(0, maximumChoices),
    };
  }
  if (unanswered) return;

  const users = nameless ? [] : usersOf(libraries, known);
  return users.length === 1
    ? { certainty: "probably", integrations: users }
    : { certainty: "unknown", integrations: [] };
}
