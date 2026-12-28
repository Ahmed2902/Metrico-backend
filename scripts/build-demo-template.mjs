import { chmod, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs after tsc: puts the empty demo database next to the compiled code (src/modules/demo/demo.template.ts).
const dist = new URL('../dist/', import.meta.url);
const directory = fileURLToPath(new URL('demo-template/', dist));
const { writeDemoTemplate } = await import(new URL('modules/demo/demo.template.js', dist).href);
await rm(directory, { recursive: true, force: true });
await writeDemoTemplate(directory);
// PostgreSQL keeps its files to their owner. The image is built by root and runs as another user, who only copies them.
await chmod(directory, 0o755);
for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? 0o755 : 0o644);
console.log('Demo template written.');
