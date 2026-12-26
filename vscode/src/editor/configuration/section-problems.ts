import { durationProblems } from "../validation/duration.ts";
import { responseProblems } from "../validation/response-values.ts";
import { selectorProblems } from "./blueprints/selector-problems.ts";
import { cachedAnalysis, documentSections } from "./sections.ts";

// Project refreshes also visit unchanged tabs. These local checks depend
// solely on the document version and the domain assigned by its parent.
export const sectionProblems = cachedAnalysis((doc, domain) => {
  if (
    !/\b(?:for|delay|timeout|response_variable|selector)["']?\s*:/.test(
      doc.getText(),
    )
  )
    return [];
  return documentSections(doc, domain).flatMap((section) => {
    const { text, kind, start } = section;
    const problems = [
      ...(kind === "script" ? selectorProblems(text, kind) : []),
      ...durationProblems(section).map((problem) => ({
        ...problem,
        code: "duration.unit",
      })),
      ...responseProblems(section),
    ];
    return problems.map((problem) => ({
      start: start + problem.start,
      end: start + problem.end,
      code: problem.code,
      message: problem.message,
      warning:
        problem.code === "response.empty" ||
        ("uncertain" in problem && problem.uncertain === true),
    }));
  });
});
