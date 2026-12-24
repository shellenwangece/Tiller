/** The clauses of a Verify line: one per line or `;`. */
export const splitVerify = (text: string): string[] => text.split(/[\n;；]+/).map((c) => c.trim()).filter(Boolean);
