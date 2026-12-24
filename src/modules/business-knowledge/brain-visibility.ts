/**
 * The merchant's own rules and notes are free text and often name an amount ("never spend above 5000 a day"). An amount
 * without a currency cannot be told from any other number, so someone who may not see money gets none of that text.
 */
export const HIDDEN_BRAIN_TEXT = 'Hidden: your role in this store cannot see money, and this text can mention amounts.';

const FREE_TEXT_SECTIONS: ReadonlySet<string> = new Set(['RULES', 'NOTES']);

const hideItems = <T>(value: T): T => {
  const items = (value as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? { ...value, items: items.map((item) => ({ ...item, text: HIDDEN_BRAIN_TEXT })) } : value;
};

/** The Brain as a person without money access reads it. How many rules and notes there are, and their dates, stay. */
export function hideBrainText<T extends { sections: object }>(read: T): T {
  const sections = Object.fromEntries(Object.entries(read.sections).map(([name, section]) => [name, FREE_TEXT_SECTIONS.has(name) ? { ...section, value: hideItems(section.value) } : section]));
  return { ...read, sections };
}

export function hideBrainHistoryText<T extends { section: string; versions: ReadonlyArray<{ value: unknown }> }>(history: T): T {
  return FREE_TEXT_SECTIONS.has(history.section) ? { ...history, versions: history.versions.map((version) => ({ ...version, value: hideItems(version.value) })) } : history;
}

/** The short form that AI clients read: rules as plain strings, notes with their author and date. */
export function hideCompactBrainText(context: unknown): unknown {
  if (typeof context !== 'object' || context === null) return context;
  const { rules, notes } = context as { rules?: unknown; notes?: unknown };
  return {
    ...context,
    ...(Array.isArray(rules) ? { rules: rules.map(() => HIDDEN_BRAIN_TEXT) } : {}),
    ...(Array.isArray(notes) ? { notes: notes.map((note) => ({ ...note, text: HIDDEN_BRAIN_TEXT })) } : {}),
  };
}
