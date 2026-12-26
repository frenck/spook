import { displayName } from "../../connection/home.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { errorCode, mapping, mappings } from "../../protocol/values.ts";
import { cached } from "../home/cache.ts";
import { domainName } from "../home/domain-names.ts";

type Client = Pick<EditorClient, "request">;

// What the manifest of an integration says, as far as an error needs it.
export type Integration = {
  domain: string;
  name: string;
  custom: boolean;
  // A custom one with the domain of a built-in one is used in its place.
  replacesBuiltIn: boolean;
  // Others are built on it, like sensor, http and automation.
  foundation: boolean;
  // The names its libraries write in the log with.
  libraries: string[];
  version?: string;
  documentation?: string;
  // Anybody can write anything here. Only report-place.ts makes an address of it.
  issueTracker?: string;
};

export type Integrations = ReadonlyMap<string, Integration>;

// A log can name any number of integrations that do not exist.
const maximumQuestions = 20;
// How long the list waits for the answers, in milliseconds.
const patience = 2000;

// The pages about what is built into Home Assistant.
const homePage = /^https:\/\/www\.home-assistant\.io\/[\w./#-]{1,200}$/;

// A version can end up in an address, so it has to look like one.
export function versionText(value: unknown) {
  return typeof value === "string" && /^[\w.+-]{1,40}$/.test(value)
    ? value
    : undefined;
}

function parseManifest(value: unknown): Integration | undefined {
  if (!mapping(value) || typeof value.domain !== "string") return;

  const { domain, documentation, loggers, issue_tracker: issueTracker } = value;
  return {
    domain,
    name: displayName(value.name, domainName(domain)),
    // Without an answer it is not from Home Assistant, so nobody is sent there.
    custom: value.is_built_in !== true,
    replacesBuiltIn: value.overwrites_built_in === true,
    foundation:
      value.integration_type === "entity" ||
      value.integration_type === "system",
    libraries: Array.isArray(loggers)
      ? loggers.filter((name) => typeof name === "string")
      : [],
    version: versionText(value.version),
    documentation:
      typeof documentation === "string" && homePage.test(documentation)
        ? documentation
        : undefined,
    issueTracker: typeof issueTracker === "string" ? issueTracker : undefined,
  };
}

// Without a manifest an integration is not part of Home Assistant.
export function unknownToHome(domain: string): Integration {
  return {
    domain,
    name: domainName(domain),
    custom: true,
    replacesBuiltIn: false,
    foundation: false,
    libraries: [],
  };
}

async function inTime(work: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, patience);
  });
  // The logger still says something, also without an answer.
  await Promise.race([work.catch(() => undefined), late]);
  clearTimeout(timer);
}

function askHome(client: Client) {
  const known = new Map<string, Integration>();
  const questions = new Map<string, () => Promise<void>>();

  const loaded = cached(async () => {
    for (const item of mappings(await client.request("manifest/list"))) {
      const integration = parseManifest(item);
      if (integration) known.set(integration.domain, integration);
    }
  }, Infinity);

  async function ask(domain: string) {
    try {
      const integration = parseManifest(
        await client.request("manifest/get", { integration: domain }),
      );
      // Its libraries are not in use, so they say nothing about an error.
      if (integration?.domain === domain)
        known.set(domain, { ...integration, libraries: [] });
    } catch (error) {
      if (errorCode(error) !== "not_found") throw error;
      known.set(domain, unknownToHome(domain));
    }
  }

  // One that failed to load is not in the list, and is often what broke.
  async function askAbout(domains: string[]) {
    await loaded();
    const missing = [...new Set(domains)]
      .filter((domain) => !known.has(domain))
      .slice(0, maximumQuestions);
    await Promise.allSettled(
      missing.map((domain) => {
        const question =
          questions.get(domain) ?? cached(() => ask(domain), Infinity);
        questions.set(domain, question);
        return question();
      }),
    );
  }

  // Already asks which ones are loaded, while the log is still on its way.
  void loaded().catch(() => undefined);
  return async (domains: string[]): Promise<Integrations | undefined> => {
    await inTime(askAbout(domains));
    return known.size ? known : undefined;
  };
}

const homes = new WeakMap<Client, ReturnType<typeof askHome>>();

// The integrations this home has loaded, and the others that its log names. One
// that is not in there has no answer yet: the next time asks again. What is
// answered is remembered for as long as the connection lasts. An integration
// changes with a restart of Home Assistant, and that ends it.
export function integrationsOf(client: Client) {
  let ask = homes.get(client);
  if (!ask) {
    ask = askHome(client);
    homes.set(client, ask);
  }
  return ask;
}
