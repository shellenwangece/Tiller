// The one pattern that says whose a branch or a pull request is. Tiller names the branches of its workers `req-12-3`
// (card, attempt), so new work always matches; an old or a foreign one that does not is linked by hand (`link`).

/** The cards a text names, of those that exist. */
export function cardsIn(text: string, exists: (card: string) => boolean): string[] {
  const names = text.match(/(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]*-\d+(?!\d)/g) ?? [];
  return [...new Set(names.map((n) => n.toUpperCase()))].filter(exists).sort();
}

export const branchOf = (card: string, n: number): string => `${card.toLowerCase()}-${n}`;

/** A file of an attempt that the next run of the card may read: pictures, logs and notes. The cleaning keeps those at the top of its temporary folder. */
export const LEFT_FILE = /\.(png|jpe?g|webp|pdf|md|txt|log|html|json)$/i;
