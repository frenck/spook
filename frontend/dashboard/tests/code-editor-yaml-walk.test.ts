import { describe, expect, it, vi } from "vitest";
import { yamlTargetAt, yamlValues } from "../src/code-editor/navigate";
import { mappingAt } from "../src/code-editor/yaml-place";

// The same `mappingAt`, counted: how much a walk reads.
vi.mock("../src/code-editor/yaml-place", async (original) => {
  const module =
    await original<typeof import("../src/code-editor/yaml-place")>();
  return { ...module, mappingAt: vi.fn(module.mappingAt) };
});

describe("yamlValues", () => {
  it("reads past a long run of templates in a list without running out of stack", () => {
    // None of the templates is a value the walk reads: the literal ID after
    // them finds its list's key on its own.
    const count = 20_000;
    const text = [
      "entity_id:",
      ...Array.from({ length: count }, () => '  - "{{ x }}"'),
      "  - light.hallway",
    ].join("\n");

    const walked = [...yamlValues(text)];
    expect(walked).toHaveLength(1);
    const [{ named, target }] = walked;
    expect(target).toEqual(yamlTargetAt(text, named.from, 1));
    expect(target).toMatchObject({ kind: "entity", entityId: "light.hallway" });
  });

  it("works out no mapping for a key without a value", () => {
    // The entities of a scene: keys that hold a mapping, nothing to name.
    const text = [
      "entities:",
      ...Array.from({ length: 50 }, (_, n) => `  light.lamp_${n}:`),
    ].join("\n");
    vi.mocked(mappingAt).mockClear();

    expect([...yamlValues(text)]).toEqual([]);
    expect(mappingAt).not.toHaveBeenCalled();
  });
});
