import assert from "node:assert/strict";
import test from "node:test";

import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";

const { window } = fakeVscode();

const { dashboardDetails } =
  await import("../../../src/editor/dashboards/dashboard-details.ts");

type Box = { value: string; validateInput: (value: string) => unknown };

function setup(answers: (string | undefined)[]) {
  const boxes: Box[] = [];
  window.showInputBox = async (box: Box) => {
    boxes.push(box);
    return answers.shift();
  };
  const remote = fakeRemote({
    home: "https://home.example.test/",
    name: "Home",
    request: async () => ({ "dashboard-ribingu": {} }),
    async subscribe(
      _type: string,
      _fields: unknown,
      listener: (event: unknown) => void,
    ) {
      listener({ result: "ribingu" });
      return async () => {};
    },
  });
  return { boxes, remote };
}

test("the path of a new dashboard is a suggestion", async () => {
  const { boxes, remote } = setup(["リビング", "my-own"]);
  assert.deepEqual(await dashboardDetails(remote, "New", () => true), {
    name: "リビング",
    path: "my-own",
  });
  assert.equal(boxes[1].value, "dashboard-ribingu-2");
  assert.equal(boxes[1].validateInput(boxes[1].value), undefined);
  assert.ok(boxes[1].validateInput("nohyphen"));
});

test("a home that is gone while it is asked gets no second question", async () => {
  const { boxes, remote } = setup(["リビング", "my-own"]);
  let asked = 0;
  const there = () => ++asked < 2;
  assert.equal(await dashboardDetails(remote, "New", there), undefined);
  assert.equal(boxes.length, 1);
});
