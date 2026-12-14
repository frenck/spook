import type { RepairsIssue } from "@spook/shared/repairs";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import {
  enableAutoUnmount,
  flushPromises,
  type DOMWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  check,
  happiness,
  homeAssistant,
  issue,
  mountPanel,
  problemsAnswer,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

// Every panel goes before the next test, before the page is cleared: one
// left running keeps drawing the toasts of the tests after it.
enableAutoUnmount(afterEach);

/** The flat list, the most urgent first. */
const URGENT = "/repairs?view=urgent";

/** Opens the ignored ones, which wait folded away. */
const showIgnored = async (wrapper: {
  find: (selector: string) => { trigger(event: string): Promise<void> };
}) => {
  await wrapper.find("[data-ignored-toggle]").trigger("click");
  await flushPromises();
};

const titles = (
  wrapper: { findAll: (selector: string) => { text(): string }[] },
  selector: string,
) => wrapper.findAll(`${selector} [data-title]`).map((title) => title.text());

describe("the repairs", () => {
  it("lists Spook's open issues, worst first, with their titles", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "warning", translation_key: "a_warning" }),
      issue({
        issue_id: "error",
        severity: "error",
        translation_key: "an_error",
      }),
      issue({ issue_id: "hue", domain: "hue", translation_key: "not_ours" }),
      issue({ issue_id: "user_1", translation_key: "user_issue" }),
    ]);

    const { wrapper } = await mountPanel(hass, URGENT);

    expect(titles(wrapper, "")).toEqual([
      '<component.spook.issues.an_error.title {"automation":"Lights"}>',
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
    ]);
  });

  it("says how old an issue is", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = homeAssistant([issue()]);

    const { wrapper } = await mountPanel(hass, URGENT);

    expect(wrapper.find("[data-issue] time").text()).toBe("3 days ago");
  });

  it("ignores an issue, and lists it as ignored", async () => {
    const { hass, callWS } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, URGENT);

    const ignore = wrapper
      .findAll("[data-issue] button")
      .find((button) => button.text().includes("repairs.ignore"));
    await ignore!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: true,
    });
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
    expect(wrapper.findAll("[data-ignored] [data-issue]")).toHaveLength(0);
    await showIgnored(wrapper);
    expect(wrapper.findAll("[data-ignored] [data-issue]")).toHaveLength(1);
  });

  it("takes an ignore back", async () => {
    const { hass, callWS } = homeAssistant([
      issue({ ignored: true, dismissed_version: "2026.12.0" }),
    ]);
    const { wrapper } = await mountPanel(hass, URGENT);
    await showIgnored(wrapper);

    const undo = wrapper
      .findAll("[data-ignored] [data-issue] button")
      .find((button) => button.text().includes("repairs.undo"));
    await undo!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: false,
    });
    expect(wrapper.find("[data-ignored]").exists()).toBe(false);
    expect(wrapper.findAll("[data-issue]")).toHaveLength(1);
  });

  it("goes to Home Assistant's own Repairs when the dialog does not open", async () => {
    const navigate = vi.fn();
    const parent = Object.assign(new EventTarget(), {
      location: { href: "http://home/spook/repairs/findings" },
      customPanel: { navigate },
    }) as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    const { hass } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, URGENT);

    const fix = wrapper.find('[data-issue] a[href^="/config/repairs"]');
    await fix.trigger("click");
    await flushPromises();

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/config/repairs?historyBack=1",
    );
    vi.restoreAllMocks();
  });

  it("shows the ghost asleep when nothing is open", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, URGENT);

    expect(
      wrapper.find("[data-empty] svg.spook-ghost").attributes("data-mood"),
    ).toBe("asleep");
    expect(wrapper.find("[data-empty-title]").text()).toBe(
      "<component.spook.config_panel.repairs.empty.title>",
    );
  });

  it("stops following the issues when it goes", async () => {
    const { hass, fireIssueRegistryUpdated, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, URGENT);
    const calls = callWS.mock.calls.length;

    wrapper.unmount();
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(callWS.mock.calls.length).toBe(calls);
  });
});

