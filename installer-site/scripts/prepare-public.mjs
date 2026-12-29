import { copyFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const site = fileURLToPath(new URL('../', import.meta.url));
const generated = join(site, '.generated-public');
const staging = await mkdtemp(join(site, '.generated-stage-'));
try {
  await copyFile(new URL('../../LICENSE.txt', import.meta.url), join(staging, 'LICENSE.txt'));
  await writeFile(join(staging, '.nojekyll'), '');
  await rm(generated, { recursive: true, force: true });
  await rename(staging, generated);
} finally {
  await rm(staging, { recursive: true, force: true });
}
