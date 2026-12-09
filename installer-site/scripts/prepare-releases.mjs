import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createCatalog, packageFixtures, packagePublishedReleases, upstreamPublisher } from './release-catalog.mjs';

const site = fileURLToPath(new URL('../', import.meta.url));
const fixture = process.argv.includes('--fixtures');
const pages = process.argv.includes('--pages');
const localReleases = process.argv.includes('--local-releases');
const generated = join(site, localReleases ? '.generated-releases' : (fixture ? '.generated-fixtures' : '.generated'));
const repository = process.env.DWS_RELEASE_REPO?.trim() || (pages || localReleases ? upstreamPublisher : '');

const packages = fixture
  ? await packageFixtures()
  : localReleases
    ? []
    : await packagePublishedReleases(repository, { token: process.env.GITHUB_TOKEN });
const catalog = createCatalog(packages, fixture);
const staging = await mkdtemp(join(site, '.generated-stage-'));
try {
  const releases = join(staging, 'releases');
  await mkdir(releases);
  for (const { tag, assets } of packages) {
    const directory = join(releases, tag);
    await mkdir(directory);
    for (const [name, bytes] of assets) await writeFile(join(directory, name), bytes);
  }
  await writeFile(join(releases, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  const content = join(staging, 'content');
  await mkdir(content);
  await copyFile(new URL('../../README.md', import.meta.url), join(content, 'README.md'));
  await copyFile(new URL('../../LICENSE.txt', import.meta.url), join(staging, 'LICENSE.txt'));
  if (pages) await writeFile(join(staging, '.nojekyll'), '');
  await rm(generated, { recursive: true, force: true });
  await rename(staging, generated);
} finally {
  await rm(staging, { recursive: true, force: true });
}

if (!fixture && !repository) console.log('No DWS_RELEASE_REPO configured. The build has an empty release catalog.');
