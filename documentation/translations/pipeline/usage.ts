/**
 * What a run cost, in tokens.
 *
 * Every answer of the API says how many tokens went in and came out, and how
 * many of those were written to or read from the prompt cache. Added up per
 * model, that is a measured cost of a run instead of an estimate. Tokens, not
 * money: prices change, and a table of them in here would go stale.
 *
 * Thinking is in the output tokens: the API counts it there, and bills it so.
 */

/** The part of an API answer this reads. The cache fields can be null. */
export interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export interface Tokens {
  calls: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

function none(): Tokens {
  return { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
}

function add(total: Tokens, more: Tokens): Tokens {
  return {
    calls: total.calls + more.calls,
    input: total.input + more.input,
    output: total.output + more.output,
    cacheWrite: total.cacheWrite + more.cacheWrite,
    cacheRead: total.cacheRead + more.cacheRead,
  };
}

/** The tokens of one run, per model. */
export class UsageLog {
  private readonly models = new Map<string, Tokens>();

  /** Count one answer of the API. */
  record(model: string, usage: ApiUsage): void {
    const answer: Tokens = {
      calls: 1,
      input: usage.input_tokens,
      output: usage.output_tokens,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
    };
    this.models.set(model, add(this.models.get(model) ?? none(), answer));
  }

  /** Per model, sorted by name, so two runs print the same way. */
  byModel(): [string, Tokens][] {
    return [...this.models.entries()].sort(([a], [b]) => a.localeCompare(b));
  }

  total(): Tokens {
    return [...this.models.values()].reduce(add, none());
  }

  /** The lines a run ends with. Nothing when no model was asked. */
  summary(): string[] {
    const models = this.byModel();
    if (!models.length) {
      return [];
    }

    const rows: [string, Tokens][] = [...models, ["total", this.total()]];
    const width = Math.max(...rows.map(([name]) => name.length));
    const number = (value: number) => value.toLocaleString("en-US");

    return [
      "Tokens used:",
      ...rows.map(
        ([name, tokens]) =>
          `  ${name.padEnd(width)}  ${number(tokens.calls)} call(s), ${number(tokens.input)} input, ${number(tokens.output)} output, ${number(tokens.cacheWrite)} cache write, ${number(tokens.cacheRead)} cache read`,
      ),
    ];
  }

  /**
   * The same, as one line of JSON. Easy to keep next to the pull request
   * that the run made, and to add up later.
   */
  json(context: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ...context,
      models: Object.fromEntries(this.byModel()),
      total: this.total(),
    });
  }
}

/** The run in progress: `translate.ts` counts every answer in here. */
export const usage = new UsageLog();
