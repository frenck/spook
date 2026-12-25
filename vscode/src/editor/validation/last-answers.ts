import { unanswered } from "../home/cache.ts";
import type { HomeData } from "../home/home-data.ts";

const views = new WeakMap<HomeData, HomeData>();

// What the home said last, for the checks that run by themselves. A request
// that fails says nothing about the text, so what they found has to stay until
// the home answers again. An edit asks the home itself: it needs an answer that
// is right now.
export function lastAnswers(data: HomeData): HomeData {
  let view = views.get(data);
  if (!view) {
    view = remembering(data);
    views.set(data, view);
  }
  return view;
}

function remembering(data: HomeData): HomeData {
  const answers = new Map<string, unknown>();

  // Some requests reject when they fail, others give something empty.
  async function ask<T>(
    question: string,
    request: Promise<T>,
    failed = (answer: T) => answer instanceof Map && unanswered.has(answer),
  ): Promise<T> {
    try {
      const answer = await request;
      if (failed(answer)) return (answers.get(question) as T) ?? answer;
      answers.set(question, answer);
      return answer;
    } catch (error) {
      if (!answers.has(question)) throw error;
      return answers.get(question) as T;
    }
  }

  return {
    ...data,
    actions: () => ask("actions", data.actions()),
    scripts: () => ask("scripts", data.scripts()),
    functions: () => ask("functions", data.functions()),
    entities: (age) => ask("entities", data.entities(age)),
    targets: () =>
      ask("targets", data.targets(), (registry) => registry === undefined),
    blueprints: (kind) => ask(`blueprints ${kind}`, data.blueprints(kind)),
    schema: (action) => ask(`action ${action}`, data.schema(action)),
    platforms: {
      ...data.platforms,
      schema: (scope, platform) =>
        ask(`${scope} ${platform}`, data.platforms.schema(scope, platform)),
    },
  };
}
