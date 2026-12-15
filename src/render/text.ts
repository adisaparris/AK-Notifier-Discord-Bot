import type { FontFile } from './fonts.js';
import { hasGlyphs } from './fonts.js';

// Measuring and breaking text with the same font files Satori draws with.
// The renderer decides every line break itself and hands Satori one block per
// line with no wrapping, so a title can never spill onto a third line
// (PLAN.md section 6: never use <br>, titles use two lines at most).

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const ELLIPSIS = '…';

export interface Measure {
  files: readonly FontFile[];
  size: number;
  /** In em, as in CSS. */
  letterSpacing?: number;
  /** In em, as in CSS. */
  wordSpacing?: number;
}

export function splitGraphemes(text: string): string[] {
  return [...graphemes.segment(text)].map((part) => part.segment);
}

export function isEmoji(grapheme: string): boolean {
  return EMOJI.test(grapheme);
}

/** Width of one line of text in px, as Satori lays it out. */
export function measureText(text: string, measure: Measure): number {
  const { files, size } = measure;
  const letter = (measure.letterSpacing ?? 0) * size;
  const word = (measure.wordSpacing ?? 0) * size;
  let width = 0;
  // Consecutive graphemes in the same font are measured together, so kerning
  // between them counts.
  let run = '';
  let runFont: FontFile | undefined;
  const flush = () => {
    if (run && runFont) {
      width += runFont.font.getAdvanceWidth(run, size, { kerning: true });
    }
    run = '';
    runFont = undefined;
  };
  for (const grapheme of splitGraphemes(text)) {
    width += letter;
    if (grapheme === ' ') width += word;
    if (isEmoji(grapheme)) {
      flush();
      width += size;
      continue;
    }
    const file =
      files.find((candidate) => hasGlyphs(candidate.font, grapheme)) ??
      files[0];
    if (file !== runFont) flush();
    runFont = file;
    run += grapheme;
  }
  flush();
  return width;
}

