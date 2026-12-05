// Module-level cycle check for src/modules (AHM-239). Collapses the import graph to one node per
// module and reports strongly connected components. `--enforce` makes cycles a failure; without it
// the script only reports (the structure work is still in progress).
import { execFileSync } from 'node:child_process';

const enforce = process.argv.includes('--enforce');
const json = execFileSync(
  'npx',
  ['depcruise', 'src', '--config', '.dependency-cruiser.cjs', '--collapse', '^src/modules/[^/]+', '--output-type', 'json'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const graph = new Map();
for (const mod of JSON.parse(json).modules) {
  const from = mod.source.replace(/^src\/modules\//, '');
  if (!mod.source.startsWith('src/modules/')) continue;
  const targets = graph.get(from) ?? new Set();
  for (const dep of mod.dependencies) {
    if (!dep.resolved.startsWith('src/modules/')) continue;
    const to = dep.resolved.replace(/^src\/modules\//, '');
    if (to !== from) targets.add(to);
  }
  graph.set(from, targets);
}

// Tarjan strongly connected components.
let index = 0;
const stack = [];
const meta = new Map();
const components = [];
function visit(node) {
  meta.set(node, { index, low: index, on: true });
  index += 1;
  stack.push(node);
  for (const next of graph.get(node) ?? []) {
    if (!meta.has(next)) {
      visit(next);
      meta.get(node).low = Math.min(meta.get(node).low, meta.get(next).low);
    } else if (meta.get(next).on) {
      meta.get(node).low = Math.min(meta.get(node).low, meta.get(next).index);
    }
  }
  if (meta.get(node).low === meta.get(node).index) {
    const component = [];
    let top;
    do {
      top = stack.pop();
      meta.get(top).on = false;
      component.push(top);
    } while (top !== node);
    if (component.length > 1) components.push(component.sort());
  }
}
for (const node of graph.keys()) if (!meta.has(node)) visit(node);

if (components.length === 0) {
  console.log(`No module cycles (${graph.size} modules).`);
} else {
  console.log(`${components.length} group(s) of modules depend on each other in a cycle:`);
  for (const c of components) console.log(`  - ${c.join(' <-> ')}`);
}
if (enforce && components.length > 0) process.exit(1);
