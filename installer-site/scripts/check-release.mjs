import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = path => readFileSync(root + path, 'utf8');
export const scripts = {
  'check:release': 'node scripts/check-release.mjs',
  'build:check': 'node scripts/prepare-public.mjs && vite build --mode check',
  'build:official': 'node scripts/prepare-public.mjs && vite build --mode official',
};

// Enumerate deliverables independently of the checkout. A new file needs explicit review.
export function inventory() {
  const paths = [
    'README.md', 'LICENSE.txt', 'AdministratorGuide.pdf', 'EndUserGuide.pdf',
    '.github/workflows/build-official-installer.yml', '.github/workflows/check-installer.yml',
    'macros/manifest.json', 'macros/DWS_Validation.js', 'bom/Disclaimer', 'wire-diagrams/connections/README.md',
  ];
  for (const name of ['Audio', 'AudioRouting', 'Camera', 'Communication', 'Core', 'Images', 'Navigator',
    'Node', 'Peripherals', 'Storage', 'Switch', 'UI', 'Workspace']) paths.push('macros/DWS_' + name + '.js');

  for (const count of [2, 3]) {
    for (const family of ['KitEQ', 'ProG2']) paths.push('bom/' + count + 'W-' + family + '.xlsx');
    for (const ports of count === 2 ? [8, 12, 24, 48] : [12, 24, 48]) {
      for (const model of ports < 24 ? ['C9200CX'] : ['C9200', 'C9200L', 'C9300', 'C9300L']) {
        paths.push('switch-configs/' + count + 'Way/' + model + '-' + ports + 'P/ciscortr.cfg');
      }
      for (const family of ['EQ', 'G1', 'G2']) {
        for (const suffix of ['', family === 'G2' ? '-MTR' : '-ZM']) {
          const stem = count + 'W-' + family + '-' + ports + 'P' + suffix;
          paths.push('wire-diagrams/' + stem + '.pdf', 'wire-diagrams/connections/' + stem + '.csv');
        }
      }
    }
  }

  const site = [
    'README.md', 'index.html', 'package.json', 'package-lock.json', 'vite.config.js',
    'scripts/prepare-public.mjs', 'scripts/runtime-inputs.mjs', 'scripts/check-release.mjs',
    'src/site-icon.png', 'src/styles.css', 'src/assets/microsoft-teams.svg',
    'src/vendor/magnetic/LICENSE.md', 'src/vendor/magnetic/README.md',
    'src/vendor/magnetic/token-theme-light-variables.css',
  ];
  for (const image of ['automation-disabled', 'automation-enabled', 'cisco-logo', 'codec-eq-rear',
    'codec-pro-g2-rear', 'codec-pro-rear']) site.push('src/assets/' + image + '.png');
  for (const module of [
    'analytics', 'bootstrap', 'capacity', 'catalyst', 'configuration', 'deploy', 'deployment-evidence',
    'deployment-progress', 'device', 'dropdown', 'installation-summary-pdf', 'installed-package', 'macro-source',
    'main', 'plan', 'prerequisites', 'readme', 'runtime-package', 'wiring-diagrams', 'wiring-pdf', 'workflow',
    'validation/engine', 'validation/equipment', 'validation/fields', 'validation/guide', 'validation/installation',
    'validation/presentation', 'validation/report', 'validation/signals', 'webex/accounts', 'webex/api',
    'webex/codec', 'webex/oauth', 'webex/peripheral-status', 'webex/tags', 'webex/validation',
  ]) site.push('src/' + module + '.js');
  return paths.concat(site.map(path => 'installer-site/' + path)).sort();
}

export function checkInventory(entries) {
  const missing = new Set(inventory());
  for (const [path, mode] of entries) {
    assert.equal(mode, '100644', 'Expected a regular file: ' + path);
    assert.ok(missing.delete(path), 'Unexpected release file: ' + path);
  }
  assert.equal(missing.size, 0, 'Missing release files: ' + [...missing].join(', '));
}

