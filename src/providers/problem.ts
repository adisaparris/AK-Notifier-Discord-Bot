// A search that can't go ahead, said to the person as it is, with nothing
// added: "Reddit isn't supported…" rather than "Couldn't search: …".
export class PlainProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlainProblem';
  }
}
