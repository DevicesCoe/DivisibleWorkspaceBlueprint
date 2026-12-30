import { parse } from 'acorn';
import installer from '../package.json' with { type: 'json' };

// Installer policy is independent of the downloaded manifest. A release can
// select a subset of these libraries, but cannot add entry points or paths.
const libraries = new Set(['DWS_Audio', 'DWS_Images', 'DWS_Communication', 'DWS_Switch', 'DWS_Storage',
  'DWS_Peripherals', 'DWS_UI', 'DWS_AudioRouting', 'DWS_Camera', 'DWS_Workspace', 'DWS_Navigator']);
const generated = { primary: ['DWS_Config', 'DWS_State'], node: ['DWS_State'] };
const switchTypes = ['8 Port', '12 Port', '24 Port', '48 Port'];

const requiredModules = ['DWS_Core', 'DWS_Node', 'DWS_Audio', 'DWS_Images'];

/** @param {unknown} list @returns {boolean} Whether this array has no duplicates. */
const isUnique = list => Array.isArray(list) && new Set(list).size === list.length;
/** @param {unknown} list @param {string[]} expected @returns {boolean} True for exactly the expected set. */
const hasMembers = (list, expected) => isUnique(list) && list.length === expected.length && list.every(item => expected.includes(item));
/** @param {unknown} record @param {string[]} names @returns {boolean} True for exactly the declared keys. */
const hasFields = (record, names) => record && typeof record === 'object' && !Array.isArray(record) && hasMembers(Object.keys(record), names);

/**
 * Validate all names and edges before either loader constructs a path.
 * @param {object} manifest Required installer and macro contract.
 * @returns {object[]} Release files in declared order.
 * @throws {Error} On an incompatible contract or invalid dependency graph.
 */
export function releaseFiles(manifest) {
  if (!hasFields(manifest, ['schema', 'version', 'installer', 'protocol', 'switchTypes', 'screens', 'experiences', 'generated', 'files']) ||
      manifest.schema !== 1 || manifest.version !== installer.version || manifest.installer !== 1 || manifest.protocol !== 'DWS4' ||
      manifest.screens !== 'named' ||
      !isUnique(manifest.experiences) || !manifest.experiences.includes('cisco') ||
      !manifest.experiences.every(value => ['cisco', 'mtr'].includes(value)) ||
      !isUnique(manifest.switchTypes) || !manifest.switchTypes.length || !manifest.switchTypes.every(key => switchTypes.includes(key)) ||
      !hasFields(manifest.generated, ['primary', 'node']) ||
      !hasMembers(manifest.generated.primary, generated.primary) || !hasMembers(manifest.generated.node, generated.node) ||
      !Array.isArray(manifest.files) || manifest.files.length > libraries.size + 2) {
    throw Error('Unsupported Blueprint runtime manifest.');
  }

  const modules = new Map();
  for (const file of manifest.files) {
    if (!hasFields(file, ['name', 'file', 'role', 'entry', 'imports']) ||
        modules.has(file.name) || file.file !== file.name + '.js' ||
        file.role !== (file.name === 'DWS_Node' ? 'node' : file.name === 'DWS_Navigator' ? 'shared' : 'primary') ||
        file.entry !== ['DWS_Core', 'DWS_Node'].includes(file.name) ||
        (!file.entry && !libraries.has(file.name)) || !isUnique(file.imports)) {
      throw Error('Invalid Blueprint runtime file declaration.');
    }
    modules.set(file.name, file);
  }
  if (!requiredModules.every(name => modules.has(name))) throw Error('Incomplete Blueprint runtime inventory.');

  const visited = new Set(), visiting = new Set();
  /** @param {object} file Reachable module. @returns {void} */
  function visit(file) {
    if (visiting.has(file)) throw Error('Circular Blueprint runtime import.');
    if (visited.has(file)) return;
    visiting.add(file);
    const required = ['xapi', ...(generated[file.role] ?? []).map(name => './' + name)];
    if (file.entry && modules.has('DWS_Navigator') && !file.imports.includes('./DWS_Navigator')) {
      throw Error('Missing Navigator dependency.');
    }
    if (file.entry && !required.every(path => file.imports.includes(path))) throw Error('Missing entry dependency.');
    for (const path of file.imports) {
      if (path === 'xapi' || (file.entry && required.includes(path))) continue;
      const target = typeof path === 'string' && path.startsWith('./') && modules.get(path.slice(2));
      if (!target || target.entry || (target.role !== file.role && target.role !== 'shared')) throw Error('Invalid Blueprint runtime import.');
      visit(target);
    }
    visiting.delete(file);
    visited.add(file);
  }
  visit(modules.get('DWS_Core'));
  visit(modules.get('DWS_Node'));
  if (visited.size !== modules.size) throw Error('Unreachable Blueprint runtime library.');
  return manifest.files;
}

