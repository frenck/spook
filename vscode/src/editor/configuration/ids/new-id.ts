// Without the letters that look like a digit. The digits come first.
const characters = "0123456789abcdefghjkmnpqrstvwxyz";

// It only has to be unique in one home, so it can be short. People see it in
// their files. With a letter in front, YAML never reads it as a number. That one
// is out of sixteen, because a random byte divides evenly over those.
export function newId() {
  const [first, ...others] = crypto.getRandomValues(new Uint8Array(12));
  return (
    characters[10 + (first % 16)] +
    others.map((byte) => characters[byte % 32]).join("")
  );
}

// The same in a snippet. VS Code fills in the last six, so that every cursor
// gets another ID.
export function snippetId() {
  return newId().slice(0, -6) + "$RANDOM_HEX";
}