export function checkVersions(manifest, pkg, lock) {
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  for (const metadata of [pkg, lock, lock.packages['']]) {
    assert.equal(metadata.version, manifest.version, 'Installer and runtime versions differ');
    assert.equal(metadata.name, 'divisible-workspace-installer');
  }
  return manifest.version;
}

export function checkLinks(paths, content) {
  const main = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/';
  const raw = 'https://raw.githubusercontent.com/DevicesCoe/DivisibleWorkspaceBlueprint/refs/heads/main/';
  const site = 'https://devicescoe.github.io/DivisibleWorkspaceBlueprint/';
  const references = new Set();
  for (const file of paths.filter(name => name.endsWith('.md') || name.endsWith('.html'))) {
    const text = content(file);
    if (file === 'README.md') assert.ok(text.includes('[Launch Web Installer](' + site + ')'));
    for (const [, href] of text.matchAll(/(?:\]\(|(?:src|href)=")([^")]+)[")]/g)) {
      if (href.startsWith('#') || href === site) continue;
      const url = new URL(href.startsWith('/src/') ? 'installer-site' + href : href,
        href.startsWith('/src/') ? main : main + file);
      const prefix = [main, raw].find(base => url.href.startsWith(base));
      if (!prefix && ['https://eurl.io', 'https://cs.co', 'https://app.vidcast.io'].includes(url.origin)) continue;
      if (file === 'wire-diagrams/connections/README.md' &&
          ['https://www.cisco.com', 'https://help.webex.com'].includes(url.origin)) continue;
      if (!prefix && url.href === 'https://github.com/CiscoDesignSystems/magnetic-common-design-system') continue;
      assert.ok(prefix, file + ' points outside upstream main: ' + href);
      const path = decodeURIComponent(url.href.slice(prefix.length).split('#')[0]);
      assert.ok(paths.includes(path), file + ' references a missing path: ' + path);
      references.add(path);
    }
  }
  for (const path of paths.filter(p => /\.(pdf|csv|xlsx|cfg)$/.test(p))) {
    assert.ok(references.has(path), 'Unreferenced deployment resource: ' + path);
  }
}

async function checkRelease() {
  const tracked = execFileSync('git', ['ls-files', '--stage', '-z'], { cwd: root, encoding: 'utf8' });
  checkInventory(tracked.split('\0').slice(0, -1).map(row => [row.split('\t')[1], row.slice(0, 6)]));
  const pkg = JSON.parse(read('installer-site/package.json'));
  const manifest = JSON.parse(read('macros/manifest.json'));
  const version = checkVersions(manifest, pkg, JSON.parse(read('installer-site/package-lock.json')));
  assert.deepEqual(pkg.scripts, scripts);
  checkLinks(inventory(), read);
  const { readRuntime } = await import('./runtime-inputs.mjs');
  const { runtimeSnapshot } = await import('../src/macro-source.js');
  const { roomPlan } = await import('../src/plan.js');
  const snapshot = await readRuntime();
  const macroFiles = runtimeSnapshot(snapshot, snapshot.revision);
  assert.equal(macroFiles.length, 13);
  for (const platform of ['Codec Pro', 'Codec EQ', 'Codec Pro G2']) {
    for (const topology of ['two-way', 'three-way']) {
      const nodes = Array.from({ length: topology === 'two-way' ? 1 : 2 }, () => ({ displays: '1' }));
      const [primary] = roomPlan({
        target: {}, room: { topology, switchModel: 'C9200CX-12P' },
        settings: { nodes, microphoneSource: 'none' }, primary: { platform },
        nodeChecks: nodes.map(() => ({ observed: { platform } })), macroFiles,
      });
      const audio = primary.settings.filter(([path]) => path.at(-1) === 'ConnectorSetup');
      const connector = platform === 'Codec Pro' ? ['Audio', 'Output', 'ConnectorSetup'] : ['Audio', 'ConnectorSetup'];
      assert.deepEqual(audio, [[connector, 'Manual']], platform + ' ' + topology);
    }
  }
  console.log('Verified ' + version + ', ' + inventory().length + ' production files, links, runtime and Primary audio settings.');
}

if (import.meta.main) await checkRelease();
