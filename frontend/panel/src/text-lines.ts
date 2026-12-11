/**
 * How many lines a text takes when it wraps in a box this wide: a guess on
 * the wide side, made before anything is drawn, so a tile is laid out tall
 * enough and its text never runs out of it.
 *
 * Wraps the way the browser does with `overflow-wrap: anywhere`: at a
 * space, between two East Asian characters, and inside a word too long for
 * a line of its own, like "Bewegungsmelderschranktreppe".
 */

/** A letter, as wide as this times the size of the text: the wide side. */
const LETTER = 0.6;
/** A capital, wider than most small letters. */
const CAPITAL = 0.75;
/** The widest Latin letters, like W and M, as wide as the text is tall. */
const WIDEST = 0.95;
const WIDEST_LETTERS = new Set(["M", "W", "m", "w", "@"]);
/** A space between two words. */
const SPACE = 0.3;

/**
 * East Asian wide and fullwidth characters: Han, kana, Hangul, and the
 * fullwidth forms. As wide as the text is tall.
 */
const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}]/u;

/**
 * An emoji, like the one people put before the name of a room. A colour
 * emoji font draws it wider than the text is tall: the wide side of that.
 */
const EMOJI = /\p{Extended_Pictographic}/u;
const EMOJI_WIDTH = 1.3;

/** How wide one character is, in pixels, at this size. */
export const characterWidth = (character: string, size: number): number => {
  if (EMOJI.test(character)) {
    return size * EMOJI_WIDTH;
  }
  if (WIDE.test(character)) {
    return size;
  }
  if (WIDEST_LETTERS.has(character)) {
    return size * WIDEST;
  }
  return size * (/\p{Lu}/u.test(character) ? CAPITAL : LETTER);
};

/**
 * The pieces the browser may wrap between: words, and each East Asian
 * character on its own. `space` says whether a space comes before it.
 */
const pieces = (text: string): { text: string; space: boolean }[] => {
  const found: { text: string; space: boolean }[] = [];
  let word = "";
  let space = false;
  const end = () => {
    if (word) {
      found.push({ text: word, space });
      word = "";
      space = false;
    }
  };

  for (const character of text) {
    if (/\s/u.test(character)) {
      end();
      space = found.length > 0;
    } else if (WIDE.test(character)) {
      end();
      found.push({ text: character, space });
      space = false;
    } else {
      word += character;
    }
  }
  end();
  return found;
};

/** How many lines a text of this size takes in a box this wide. */
export const textLines = (
  text: string,
  size: number,
  width: number,
): number => {
  const room = Math.max(width, size);
  let lines = 1;
  let used = 0;

  for (const piece of pieces(text)) {
    const wide = [...piece.text].reduce(
      (sum, character) => sum + characterWidth(character, size),
      0,
    );
    const gap = piece.space && used > 0 ? size * SPACE : 0;

    if (used + gap + wide <= room) {
      used += gap + wide;
      continue;
    }

    // On a line of its own, or broken over more when it is longer than one:
    // whole characters only, never a part of one.
    if (used > 0) {
      lines += 1;
    }
    used = 0;
    for (const character of piece.text) {
      const width = characterWidth(character, size);
      if (used > 0 && used + width > room) {
        lines += 1;
        used = 0;
      }
      used += width;
    }
  }
  return lines;
};
