import { chunks } from "virtual:spook-icons";
import { afterEach, describe, expect, it } from "vitest";
import { chunkFor, iconHelpers } from "../src/icon-loader";
import spook from "../src/icons/spook";
import {
  searchable,
  splitKeywords,
  translationFor,
  userLanguage,
  withLanguage,
} from "../src/icons/spook/list";
import { iconChunks, iconList } from "../../scripts/spook-icons";
import dutch from "../../../design/icons/keywords/nl.json";

/** Home Assistant on the page, shown in a language. */
function homeAssistantIn(language: string | undefined): void {
  document.body.innerHTML = "";
  const element = document.createElement("home-assistant") as HTMLElement & {
    hass?: { language?: string };
  };
  element.hass = { language };
  document.body.append(element);
}

describe("the spook: icons", () => {
  it("has a path for every name in the list, and nothing else", () => {
    const paths = iconChunks().flatMap((chunk) => Object.keys(chunk));

    expect(paths.sort()).toEqual(
      iconList()
        .map(({ name }) => name)
        .sort(),
    );
  });

  it("keeps its names to lower case words, numbers and hyphens", () => {
    // Numbers for positions, like `window-shutter-25`.
    for (const { name } of iconList()) {
      expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it("draws the ghost from the chunk", async () => {
    const icon = await iconHelpers(spook).getIcon("ghost");

    expect(icon.path).toMatch(/^M/);
  });

  // Every one of the four thousand, one load after the other: three to
  // five seconds in a full run, too close to the default of five.
  it(
    "finds every icon in the chunk it is cut in",
    { timeout: 30_000 },
    async () => {
      for (const { name } of iconList()) {
        const chunk = chunkFor(chunks, name);
        const paths = (await chunk?.load())?.default ?? {};

        expect(Object.keys(paths)).toContain(name);
      }
    },
  );

  it("cuts a big set in chunks, in order, none of them empty", () => {
    const cut = iconChunks(undefined, 2_000);
    const starts = cut.map((chunk) => Object.keys(chunk)[0] ?? "");

    expect(cut.length).toBeGreaterThan(1);
    expect([...starts].sort()).toEqual(starts);
    expect(cut.every((chunk) => Object.keys(chunk).length)).toBe(true);
  });

  it("gives the picker every icon, the ghost first, with its English keywords", async () => {
    homeAssistantIn("en");
    const list = await iconHelpers(spook).getIconList?.();
    const names = iconList();

    expect(list?.map((icon) => icon.name)).toEqual(
      names.map((icon) => icon.name),
    );
    expect(list?.[0]?.name).toBe("ghost");
    for (const [index, icon] of names.entries()) {
      expect(list?.[index]?.keywords).toEqual(searchable(icon.keywords));
    }
  });

  it("adds the keywords of the user's language to the English ones", async () => {
    homeAssistantIn("nl");
    const list = await iconHelpers(spook).getIconList?.();
    const heatPump = list?.find((icon) => icon.name === "heat-pump-off");

    expect(heatPump?.keywords).toContain("heat pump");
    expect(heatPump?.keywords).toContain("warmtepomp");
  });

  it("finds a keyword of more words the way the picker searches it", async () => {
    homeAssistantIn("nl");
    const list = await iconHelpers(spook).getIconList?.();
    const tank = list?.find((icon) => icon.name === "water-tank-50");

    // The picker makes a search for `half vol` into `half-vol`.
    expect(dutch["water-tank-50"]).toContain("half vol");
    expect(tank?.keywords).toContain("half vol");
    expect(tank?.keywords).toContain("half-vol");
  });

  it("keeps to English for a language without keywords yet", async () => {
    homeAssistantIn("tlh");
    const list = await iconHelpers(spook).getIconList?.();

    expect(list?.find((icon) => icon.name === "ghost")?.keywords).toEqual(
      searchable(iconList()[0]!.keywords),
    );
  });

  it("takes the language a variant belongs to", () => {
    expect(translationFor("de")).toBeDefined();
    expect(translationFor("de-CH")).toBe(translationFor("de"));
    expect(translationFor("nl")).toBeDefined();
    expect(translationFor("en")).toBeUndefined();
    expect(translationFor(undefined)).toBeUndefined();
  });

  it("never takes a language in another script", () => {
    // Serbian in Latin letters is not the Cyrillic one, whatever is there.
    expect(translationFor("nl-Latn")).toBeUndefined();
  });

  it("splits keywords on the comma of the language", () => {
    expect(splitKeywords("热泵，空调、暖气")).toEqual(["热泵", "空调", "暖气"]);
    expect(splitKeywords("مضخة حرارية، تكييف")).toEqual([
      "مضخة حرارية",
      "تكييف",
    ]);
    expect(splitKeywords(" Warmtepomp ,, uit ")).toEqual(["warmtepomp", "uit"]);
  });

  it("leaves a translation alone that is not a string of an icon", () => {
    const list = withLanguage(
      [
        { name: "constructor", keywords: ["test"] },
        { name: "ghost", keywords: ["boo"] },
      ],
      JSON.parse('{"ghost": 3}') as Record<string, string>,
    );

    expect(list).toEqual([
      { name: "constructor", keywords: ["test"] },
      { name: "ghost", keywords: ["boo"] },
    ]);
  });

  it("reads the language of Home Assistant when asked", () => {
    homeAssistantIn("pt-BR");
    expect(userLanguage()).toBe("pt-BR");
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});
