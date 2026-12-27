import type { TextDocument } from "vscode";

import type { EditorClient } from "../../protocol/client.ts";
import { cached, whileTyping } from "../home/cache.ts";
import { checkTemplates } from "./template-check.ts";
import type { Scope } from "./template-findings.ts";

type Client = Pick<EditorClient, "request">;
type Ask = () => ReturnType<typeof checkTemplates>;

// Not made in `questions`: there it would hold on to the answers from before, and
// those to the ones before that.
function question(client: Client, { kind, text }: Scope): Ask {
  return cached(() => checkTemplates(client, text, kind), whileTyping);
}

// What the home said about the templates of each automation, script or scene in
// a document. A pause in the typing only has to ask about the one that changed.
//
// An answer is about the home as well: which entities there are, and what their
// states can be. So it goes when the home tells that something changed. States
// come and go without a word, so nothing is kept for longer than a minute.
export class TemplateAnswers {
  private documents = new WeakMap<TextDocument, Map<string, Ask>>();

  // One question for each piece of the document, and pieces with the same text
  // share it. What is kept of pieces that are not there any more goes.
  questions(client: Client, doc: TextDocument, scopes: Scope[]) {
    const before = this.documents.get(doc);
    const now = new Map<string, Ask>();
    this.documents.set(doc, now);

    return scopes.map((scope) => {
      const key = scope.kind + "\n" + scope.text;
      const ask = now.get(key) ?? before?.get(key) ?? question(client, scope);
      now.set(key, ask);
      return { scope, ask };
    });
  }

  forget(doc: TextDocument) {
    this.documents.delete(doc);
  }

  clear() {
    this.documents = new WeakMap();
  }
}
