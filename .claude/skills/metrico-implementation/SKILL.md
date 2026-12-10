---
name: metrico-implementation
description: Standard workflow for implementing a Metrico Linear issue (AHM-nn) with evidence. Use when asked to implement, finish or fix a Linear issue or a feature with acceptance criteria.
argument-hint: "[AHM-nn]"
---

# Implement a Metrico issue

Issue: $ARGUMENTS. Work one issue at a time. Completion requires evidence, not code.

1. **Read** the issue, its comments and acceptance criteria with the `linear-readonly` tools, after the "START HERE" brief. If Linear is not authenticated, ask Ahmed to run `/mcp` or paste the issue.
2. **Context**: parent, `blockedBy` relations, blocker summaries, and the exact text of every cited rule ID. Stop if the issue is a parent/tracking issue, has an open blocker, or carries `needs-human` / `agent-blocked`.
3. **Inspect current code** in this repository, and the sibling repository when the contract crosses it. Check branch and baseline: the issue's file pointers and SHA may be stale. Never discard existing uncommitted work.
4. **Explore impact** with Graphify (`query`, `affected`, `path`), then confirm in source. For Prisma models also grep, per `CLAUDE.md`.
5. **List** the files, APIs, schemas, migrations, flags and tests likely to change. Delegate to `architect` when the change is broad.
6. **Plan** briefly and show it. Ask before proceeding if a decision is missing or the scope must grow.
7. **Implement only this issue**, using `backend-engineer` / `frontend-engineer` or directly. Test first.
8. **Tests**: add or update them. Fixtures use synthetic data, with `fixtureId` and `decisionIds` where the issue requires.
9. **QA review**: give `qa-reviewer` the criteria and the diff.
10. **Security review**: use `security-reviewer` for anything touching auth, tenancy, data exposure, secrets, webhooks, tokens, SQL/migrations or deployment.
11. **Verify**: run tests, type check, lint and build with the commands in `CLAUDE.md`. Fix, then rerun. Run `graphify update .`.
12. **Inspect the full diff**, including untracked files. No stray changes, secrets or generated output.
13. **Report**: each acceptance criterion as met / not met / unverified with evidence; commands and results; skipped checks; migration, flag and rollout notes. Draft the Linear comment and PR text for Ahmed.
14. **Stop.** Commit, push, PR creation, merge and deployment each need Ahmed's approval.

**Blocked?** If a rule is missing or contradictory, provider behaviour is unverified, or a credential or real dependency is missing, do not work around it. Report:

```
BLOCKED: <one line>
Question: <exact decision or artifact needed>
Checked: <sources and files>
Options: A) ... B) ...
Recommended default: <option and why>
Unblocks: <what happens next>
```
