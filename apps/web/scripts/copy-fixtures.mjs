import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const repoRoot = resolve(webRoot, '..', '..');
const output = resolve(webRoot, 'public', 'fixtures');

const fixtures = [
  'spec02_obj22_blob.bin',
  'spec02_obj22_input_wireless.bin',
  'user_setlist.bin',
  'factory_setlist_fw250.bin',
  // Real fw 2.50 factory bodies, so factory slots open offline.
  'factory_presets_fw250.pgb',
];

await mkdir(output, { recursive: true });
for (const name of fixtures) {
  await copyFile(resolve(repoRoot, 'fixtures', name), resolve(output, name));
}
console.log(`fixtures copied to ${output}`);
