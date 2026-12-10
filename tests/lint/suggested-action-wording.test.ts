import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A suggestion is a decision, not homework (AHM-253, project 12). A suggestion that opens with a vague verb must carry the
 * entity and the number it was worked out from, which a fixed sentence cannot. So: a `suggestedAction` literal that starts
 * with one of these verbs has to be a template with at least one `${...}` value in it, or be rewritten to start with a
 * concrete verb ("Order", "Cut", "Raise", "Fix", "Add", "Confirm the product for…").
 */
const SKIP = [join('src', 'modules', 'commerce')]; // product-screen copy, not findings
const VAGUE_OPENERS = ['Inspect', 'Review', 'Check', 'Investigate', 'Look at', 'Compare', 'Consider', 'Use the', 'Open the Money screen'];
const ROOT = join(process.cwd(), 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (path.includes(join('src', 'generated')) || SKIP.some((skip) => path.includes(skip))) return [];
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** The first string or template literal after each `suggestedAction:` or `action:` key whose value is a literal. */
function suggestions(text: string): Array<{ literal: string; template: boolean }> {
  const found: Array<{ literal: string; template: boolean }> = [];
  const pattern = /\b(?:suggestedAction|action|verb)\s*:\s*(?:\n\s*)?(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const match of text.matchAll(pattern)) found.push({ literal: match[2]!, template: match[1] === '`' });
  return found;
}

describe('suggestedAction wording', () => {
  const files = sourceFiles(ROOT);

  it('finds the rules it is meant to police', () => {
    const all = files.flatMap((file) => suggestions(readFileSync(file, 'utf8')));
    expect(all.length).toBeGreaterThan(30);
  });

  it('never opens with a vague verb unless it carries a computed entity or number', () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const { literal, template } of suggestions(readFileSync(file, 'utf8'))) {
        const vague = VAGUE_OPENERS.some((verb) => literal.startsWith(verb));
        if (vague && !(template && literal.includes('${'))) offenders.push(`${relative(process.cwd(), file)}: ${literal.slice(0, 90)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
