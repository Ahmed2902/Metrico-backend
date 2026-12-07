import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CAPABILITIES,
  CAPABILITY_NAMES,
  can,
  capabilitiesOf,
  roleFromClaim,
} from '../../../src/modules/stores/capabilities.js';
import { CAPABILITIES_DOC_PATH, renderCapabilitiesDoc } from '../../../src/modules/stores/capabilities-doc.js';
import { STORE_ROLES } from '../../../src/types/auth.js';

const ADMIN_CAPABILITIES = ['viewStore', 'viewMoney', 'exportData', 'createReports', 'shareReports', 'shareViews', 'manageSharedViews', 'editCosts', 'editSettings', 'manageConnections', 'manageBilling', 'manageTeam', 'viewAudit', 'manageAiConnections', 'manageFeatureFlags'];
/** Only the Owner makes or removes Admins and chooses who keeps a seat after a downgrade. */
const ALL = [...ADMIN_CAPABILITIES, 'manageAdmins', 'manageSeats'];
/** What each role may do. Written out in full on purpose: a change to the matrix must be a change here too. */
const EXPECTED: Record<(typeof STORE_ROLES)[number], string[]> = {
  OWNER: ALL,
  ADMIN: ADMIN_CAPABILITIES,
  ANALYST: ['viewStore', 'viewMoney', 'exportData', 'createReports', 'shareViews'],
  VIEWER: ['viewStore'],
};

describe('role to capability matrix (AHM-225)', () => {
  it.each(STORE_ROLES)('%s has exactly the capabilities listed for it', (role) => {
    expect([...capabilitiesOf(role)].sort()).toEqual([...EXPECTED[role]].sort());
  });

  it('the test lists every capability there is', () => {
    expect([...CAPABILITY_NAMES].sort()).toEqual([...ALL].sort());
  });

  it('every capability is held by at least one role and every role can view the store', () => {
    for (const name of CAPABILITY_NAMES) expect(CAPABILITIES[name].roles.length, name).toBeGreaterThan(0);
    for (const role of STORE_ROLES) expect(can(role, 'viewStore')).toBe(true);
  });

  it('a Viewer cannot see money, export or change anything; an Analyst cannot change connections, costs or settings', () => {
    for (const name of CAPABILITY_NAMES.filter((n) => n !== 'viewStore')) expect(can('VIEWER', name), name).toBe(false);
    for (const name of ['editCosts', 'editSettings', 'manageConnections', 'manageBilling', 'manageTeam', 'shareReports'] as const) {
      expect(can('ANALYST', name), name).toBe(false);
    }
  });

  it('no role means no capability', () => {
    expect(can(null, 'viewStore')).toBe(false);
    expect(can(undefined, 'viewStore')).toBe(false);
  });

  it('an older token that says MEMBER is read as ANALYST; an unknown role is refused', () => {
    expect(roleFromClaim('MEMBER')).toBe('ANALYST');
    expect(roleFromClaim('OWNER')).toBe('OWNER');
    expect(roleFromClaim('VIEWER')).toBe('VIEWER');
    expect(roleFromClaim('ROOT')).toBeNull();
    expect(roleFromClaim(undefined)).toBeNull();
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (path.includes('/generated')) return [];
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/** Places that look at the OWNER role itself, not at what a role may do: who receives an owner-only email, which account the dev session opens. */
/** The team module also protects the store's Owner from being removed or demoted: an invariant about the account owner, not a permission. */
const ALLOWED_ROLE_LITERALS = ['report-schedule.service.ts', 'dev-session.service.ts', 'team.service.ts', 'team.repository.ts'];

describe('every protected route uses the matrix', () => {
  const files = sourceFiles('src');

  it('no route or service names a role: there is no requireRole and no OWNER/ADMIN check outside the matrix', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (/requireRole\(/.test(text)) offenders.push(`${file}: requireRole`);
      if (/role\s*[!=]==\s*'(OWNER|ADMIN)'/.test(text) && !ALLOWED_ROLE_LITERALS.some((allowed) => file.endsWith(allowed))) {
        offenders.push(`${file}: role literal`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('requireCapability is only given capabilities that exist', () => {
    const names = new Set<string>(CAPABILITY_NAMES);
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(/requireCapability\('([A-Za-z]+)'\)/g)) {
        expect(names.has(match[1]!), `${file}: ${match[1]}`).toBe(true);
      }
    }
  });
});

describe('the roles document', () => {
  it('docs/ROLES_AND_CAPABILITIES.md matches the matrix', () => {
    const rendered = renderCapabilitiesDoc();
    if (process.env.UPDATE_ROLES_DOC === '1') writeFileSync(CAPABILITIES_DOC_PATH, rendered);
    expect(readFileSync(CAPABILITIES_DOC_PATH, 'utf8'), 'run `npm run docs:roles`').toBe(rendered);
  });
});
