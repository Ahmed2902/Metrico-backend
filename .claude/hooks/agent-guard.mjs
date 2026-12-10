// PreToolUse guard for this repository's custom agents (.claude/agents).
// Usage: agent-guard.mjs readonly-shell | repo-write
// Exit 0 lets the normal permission flow continue; exit 2 blocks the call.
import os from 'node:os';
import path from 'node:path';

const mode = process.argv[2];

const deny = (reason) => {
  process.stderr.write(`agent-guard: ${reason}\n`);
  process.exit(2);
};

const ALLOWED = [
  /^git (status|diff|log|show|blame|ls-files|grep|rev-parse|merge-base)(\s|$)/,
  /^npm (test|run (lint|typecheck|test|build|format:check|prisma:validate|test:intelligence-scenarios|test:public-audit|test:e2e|test:readiness|test:shopify-integrations))(\s|$)/,
  /^npm audit( --omit=dev)?( --audit-level=[a-z]+)?$/,
  /^npx --no-install (vitest run|playwright test)(\s|$)/,
  /^node (--experimental-strip-types )?--test( --test-concurrency=1)?( [\w./*-]+\.test\.mjs)+$/,
  /^graphify (query|path|explain|affected|god-nodes|cycles)(\s|$)/,
];

// Chaining, redirection, substitution and escaping, in either Bash or PowerShell.
// Curly quotes are quote characters to PowerShell, so they are refused too.
const SHELL_META = /[;&|<>`$\r\n\\\u2018\u2019\u201a\u201b\u201c\u201d\u201e]/;
// Flags that write files or launch programs, including git's abbreviated long forms.
const WRITE_FLAGS =
  /(^|\s)(--(fix|write|out|ext-|textc|open-|update|ui|script-shell|prefix)[\w-]*(=|\s|$)|-u(\s|$)|-O)/;

function checkShell(command) {
  const text = String(command ?? '').trim();
  if (SHELL_META.test(text)) deny('run one plain command: no chaining, pipes, redirects or substitution.');
  // PowerShell evaluates unquoted (...), {...} and @ as code, so allow them only inside quotes.
  if (/[(){}@"']/.test(text.replace(/'[^']*'|"[^"]*"/g, '')))
    deny('parentheses, braces and @ are allowed only inside matched quotes.');
  if (WRITE_FLAGS.test(text.replace(/["']/g, ''))) deny('that flag writes files or launches another program.');
  if (!ALLOWED.some((rule) => rule.test(text)))
    deny('this agent is read-only. Allowed: git inspection, lint, typecheck, test, build, audit and graphify queries.');
}

function checkWrite(filePath, cwd) {
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || cwd);
  const target = path.resolve(root, String(filePath ?? ''));
  const inside = (base) => {
    const rel = path.relative(base, target);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  if (inside(os.tmpdir())) return;
  if (!inside(root)) deny(`${target} is outside this repository. Report it to the main session instead.`);
  const rel = path.relative(root, target).replaceAll(path.sep, '/');
  if (/^(\.claude\/|\.mcp\.json$)/i.test(rel)) deny('agents do not edit Claude configuration.');
  if (/(^|\/)\.env(\.(?!example$)[^/]*)?$|(^|\/)[^/]+\.(env|pem|key)$/i.test(rel))
    deny('agents do not edit environment or key files.');
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    deny('could not read the tool call.');
  }
  const args = input.tool_input ?? {};
  if (mode === 'readonly-shell') checkShell(args.command);
  else if (mode === 'repo-write') checkWrite(args.file_path ?? args.notebook_path, input.cwd ?? process.cwd());
  else deny(`unknown mode ${mode}`);
  process.exit(0);
});