// Characters a line must not start with, or end with (simple kinsoku).
const NO_START = new Set([
  ...'、。，．・：；？！ー」』）】〕〉》’”ゃゅょっぁぃぅぇぉャュョッァィゥェォ…,.!?:;)]}%',
]);
const NO_END = new Set([...'「『（【〔〈《‘“([{$#']);
const CJK =
  /[\u3000-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u;

/** Whether a text has any Chinese, Japanese or Korean characters. */
export function hasCjk(text: string): boolean {
  return CJK.test(text);
}

/**
 * The line height for a title. The approved designs set Latin titles tight,
 * below 1; CJK characters fill the whole em square, so their lines would
 * touch. They get 1.1 instead.
 */
export function titleLineHeight(text: string, latin: number): number {
  return hasCjk(text) ? Math.max(latin, 1.1) : latin;
}

const WORDS = new Intl.Segmenter('ja', { granularity: 'word' });
const DIGIT = /[0-9\uFF10-\uFF19]/u;

/**
 * Splits text into pieces that may not be broken inside: words, with their
 * trailing space, and words of CJK text.
 */
export function breakPieces(text: string): string[] {
  // CJK text has no spaces: it breaks between words, as the ICU dictionary
  // finds them, so 魔法使い or オフライン is never split.
  const boundaries = new Set<number>();
  if (CJK.test(text))
    for (const { index } of WORDS.segment(text)) boundaries.add(index);
  const pieces: string[] = [];
  let current = '';
  let position = 0;
  for (const grapheme of splitGraphemes(text)) {
    const previous = current.at(-1) ?? '';
    const breakBefore =
      current !== '' &&
      (CJK.test(grapheme) || CJK.test(previous)) &&
      boundaries.has(position) &&
      // Counters stay whole: 第7話, 第112回.
      !DIGIT.test(grapheme) &&
      !DIGIT.test(previous) &&
      !NO_START.has(grapheme) &&
      !NO_END.has(previous);
    position += grapheme.length;
    if (breakBefore || current.endsWith(' ')) {
      if (grapheme === ' ') {
        current += grapheme;
        continue;
      }
      pieces.push(current);
      current = '';
    }
    current += grapheme;
  }
  if (current) pieces.push(current);
  return pieces;
}

function lineOf(pieces: readonly string[]): string {
  return pieces.join('').trim();
}

/** Breaks a piece that is wider than a whole line into graphemes. */
function splitTooWide(
  pieces: readonly string[],
  maxWidth: number,
  measure: Measure,
): string[] {
  return pieces.flatMap((piece) =>
    measureText(piece.trim(), measure) > maxWidth
      ? splitGraphemes(piece)
      : [piece],
  );
}

export interface WrapOptions {
  /**
   * Break a word that is wider than a whole line, as a browser does.
   * Default true. Without it, such a word overflows its line.
   */
  breakWords?: boolean;
}

function piecesFor(
  text: string,
  maxWidth: number,
  measure: Measure,
  options: WrapOptions,
): string[] {
  const pieces = breakPieces(text);
  return options.breakWords === false
    ? pieces
    : splitTooWide(pieces, maxWidth, measure);
}

/** Fills lines one after the other, like a browser. */
export function wrapGreedy(
  text: string,
  maxWidth: number,
  measure: Measure,
  options: WrapOptions = {},
): string[] {
  const pieces = piecesFor(text, maxWidth, measure, options);
  const lines: string[] = [];
  let current: string[] = [];
  for (const piece of pieces) {
    const next = [...current, piece];
    if (current.length > 0 && measureText(lineOf(next), measure) > maxWidth) {
      lines.push(lineOf(current));
      current = [piece];
    } else {
      current = next;
    }
  }
  if (current.length > 0) lines.push(lineOf(current));
  return lines;
}

/**
 * Two lines as close to equal width as possible, like CSS
 * text-wrap: balance. Undefined if no break gives two lines that fit.
 */
export function wrapBalanced(
  text: string,
  maxWidth: number,
  measure: Measure,
  options: WrapOptions = {},
): [string, string] | undefined {
  const pieces = piecesFor(text, maxWidth, measure, options);
  let best: { lines: [string, string]; widest: number } | undefined;
  for (let i = 1; i < pieces.length; i++) {
    const first = lineOf(pieces.slice(0, i));
    const second = lineOf(pieces.slice(i));
    const widest = Math.max(
      measureText(first, measure),
      measureText(second, measure),
    );
    if (widest <= maxWidth && (!best || widest < best.widest)) {
      best = { lines: [first, second], widest };
    }
  }
  return best?.lines;
}

/** Cuts text to fit one line, ending with an ellipsis. */
export function ellipsize(
  text: string,
  maxWidth: number,
  measure: Measure,
): string {
  if (measureText(text, measure) <= maxWidth) return text;
  const parts = splitGraphemes(text);
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = parts.slice(0, mid).join('').trimEnd() + ELLIPSIS;
    if (measureText(candidate, measure) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return parts.slice(0, low).join('').trimEnd() + ELLIPSIS;
}

export type Wrap = 'greedy' | 'balance';

export interface TitleRules {
  /** Starting size and smallest size, in px. */
  sizes: [number, number];
  maxWidth: number;
  wrap: Wrap;
  /** Two lines are allowed only at this size or smaller. Default: any size. */
  twoLinesAt?: number;
  /** Put titles of two words or more on two lines even when one would fit. */
  preferTwoLines?: boolean;
  letterSpacing?: number;
  wordSpacing?: number;
}

export interface FittedTitle {
  size: number;
  lines: string[];
  truncated: boolean;
}

/**
 * The largest size, stepping down 1 px at a time from the starting size,
 * at which the title fits in one or two lines. At the smallest size it is cut
 * with an ellipsis (PLAN.md section 6).
 */
export function fitTitle(
  text: string,
  files: readonly FontFile[],
  rules: TitleRules,
): FittedTitle {
  const clean = text.replace(/\s+/g, ' ').trim();
  const [start, smallest] = rules.sizes;
  for (let size = start; size >= smallest; size--) {
    const measure: Measure = {
      files,
      size,
      ...(rules.letterSpacing === undefined
        ? {}
        : { letterSpacing: rules.letterSpacing }),
      ...(rules.wordSpacing === undefined
        ? {}
        : { wordSpacing: rules.wordSpacing }),
    };
    const twoAllowed =
      rules.twoLinesAt === undefined || size <= rules.twoLinesAt;
    const oneLine = measureText(clean, measure) <= rules.maxWidth;
    const words = breakPieces(clean).length;
    if (oneLine && !(rules.preferTwoLines && twoAllowed && words > 1)) {
      return { size, lines: [clean], truncated: false };
    }
    if (!twoAllowed) continue;
    // Words are kept whole while there is a smaller size to try.
    const whole = { breakWords: false };
    const lines =
      rules.wrap === 'balance'
        ? wrapBalanced(clean, rules.maxWidth, measure, whole)
        : wrapGreedy(clean, rules.maxWidth, measure, whole);
    if (
      lines &&
      lines.length <= 2 &&
      lines.every((line) => measureText(line, measure) <= rules.maxWidth)
    ) {
      return { size, lines: [...lines], truncated: false };
    }
    if (oneLine) return { size, lines: [clean], truncated: false };
  }

  // Too long even at the smallest size: fill two lines and cut the second.
  const measure: Measure = {
    files,
    size: smallest,
    ...(rules.letterSpacing === undefined
      ? {}
      : { letterSpacing: rules.letterSpacing }),
    ...(rules.wordSpacing === undefined
      ? {}
      : { wordSpacing: rules.wordSpacing }),
  };
  const twoAllowed =
    rules.twoLinesAt === undefined || smallest <= rules.twoLinesAt;
  if (!twoAllowed) {
    return {
      size: smallest,
      lines: [ellipsize(clean, rules.maxWidth, measure)],
      truncated: true,
    };
  }
  // Whole words on the first line, so the second ends in an ellipsis rather
  // than a word broken without a hyphen. Only a first word too long for a
  // line on its own is split.
  let [first = ''] = wrapGreedy(clean, rules.maxWidth, measure, {
    breakWords: false,
  });
  if (measureText(first, measure) > rules.maxWidth)
    [first = ''] = wrapGreedy(clean, rules.maxWidth, measure);
  // The lines are pieces of the text in order, so the rest follows the first.
  const rest = clean.slice(first.length).trim();
  return {
    size: smallest,
    lines: [first, ellipsize(rest, rules.maxWidth, measure)],
    truncated: true,
  };
}