/**
 * Limit RoomOS named imports and exports to JavaScript identifiers.
 * @param {object} node Acorn binding.
 * @returns {string} Binding name.
 * @throws {Error} For quoted names and unsupported binding forms.
 */
export function moduleBindingName(node) {
  if (node?.type !== 'Identifier') throw Error('Unsupported module binding.');
  return node.name;
}

/**
 * Inspect static module syntax without running downloaded code. Count import
 * tokens as well as declarations to reject dynamic imports and import.meta.
 * @param {string} source
 * @param {object} file Validated declaration.
 * @returns {{imports: object[], exports: Set<string>}}
 */
function inspectSource(source, file) {
  let importCount = 0;
  const { body } = parse(source, { sourceType: 'module', ecmaVersion: 'latest',
    onToken(token) { if (token.type.keyword === 'import') importCount++; },
  });
  const imports = [], exports = new Set();
  for (const node of body) {
    if (node.type === 'ImportDeclaration') {
      if (!node.specifiers.length || node.attributes?.length || node.specifiers.some(binding => binding.type === 'ImportNamespaceSpecifier')) {
        throw Error('Unsupported import in ' + file.file);
      }
      imports.push(node);
    } else if (node.type === 'ExportDefaultDeclaration') {
      exports.add('default');
    } else if (node.type === 'ExportNamedDeclaration' && !node.source) {
      for (const { exported } of node.specifiers) exports.add(moduleBindingName(exported));
      const declaration = node.declaration;
      if (declaration) {
        for (const { id } of declaration.declarations ?? [declaration]) {
          exports.add(moduleBindingName(id));
        }
      }
    } else if (node.type.startsWith('Export')) {
      throw Error('Unsupported re-export in ' + file.file);
    }
  }
  if (imports.length !== importCount || !hasMembers(imports.map(node => node.source.value), file.imports) ||
      !body.some(node => !['ImportDeclaration', 'EmptyStatement'].includes(node.type))) {
    throw Error('Incomplete or inconsistent imports in ' + file.file);
  }
  return { imports, exports };
}

/**
 * Verify the inventory, revision, source edges and named bindings as a unit.
 * @param {object[]} files Runtime sources sharing one manifest.
 * @throws {Error} If any source or dependency is inconsistent.
 * @returns {void}
 */
export function validatePackage(files) {
  const revision = files?.[0]?.revision;
  const manifest = files?.[0]?.manifest;
  const declarations = releaseFiles(manifest);
  if (!Array.isArray(files) || files.length !== declarations.length || typeof revision !== 'string' ||
      !/^(?:[a-f0-9]{40}|local-[a-f0-9]{64})$/.test(revision)) throw Error('Invalid Blueprint runtime revision.');
  const modules = new Map();
  for (const declaration of declarations) {
    const file = files.find(item => item?.name === declaration.file);
    if (!file || file.scope !== declaration.role || file.revision !== revision ||
        file.manifest !== manifest || typeof file.source !== 'string') throw Error('Incomplete Blueprint runtime package.');
    modules.set(declaration.name, inspectSource(file.source, declaration));
  }
  for (const { imports } of modules.values()) {
    for (const node of imports) {
      const path = node.source.value;
      // Generated records and RoomOS xapi have only a default export.
      const available = modules.get(path.slice(2))?.exports ?? new Set(['default']);
      for (const binding of node.specifiers) {
        const name = binding.type === 'ImportDefaultSpecifier' ? 'default' : moduleBindingName(binding.imported);
        if (!available.has(name)) throw Error('Missing export from ' + path);
      }
    }
  }
}

/**
 * Visit imports before their consumers in a validated role plan. Generated
 * records are leaves and xapi is supplied by RoomOS.
 * @param {object[]} files Files for a single codec.
 * @param {object} manifest Validated release declarations.
 * @returns {object[]} Save order ending with the active entry.
 */
export function stagingOrder(files, manifest) {
  const remaining = new Map(files.map(file => [file.name, file]));
  const ordered = [];
  /** @param {string} name Saved module name. @returns {void} */
  function visit(name) {
    const file = remaining.get(name + '.js');
    if (!file) return;
    remaining.delete(file.name);
    const declaration = manifest.files.find(item => item.name === name);
    for (const path of declaration?.imports ?? []) {
      if (path !== 'xapi') visit(path.slice(2));
    }
    ordered.push(file);
  }
  visit(files.find(file => file.active).name.slice(0, -3));
  if (remaining.size || ordered.length !== files.length) throw Error('Incomplete staging plan.');
  return ordered;
}

/** @param {string} name Saved macro name. @returns {boolean} Allowed for permanent Deployment saves. */
export function canSaveDeploymentMacro(name) {
  return requiredModules.includes(name) || libraries.has(name) || generated.primary.includes(name);
}