describe("keeping what an issue is about out", () => {
  const AUTOMATION_ISSUE = issue().issue_id;

  const mount = (hass: Parameters<typeof mountPanel>[0]) =>
    mountPanel(hass, URGENT);

  const withOwner = (
    owner: SpookIssueOwner = { kind: "entity", thing_id: "automation.lights" },
  ) => {
    const home = homeAssistant([issue()]);
    home.state.owners = { [AUTOMATION_ISSUE]: owner };
    return home;
  };

  const keepOutButton = (wrapper: {
    find: (selector: string) => {
      exists(): boolean;
      text(): string;
      trigger(event: string): Promise<void>;
      find: (selector: string) => { text(): string; classes(): string[] };
    };
  }) => wrapper.find("[data-issue] [data-keep-this-out]");

  it("offers to keep the thing out, by the name it has", async () => {
    const { hass } = withOwner();
    hass.states = {
      "automation.lights": {
        entity_id: "automation.lights",
        state: "on",
        attributes: { friendly_name: "Hallway lights" },
        last_changed: "",
        last_updated: "",
      },
    };

    const { wrapper } = await mount(hass);

    const owner = keepOutButton(wrapper).find("[data-owner]");
    expect(owner.text()).toBe("Hallway lights");
    expect(owner.classes()).not.toContain("font-mono");
  });

  it("goes by the ID, in mono, for a thing without a name", async () => {
    const { hass } = withOwner({ kind: "entity", thing_id: "alert.door" });

    const { wrapper } = await mount(hass);

    const owner = keepOutButton(wrapper).find("[data-owner]");
    expect(owner.text()).toBe("alert.door");
    expect(owner.classes()).toContain("font-mono");
  });

  it("calls the files straight in www what they are", async () => {
    const { hass } = withOwner({ kind: "www_folder", thing_id: "." });

    const { wrapper } = await mount(hass);

    expect(keepOutButton(wrapper).find("[data-owner]").text()).toBe(
      "<component.spook.config_panel.repairs.www_root>",
    );
  });

  it("names a config entry by its title", async () => {
    const { hass, state } = withOwner({
      kind: "config_entry",
      thing_id: "01JGHOST",
    });
    state.configEntries = [
      { entry_id: "01JGHOST", domain: "template", title: "Spooky sensor" },
    ];

    const { wrapper } = await mount(hass);

    expect(keepOutButton(wrapper).find("[data-owner]").text()).toBe(
      "Spooky sensor",
    );
  });

  it("offers nothing for an issue with nothing to keep out", async () => {
    const { hass } = homeAssistant([issue()]);

    const { wrapper } = await mount(hass);

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);
  });

  it("offers nothing while Spook cannot say", async () => {
    const { hass, state } = withOwner();
    state.refuseOwners = { code: "not_set_up", message: "Not yet" };

    const { wrapper } = await mount(hass);

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);
  });

  it("keeps the one thing out, and waits for the issue to go", async () => {
    const { hass, callWS, state, fireIssueRegistryUpdated } = withOwner();
    const { wrapper } = await mount(hass);

    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/add",
      kind: "entity",
      thing_id: "automation.lights",
    });
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);

    // Spook looked again: the issue went.
    state.issues = [];
    state.owners = {};
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find("[data-issue]").exists()).toBe(false);
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
  });

  it("takes it back before the issue went", async () => {
    const { hass, callWS } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/remove",
      kind: "entity",
      thing_id: "automation.lights",
    });
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("keeps what it kept out when Spook cannot say for a moment", async () => {
    const { hass, state, fireIssueRegistryUpdated } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    // The issue is still up, and this time asking what it is about fails.
    state.refuseOwners = { code: "unknown_error", message: "Not now" };
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);
    expect(wrapper.find("[data-issue] [data-let-back-in]").exists()).toBe(true);
  });

  const removesOf = (callWS: { mock: { calls: unknown[][] } }) =>
    callWS.mock.calls.filter(
      ([message]) =>
        (message as { type: string }).type === "spook/exclusions/remove",
    );

  it("lets two changes to one thing land in turn, also from the toast", async () => {
    const { hass, callWS, holdChanges } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    // The toast shows a moment later, in its own corner of the page.
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    // The undo from the toast is on its way, and does not arrive yet.
    const release = holdChanges();
    toastUndo.click();
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    // The one from the row waits for it, instead of running beside it.
    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    release();
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(2);
  });

  it("lets an undo from the toast reach the page that came after it", async () => {
    const { hass } = withOwner();
    const first = await mount(hass);
    await keepOutButton(first.wrapper).trigger("click");
    await flushPromises();
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    // Off to another page and back: a new Repairs page, the toast stays.
    first.wrapper.unmount();
    const { wrapper } = await mount(hass);
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);

    toastUndo.click();
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("lets the Exclusions page hear about an undo from the toast", async () => {
    const { hass } = withOwner();
    const { wrapper, router } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    await router.push("/exclusions");
    await flushPromises();
    const thing = '[data-thing="automation.lights"]';
    expect(wrapper.find(thing).exists()).toBe(true);

    toastUndo.click();
    await flushPromises();

    await vi.waitFor(() => expect(wrapper.find(thing).exists()).toBe(false));
  });

  it("forgets what was kept out once it is off the list elsewhere", async () => {
    const { hass, state } = withOwner();
    const first = await mount(hass);
    await keepOutButton(first.wrapper).trigger("click");
    await flushPromises();
    expect(state.exclusions.excluded.entities).toContain("automation.lights");

    // Off to the Exclusions page, where it comes off the list again.
    first.wrapper.unmount();
    state.exclusions.excluded.entities = [];

    // Back on Repairs, with the issue still up: it can be kept out again.
    const { wrapper } = await mount(hass);
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("does not let one thing wait for another", async () => {
    const lights = issue();
    const door = issue({ issue_id: "door", translation_key: "door" });
    const { hass, state, callWS, holdChanges } = homeAssistant([lights, door]);
    state.owners = {
      [lights.issue_id]: { kind: "entity", thing_id: "automation.lights" },
      [door.issue_id]: { kind: "entity", thing_id: "automation.door" },
    };
    const { wrapper } = await mount(hass);
    const buttons = () => wrapper.findAll("[data-issue] [data-keep-this-out]");
    await buttons()[0]!.trigger("click");
    await flushPromises();

    // The door is on its way, and does not arrive yet.
    const release = holdChanges();
    await buttons()[0]!.trigger("click");
    await flushPromises();

    // Taking the lights back goes straight away all the same.
    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    release();
    await flushPromises();
  });

  it("says so when Home Assistant does not take it", async () => {
    const { hass, state } = withOwner();
    state.refuseChange = { code: "unknown_error", message: "No" };
    const { wrapper } = await mount(hass);

    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(document.body.textContent).toContain("repairs.failed");
  });
});

describe("the issues of one rule", () => {
  const ISSUES = [
    issue({ issue_id: "a_warning_one", translation_key: "a_warning" }),
    issue({
      issue_id: "another_warning_two",
      translation_key: "another_warning",
    }),
    issue({
      issue_id: "a_warning_three",
      translation_key: "a_warning",
      ignored: true,
      dismissed_version: "2026.12.0",
    }),
    issue({
      issue_id: "another_warning_four",
      translation_key: "another_warning",
      ignored: true,
      dismissed_version: "2026.12.0",
    }),
  ];

  it("shows only what that rule found, open and ignored", async () => {
    const { hass } = homeAssistant(ISSUES);

    const { wrapper } = await mountPanel(hass, `${URGENT}&rule=a_warning`);
    await showIgnored(wrapper);

    expect(titles(wrapper, "")).toEqual([
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
    ]);
    expect(wrapper.find("[data-only-rule]").text()).toContain(
      '<component.spook.config_panel.rule_filter.only {"name":"<component.spook.config_panel.rules.a_warning.name>"}>',
    );
  });

  it("knows a finding by its rule, also when it is worded differently", async () => {
    const { hass } = homeAssistant([
      ...ISSUES,
      issue({ issue_id: "a_warning_yaml", translation_key: "a_warning_yaml" }),
    ]);

    const { wrapper } = await mountPanel(hass, `${URGENT}&rule=a_warning`);
    await showIgnored(wrapper);

    expect(titles(wrapper, "")).toContain(
      '<component.spook.issues.a_warning_yaml.title {"automation":"Lights"}>',
    );
    expect(titles(wrapper, "")).toHaveLength(3);
  });

  it("leads back to every repair", async () => {
    const { hass } = homeAssistant(ISSUES);
    const { wrapper, router } = await mountPanel(
      hass,
      `${URGENT}&rule=a_warning`,
    );
    await showIgnored(wrapper);

    await wrapper.find("[data-only-rule-clear]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe(
      "/repairs/findings?view=urgent",
    );
    expect(wrapper.find("[data-only-rule]").exists()).toBe(false);
    expect(titles(wrapper, "")).toHaveLength(4);
  });
});

describe("Show in X-ray", () => {
  const KEY = `spook.${issue().issue_id}`;

  /** Problems says the issue sits in the hallway. */
  const placed = (issues = [issue()]) => {
    const fake = homeAssistant(issues);
    fake.state.xrayProblems = problemsAnswer({
      repairs: {
        [KEY]: {
          domain: "spook",
          issue_id: issue().issue_id,
          spook: true,
          issue_domain: "automation",
          severity: "warning",
          translation_key: null,
          placeholders: {},
          created: "2026-11-25T08:00:00+00:00",
          placed_by: "named",
          owner: { kind: "entity", id: "group.hall" },
          names: [],
          gone: [],
          gone_kinds: {},
          devices: [],
          areas: ["hallway"],
          floors: [],
          link: "/config/repairs",
        },
      },
    });
    return fake;
  };
  const problemAsks = (fake: ReturnType<typeof homeAssistant>) =>
    fake.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/problems",
    );

  it("leads a repair X-ray has a page for there, as a link, asking Problems once", async () => {
    const fake = placed();
    const { wrapper } = await mountPanel(fake.hass, URGENT);

    const link = wrapper.find("[data-show-in-xray]");
    expect(link.element.tagName).toBe("A");
    expect(link.attributes("href")).toContain(
      `/xray/area/hallway?lens=problems&repair=${KEY}`,
    );
    expect(problemAsks(fake)).toEqual([[{ type: "spook/xray/problems" }]]);
  });

  it("carries Most urgent into X-ray, and back to it", async () => {
    const fake = placed();
    const { wrapper, router } = await mountPanel(fake.hass, URGENT);

    const link = wrapper.find("[data-show-in-xray]").attributes("href")!;
    expect(link).toContain(`repair=${KEY}&repair_view=urgent`);

    await router.push(link);
    await flushPromises();
    const back = await vi.waitFor(() => {
      const found = wrapper.find("[data-xray-from-repair-back]");
      expect(found.exists()).toBe(true);
      return found;
    });
    expect(back.attributes("href")).toContain(
      `/repairs/findings?view=urgent&repair=${KEY}`,
    );

    await back.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      view: "urgent",
      repair: KEY,
    });
    expect(wrapper.findAll("[data-issue][data-came-back]")).toHaveLength(1);
  });

  it("leaves By thing out of the address into X-ray", async () => {
    const fake = placed();
    const { wrapper } = await mountPanel(fake.hass, "/repairs");

    expect(
      wrapper.find("[data-show-in-xray]").attributes("href"),
    ).not.toContain("repair_view");
  });

  it("offers nothing for a repair X-ray has no page for", async () => {
    const fake = placed();
    fake.state.xrayProblems = problemsAnswer();
    const { wrapper } = await mountPanel(fake.hass, URGENT);

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(wrapper.find("[data-show-in-xray]").exists()).toBe(false);
  });

  it("says when it could not read where X-ray leads, keeps the repairs, and tries again", async () => {
    const fake = placed();
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(fake.hass, URGENT);

    const failed = wrapper.find("[data-xray-paths-problem]");
    expect(failed.text()).toContain("xray.from_repair.paths_failed");
    expect(wrapper.find("[data-issue]").exists()).toBe(true);

    fake.state.refuseXrayProblems = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-xray-paths-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-show-in-xray]").exists()).toBe(true);
  });

  it("asks Problems nothing without an open repair", async () => {
    const fake = placed([]);
    await mountPanel(fake.hass, URGENT);

    expect(problemAsks(fake)).toHaveLength(0);
  });

  it("marks the row it came back to from X-ray", async () => {
    const fake = placed([
      issue(),
      issue({ issue_id: "other", translation_key: "other" }),
    ]);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/repairs/findings?view=urgent&repair=${KEY}`,
    );

    const marked = wrapper.findAll("[data-issue][data-came-back]");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.find("[data-show-in-xray]").exists()).toBe(true);
  });

  it("brings the row into view again when the address comes back to it", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const fake = placed();
    const { router } = await mountPanel(
      fake.hass,
      "/repairs/findings?view=urgent",
    );
    expect(scrolled).not.toHaveBeenCalled();

    await router.push(`/repairs/findings?view=urgent&repair=${KEY}`);
    await flushPromises();

    expect(scrolled).toHaveBeenCalledTimes(1);
  });
});

describe("the findings by thing", () => {
  const ENTITIES = "automation_unknown_entity_references";
  const HALL: SpookIssueOwner = { kind: "entity", thing_id: "automation.hall" };
  const DOOR: SpookIssueOwner = { kind: "entity", thing_id: "automation.door" };

  const finding = (id: string, overrides: Partial<RepairsIssue> = {}) =>
    issue({ issue_id: `${ENTITIES}_${id}`, translation_key: id, ...overrides });
  const ONE = finding("one");
  const TWO = finding("two");
  const THREE = finding("three");
  const LOOSE = finding("loose");

  /** Two findings about the hall, one about the door, one about no thing. */
  const house = (issues = [ONE, TWO, THREE, LOOSE]) => {
    // Copies: ignoring one changes it in the fake.
    const fake = homeAssistant(issues.map((found) => ({ ...found })));
    fake.state.owners = {
      [ONE.issue_id]: HALL,
      [TWO.issue_id]: HALL,
      [THREE.issue_id]: DOOR,
    };
    fake.hass.states = {
      "automation.hall": {
        entity_id: "automation.hall",
        state: "on",
        attributes: { friendly_name: "Hallway lights" },
        last_changed: "",
        last_updated: "",
      },
    };
    return fake;
  };

  /** The group of a thing, or across the home without one. */
  const groupOf = (
    wrapper: { find(selector: string): DOMWrapper<Element> },
    owner?: SpookIssueOwner,
  ) =>
    wrapper.find(
      `[data-group-key="${owner ? `${owner.kind}|${owner.thing_id}` : ""}"]`,
    );

  /** Opens a menu and picks what says this. */
  const choose = async (
    menu: { trigger(event: string): Promise<void> },
    label: string,
  ) => {
    await menu.trigger("click");
    await flushPromises();
    const item = [...document.querySelectorAll("[role=menuitem]")].find(
      (found) => found.textContent?.includes(label),
    ) as HTMLElement | undefined;
    expect(item).toBeDefined();
    item!.click();
    await flushPromises();
  };

  const toastUndo = () =>
    vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            !candidate.hasAttribute("data-undo") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

  const ignoresOf = (callWS: { mock: { calls: unknown[][] } }) =>
    callWS.mock.calls
      .map(
        ([message]) =>
          message as { type: string; issue_id?: string; ignore?: boolean },
      )
      .filter((message) => message.type === "repairs/ignore_issue")
      .map((message) => [message.issue_id, message.ignore]);

  it("groups the findings by what they are about, the rest across the home", async () => {
    const { hass } = house();

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(
      wrapper.findAll("[data-group-name]").map((name) => name.text()),
    ).toEqual([
      "Hallway lights",
      "automation.door",
      "<component.spook.config_panel.repairs.across_home>",
    ]);
    const hall = groupOf(wrapper, HALL);
    expect(hall.find("[data-group-detail]").text()).toBe("automation.hall");
    expect(hall.find("[data-group-meta]").text()).toContain(
      '<component.spook.config_panel.repairs.findings_count {"count":2}>',
    );
    expect(groupOf(wrapper, DOOR).find("[data-group-detail]").exists()).toBe(
      false,
    );
    expect(wrapper.find("[data-issue]").exists()).toBe(false);
  });

  it("says how many findings and things there are, without a colour for warnings", async () => {
    const { hass } = house();

    const { wrapper } = await mountPanel(hass, "/repairs");

    const header = wrapper.find("[data-findings-head]");
    expect(header.text()).toContain(
      '<component.spook.config_panel.repairs.summary.findings {"count":4}> · <component.spook.config_panel.repairs.summary.things {"count":2}>',
    );
    expect(wrapper.find("[data-needs-you-soon]").exists()).toBe(false);
    // Untidy, nothing urgent: uneasy, not spooked.
    expect(
      wrapper.find("[data-findings-ghost] svg").attributes("data-mood"),
    ).toBe("uneasy");
    expect(wrapper.find("[data-group-severity]").exists()).toBe(false);
    expect(wrapper.find("[data-line-urgent]").exists()).toBe(false);
  });

  it("folds a thing with more findings away, and opens it", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    const hall = groupOf(wrapper, HALL);
    expect(hall.findAll("[data-line]")).toHaveLength(0);
    // One finding is one row: the thing, and what is wrong with it.
    const door = groupOf(wrapper, DOOR);
    expect(door.findAll("[data-line]")).toHaveLength(0);
    expect(door.find("[data-group-meta]").exists()).toBe(false);
    expect(door.find("[data-title]").text()).toBe(
      '<component.spook.issues.three.title {"automation":"Lights"}>',
    );
    expect(groupOf(wrapper).find("[data-title]").text()).toContain(
      "issues.loose.title",
    );

    await hall.find("[data-group-toggle]").trigger("click");

    expect(
      groupOf(wrapper, HALL)
        .findAll("[data-line] [data-title]")
        .map((title) => title.text()),
    ).toEqual([
      '<component.spook.issues.one.title {"automation":"Lights"}>',
      '<component.spook.issues.two.title {"automation":"Lights"}>',
    ]);
  });

  it("opens a thing with an error right away, and says it needs you soon", async () => {
    const { hass } = house([ONE, finding("two", { severity: "error" }), THREE]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    const hall = groupOf(wrapper, HALL);
    expect(hall.findAll("[data-line]")).toHaveLength(2);
    expect(hall.find("[data-group-severity]").text()).toContain(
      "severity.error",
    );
    expect(hall.findAll("[data-line-urgent]")).toHaveLength(1);
    expect(groupOf(wrapper, DOOR).find("[data-group-severity]").exists()).toBe(
      false,
    );
    expect(wrapper.find("[data-needs-you-soon]").text()).toContain(
      '<component.spook.config_panel.repairs.needs_you_soon {"count":1}>',
    );
    expect(
      wrapper.find("[data-findings-ghost] svg").attributes("data-mood"),
    ).toBe("spooked");
  });

  it("opens and marks the finding it came back to from X-ray", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const { hass } = house();

    const { wrapper } = await mountPanel(
      hass,
      `/repairs/findings?repair=spook.${TWO.issue_id}`,
    );

    const marked = groupOf(wrapper, HALL).findAll(
      "[data-line][data-came-back]",
    );
    expect(marked).toHaveLength(1);
    expect(marked[0]!.text()).toContain("issues.two.title");
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it("opens the thing again on Back to another of its findings, folded in between", async () => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const { hass } = house();

    const { wrapper, router } = await mountPanel(
      hass,
      `/repairs/findings?repair=spook.${ONE.issue_id}`,
    );
    await groupOf(wrapper, HALL).find("[data-group-toggle]").trigger("click");
    expect(groupOf(wrapper, HALL).findAll("[data-line]")).toHaveLength(0);

    await router.push(`/repairs/findings?repair=spook.${TWO.issue_id}`);
    await flushPromises();

    const marked = groupOf(wrapper, HALL).findAll(
      "[data-line][data-came-back]",
    );
    expect(marked).toHaveLength(1);
    expect(marked[0]!.text()).toContain("issues.two.title");
  });

  it("leads a thing to X-ray, by the first of its findings X-ray has a page for", async () => {
    const fake = house();
    fake.state.xrayProblems = problemsAnswer({
      repairs: {
        [`spook.${TWO.issue_id}`]: {
          domain: "spook",
          issue_id: TWO.issue_id,
          spook: true,
          issue_domain: "automation",
          severity: "warning",
          translation_key: null,
          placeholders: {},
          created: "2026-11-25T08:00:00+00:00",
          placed_by: "named",
          owner: { kind: "entity", id: "automation.hall" },
          names: [],
          gone: [],
          gone_kinds: {},
          devices: [],
          areas: [],
          floors: [],
          link: "/config/repairs",
        },
      },
    });

    const { wrapper } = await mountPanel(fake.hass, "/repairs");

    expect(groupOf(wrapper, HALL).find("[data-show-in-xray]").exists()).toBe(
      true,
    );
    expect(wrapper.findAll("[data-show-in-xray]")).toHaveLength(1);
    const xray = wrapper.find("[data-show-in-xray]");
    expect(xray.text()).toBe("");
    expect(xray.attributes("aria-label")).toBe(
      "<component.spook.config_panel.repairs.show_in_xray>",
    );
    expect(wrapper.find("[data-show-in-xray]").attributes("href")).toContain(
      `/xray/place/automation.hall?repair=spook.${TWO.issue_id}`,
    );
  });

  it("skips a thing from its menu, and takes that back", async () => {
    const { hass, callWS } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await choose(
      groupOf(wrapper, HALL).find("[data-group-menu]"),
      "repairs.keep_out",
    );

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/add",
      kind: "entity",
      thing_id: "automation.hall",
    });
    expect(groupOf(wrapper, HALL).find("[data-kept-out]").exists()).toBe(true);
    expect(groupOf(wrapper, DOOR).find("[data-kept-out]").exists()).toBe(false);
    expect(document.body.textContent).toContain(
      '<component.spook.config_panel.repairs.kept_out_toast {"name":"Hallway lights"}>',
    );

    await groupOf(wrapper, HALL).find("[data-let-back-in]").trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/remove",
      kind: "entity",
      thing_id: "automation.hall",
    });
    expect(groupOf(wrapper, HALL).find("[data-kept-out]").exists()).toBe(false);
  });

  it("ignores everything about a thing at once, and takes it all back", async () => {
    const { hass, callWS } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await choose(
      groupOf(wrapper, HALL).find("[data-group-menu]"),
      "repairs.ignore_all",
    );

    expect(ignoresOf(callWS)).toEqual([
      [ONE.issue_id, true],
      [TWO.issue_id, true],
    ]);
    expect(groupOf(wrapper, HALL).exists()).toBe(false);
    expect(document.body.textContent).toContain(
      '<component.spook.config_panel.repairs.ignored_all_toast {"count":2}>',
    );

    (await toastUndo()).click();
    await flushPromises();

    expect(ignoresOf(callWS).slice(2)).toEqual([
      [ONE.issue_id, false],
      [TWO.issue_id, false],
    ]);
    expect(groupOf(wrapper, HALL).exists()).toBe(true);
  });

  it("ignores one finding from its own menu", async () => {
    const { hass, callWS } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await choose(
      groupOf(wrapper, DOOR).find("[data-group-menu]"),
      "repairs.ignore",
    );

    expect(ignoresOf(callWS)).toEqual([[THREE.issue_id, true]]);
    expect(groupOf(wrapper, DOOR).exists()).toBe(false);
  });

  it("offers everything for a thing with one finding in one menu", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await groupOf(wrapper, DOOR).find("[data-group-menu]").trigger("click");
    await flushPromises();

    expect(
      [...document.querySelectorAll("[role=menuitem]")].map(
        (item) => item.textContent,
      ),
    ).toEqual([
      "<component.spook.config_panel.repairs.ignore>",
      "<component.spook.config_panel.repairs.learn_more>",
      '<component.spook.config_panel.repairs.keep_out {"name":"automation.door"}>',
    ]);
  });

  it("keeps how old a finding is out of sight, in its title", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    const door = groupOf(wrapper, DOOR);
    expect(door.attributes("title")).toBe("3 days ago");
    expect(door.find("time").classes()).toContain("sr-only");
  });

  it("offers everything for a thing with one finding in one menu", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await groupOf(wrapper, DOOR).find("[data-group-menu]").trigger("click");
    await flushPromises();

    expect(
      [...document.querySelectorAll("[role=menuitem]")].map(
        (item) => item.textContent,
      ),
    ).toEqual([
      "<component.spook.config_panel.repairs.ignore>",
      "<component.spook.config_panel.repairs.learn_more>",
      '<component.spook.config_panel.repairs.keep_out {"name":"automation.door"}>',
    ]);
  });

  it("keeps how old a finding is out of sight, in its title", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    const door = groupOf(wrapper, DOOR);
    expect(door.attributes("title")).toBe("3 days ago");
    expect(door.find("time").classes()).toContain("sr-only");
  });

  it("goes to Home Assistant's own Repairs when the dialog does not open", async () => {
    const navigate = vi.fn();
    const parent = Object.assign(new EventTarget(), {
      location: { href: "http://home/spook/repairs/findings" },
      customPanel: { navigate },
    }) as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await groupOf(wrapper, DOOR).find("[data-fix]").trigger("click");
    await flushPromises();

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/config/repairs?historyBack=1",
    );
  });

  it("opens a folded thing once one of its findings turns urgent", async () => {
    const { hass, state, fireIssueRegistryUpdated } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");
    expect(groupOf(wrapper, HALL).findAll("[data-line]")).toHaveLength(0);

    state.issues = [ONE, finding("two", { severity: "error" }), THREE];
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(groupOf(wrapper, HALL).findAll("[data-line]")).toHaveLength(2);
  });

  it("leaves a thing closed that somebody folded, while it stays urgent", async () => {
    const { hass, state, fireIssueRegistryUpdated } = house([
      ONE,
      finding("two", { severity: "error" }),
      THREE,
    ]);
    const { wrapper } = await mountPanel(hass, "/repairs");
    await groupOf(wrapper, HALL).find("[data-group-toggle]").trigger("click");
    expect(groupOf(wrapper, HALL).findAll("[data-line]")).toHaveLength(0);

    state.issues = [
      ONE,
      finding("two", { severity: "error" }),
      finding("four", { severity: "critical" }),
      THREE,
    ];
    state.owners = { ...state.owners, [finding("four").issue_id]: HALL };
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(groupOf(wrapper, HALL).find("[data-group-meta]").text()).toContain(
      '{"count":3}',
    );
    expect(groupOf(wrapper, HALL).findAll("[data-line]")).toHaveLength(0);
  });

  it("says how bad an urgent finding is, also without seeing the colour", async () => {
    const { hass } = house([ONE, finding("two", { severity: "critical" })]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const lines = groupOf(wrapper, HALL).findAll("[data-line]");
    expect(lines[0]!.find("[data-line-severity]").text()).toBe(
      "<component.spook.config_panel.severity.critical>",
    );
    expect(lines[0]!.find("[data-line-severity]").classes()).toContain(
      "sr-only",
    );
    expect(lines[1]!.find("[data-line-severity]").exists()).toBe(false);
  });

  it("offers the undo for what it could ignore, when not all of it went", async () => {
    const { hass, state, callWS } = house();
    state.refuseIgnoreOf = [TWO.issue_id];
    const { wrapper } = await mountPanel(hass, "/repairs");

    await choose(
      groupOf(wrapper, HALL).find("[data-group-menu]"),
      "repairs.ignore_all",
    );

    expect(document.body.textContent).toContain("repairs.failed");
    expect(document.body.textContent).toContain(
      '<component.spook.config_panel.repairs.ignored_all_toast {"count":1}>',
    );

    (await toastUndo()).click();
    await flushPromises();

    expect(ignoresOf(callWS).slice(2)).toEqual([[ONE.issue_id, false]]);
  });

  describe("with Spook's happiness by thing", () => {
    const HOME = happiness({
      [ENTITIES]: check({
        lens: "configuration",
        spook_rule: true,
        state: "failed",
        credit: 0,
        gain: 3,
      }),
    });
    const THINGS = [
      {
        kind: "entity",
        thing_id: "automation.door",
        checks: [
          {
            check: ENTITIES,
            issue_ids: [THREE.issue_id],
            things: 1,
            findings: [
              {
                finding: "light.porch",
                renamed_to: "light.front_porch",
                renamed_at: "2026-11-20T08:00:00+00:00",
                removed_at: null,
              },
            ],
          },
        ],
      },
    ];

    it("says what putting a thing right adds, and why a finding broke", async () => {
      const fake = house();
      fake.state.happiness = HOME;
      fake.state.things = THINGS;

      const { wrapper } = await mountPanel(fake.hass, "/repairs");

      const door = groupOf(wrapper, DOOR);
      expect(door.find("[data-group-gain]").text()).toContain(
        '<component.spook.config_panel.happiness.cheer.gain {"gain":3}>',
      );
      expect(door.find("[data-finding-name]").text()).toBe("light.porch");
      expect(door.find("[data-why]").text()).toContain(
        "happiness.things.renamed",
      );
      expect(groupOf(wrapper, HALL).find("[data-group-gain]").exists()).toBe(
        false,
      );
      // The thing that adds most goes first among things as bad.
      expect(
        wrapper.findAll("[data-group-name]").map((name) => name.text())[0],
      ).toBe("automation.door");
    });

    it("shows the findings all the same when it cannot say", async () => {
      const fake = house();
      fake.state.happiness = HOME;
      fake.state.things = THINGS;
      fake.state.refuseThings = { code: "unknown_error", message: "Nope" };

      const { wrapper } = await mountPanel(fake.hass, "/repairs");

      expect(wrapper.findAll("[data-group]")).toHaveLength(3);
      expect(wrapper.find("[data-group-gain]").exists()).toBe(false);
      expect(wrapper.find("[data-why]").exists()).toBe(false);
    });
  });

  it("says the findings were there before Spook came, while its welcome is up", async () => {
    const welcome = issue({
      issue_id: "welcome",
      translation_key: "welcome",
    });
    const { hass, state, fireIssueRegistryUpdated } = house([
      ONE,
      THREE,
      welcome,
    ]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(wrapper.find("[data-welcome]").text()).toContain("repairs.welcome");
    expect(wrapper.findAll("[data-group]")).toHaveLength(2);

    state.issues = [ONE, THREE];
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find("[data-welcome]").exists()).toBe(false);
  });

  it("shows only one rule's findings, in both views", async () => {
    const { hass } = house([
      ONE,
      issue({ issue_id: "other_rule_three", translation_key: "three" }),
    ]);
    const { wrapper, router } = await mountPanel(
      hass,
      `/repairs?rule=${ENTITIES}`,
    );

    expect(wrapper.findAll("[data-group]")).toHaveLength(1);
    expect(groupOf(wrapper, HALL).exists()).toBe(true);

    await router.push(`/repairs/findings?view=urgent&rule=${ENTITIES}`);
    await flushPromises();

    expect(wrapper.findAll("[data-issue]")).toHaveLength(1);
    expect(wrapper.find("[data-only-rule-clear]").attributes("href")).toContain(
      "/repairs/findings?view=urgent",
    );
  });

  it("keeps the view in the address, and follows Back", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(hass, "/repairs/findings");

    const urgentTab = wrapper
      .findAll("[data-view] button")
      .find((button) => button.text().includes("repairs.view.urgent"));
    await urgentTab!.trigger("mousedown", { button: 0 });
    await urgentTab!.trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query.view).toBe("urgent");
    expect(wrapper.findAll("[data-issue]")).toHaveLength(4);
    expect(wrapper.find("[data-group]").exists()).toBe(false);

    router.back();
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query.view).toBeUndefined(),
    );
    await flushPromises();

    expect(wrapper.findAll("[data-group]")).toHaveLength(3);
    expect(wrapper.find("[data-issue]").exists()).toBe(false);
  });

  it("offers By room between By thing and Most urgent, in the address", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(hass, "/repairs/findings");

    const tabs = wrapper.findAll("[data-view] button");
    expect(
      tabs.map((tab) => tab.text().match(/repairs\.view\.(\w+)/)?.[1]),
    ).toEqual(["thing", "room", "urgent"]);

    await tabs[1]!.trigger("mousedown", { button: 0 });
    await tabs[1]!.trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query.view).toBe("room");
    expect(wrapper.find("[data-findings-by-room]").exists()).toBe(true);
    expect(wrapper.find("[data-group]").exists()).toBe(false);

    router.back();
    await vi.waitFor(() =>
      expect(router.currentRoute.value.query.view).toBeUndefined(),
    );
    await flushPromises();

    expect(wrapper.find("[data-findings-by-room]").exists()).toBe(false);
    expect(wrapper.findAll("[data-group]")).toHaveLength(3);
  });

  it("groups the ignored ones the same way, folded away, with Undo", async () => {
    const ignored = { ignored: true, dismissed_version: "2026.12.0" };
    const { hass, callWS } = house([
      finding("one", ignored),
      finding("two", ignored),
      THREE,
    ]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const card = wrapper.find("[data-ignored]");
    expect(card.find("header").text()).toContain(
      '<component.spook.config_panel.repairs.ignored_count {"count":2}>',
    );
    expect(card.find("[data-group]").exists()).toBe(false);

    await showIgnored(wrapper);
    const hall = wrapper.find(
      '[data-ignored] [data-group-key="entity|automation.hall"]',
    );
    expect(hall.find("[data-group-menu]").exists()).toBe(false);
    await hall.find("[data-group-toggle]").trigger("click");
    await wrapper
      .find(
        '[data-ignored] [data-group-key="entity|automation.hall"] [data-undo]',
      )
      .trigger("click");
    await flushPromises();

    expect(ignoresOf(callWS)).toEqual([[ONE.issue_id, false]]);
  });
});

describe("the most urgent first", () => {
  it("keeps a warning calm, and only colours what needs you soon", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "warning", translation_key: "a_warning" }),
      issue({
        issue_id: "error",
        severity: "error",
        translation_key: "an_error",
      }),
    ]);

    const { wrapper } = await mountPanel(hass, URGENT);

    const [error, warning] = wrapper.findAll("[data-issue]");
    expect(error!.html()).toContain("text-error");
    expect(warning!.html()).not.toContain("text-warning");
    expect(warning!.html()).not.toContain("bg-warning");
    expect(warning!.text()).not.toContain("automation ·");
    expect(warning!.text()).not.toContain("severity.warning");
    expect(error!.text()).toContain("severity.error");
    // Most urgent keeps saying how old a finding is.
    expect(warning!.find("time").classes()).not.toContain("sr-only");
  });
});
