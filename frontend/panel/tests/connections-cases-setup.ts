/** Fails every test that asked for connections no case answers. */
import { afterEach, expect } from "vitest";
import { misses } from "./connections-cases";

afterEach(() => {
  const missed = misses.splice(0);
  expect(missed, missed[0]).toEqual([]);
});
