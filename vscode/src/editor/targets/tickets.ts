// Anything that runs in VS Code can call a command, an AI included. A command
// that changes a home only does what was offered to a person just now, by a
// ticket that nothing else can make up.
export class Tickets<Offer> {
  private readonly offers = new Map<string, Offer>();

  give(offer: Offer) {
    const ticket = crypto.randomUUID();
    this.offers.set(ticket, offer);
    for (const oldest of this.offers.keys()) {
      if (this.offers.size <= 50) break;
      this.offers.delete(oldest);
    }
    return ticket;
  }

  offerOf(ticket: unknown) {
    return typeof ticket === "string" ? this.offers.get(ticket) : undefined;
  }

  clear() {
    this.offers.clear();
  }
}
