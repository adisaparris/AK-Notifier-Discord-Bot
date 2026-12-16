import type { CardData } from '../providers/types.js';

// Text templates (PLAN.md section 7): the alert's text line, written with
// variables such as {name} and {episode}. An unknown variable is refused when
// the template is saved, with a message that names it. A variable an alert has
// no value for is left out, with the space or brackets around it.

export const TEMPLATE_VARIABLES = {
  name: 'What is followed: "Saltwater Kings"',
  title: 'What came out: "S2 E7: The Drowned Bell"',
  label: 'What kind of alert: "New episode"',
  season: 'Season number',
  episode: 'Episode number',
  chapter: 'Chapter number',
  duration: 'Length: "54 min"',
  price: 'Price: "$9.99"',
  discount: 'Discount: "60%"',
  time: 'When it came out, in each person’s own time zone',
} as const;

export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;
export type TemplateValues = Partial<Record<TemplateVariable, string>>;

export const TEMPLATE_MAX_LENGTH = 200;

/** Built-in text lines to start from. The default is no template at all. */
export const BUILT_IN_TEMPLATES: { name: string; text: string }[] = [
  { name: 'Name: title', text: '{name}: {title}' },
  { name: 'Label first', text: '{label}: {name}, {title}' },
  { name: 'Title only', text: '{title}' },
  { name: 'Out now', text: '{name} is out now: {title}' },
];

const VARIABLE = /\{([^{}\s]*)\}/g;

/**
 * Why a template can't be saved, or undefined if it can. Names the first
 * unknown variable: "{episod} isn't a variable. You can use …".
 */
export function templateProblem(text: string): string | undefined {
  if (text.trim() === '') return 'The text line is empty.';
  if (Array.from(text).length > TEMPLATE_MAX_LENGTH)
    return `The text line is too long: ${TEMPLATE_MAX_LENGTH} characters at most.`;
  if (/[\r\n]/.test(text)) return 'The text line must be one line.';
  for (const match of text.matchAll(VARIABLE)) {
    const name = match[1] ?? '';
    if (!(name in TEMPLATE_VARIABLES))
      return `{${name}} isn’t a variable. You can use ${variableList()}.`;
  }
  return undefined;
}

/** "{name}, {title}, …" */
export function variableList(): string {
  return Object.keys(TEMPLATE_VARIABLES)
    .map((name) => `{${name}}`)
    .join(', ');
}

/** The values an alert has for each variable. {time} is a Discord timestamp. */
export function templateValues(
  data: CardData,
  publishedAt: number | undefined,
): TemplateValues {
  return {
    ...data.vars,
    name: data.name,
    title: data.title,
    label: data.label,
    ...(publishedAt === undefined
      ? {}
      : { time: `<t:${Math.floor(publishedAt / 1000)}:t>` }),
  };
}

/**
 * Fills in a template. Variables without a value disappear, along with
 * brackets left empty and doubled spaces or punctuation.
 */
export function applyTemplate(text: string, values: TemplateValues): string {
  const filled = text.replace(VARIABLE, (whole, name: string) =>
    name in TEMPLATE_VARIABLES
      ? (values[name as TemplateVariable] ?? '')
      : whole,
  );
  return filled
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+([,.:;!?])/g, '$1')
    .replace(/([,:;])(?:\s*[,:;])+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,:;·-]+|[\s,:;·-]+$/g, '')
    .trim();
}
