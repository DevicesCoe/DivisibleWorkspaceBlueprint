import { isReleaseTag } from '../releases.js';

export const blueprintTags = Object.freeze(['divisible_workspace_blueprint', 'dws']);

export function missingBlueprintTags({ tags }) {
  const existing = new Set(tags.map((tag) => tag.trim().toLowerCase()));
  return blueprintTags.filter((tag) => !existing.has(tag));
}

export function blueprintVersionTag(releaseTag) {
  if (!isReleaseTag(releaseTag)) throw new Error('The verified Blueprint release has an invalid version.');
  return 'dws_version: ' + releaseTag.replace(/^v/, '');
}

export function isBlueprintVersionTag(tag) {
  return typeof tag === 'string' && /^dws_version:[ \t]*v?\d+\.\d+\.\d+$/i.test(tag.trim());
}

export function deploymentTagPatch(tags, versionTag) {
  const missing = missingBlueprintTags({ tags });
  const previous = tags.filter(isBlueprintVersionTag);
  if (previous.length && (previous.length !== 1 || previous[0] !== versionTag)) {
    return { op: 'replace', path: 'tags', value: [...tags.filter((tag) => !isBlueprintVersionTag(tag)), ...missing, versionTag] };
  }
  const additions = previous.length ? missing : [...missing, versionTag];
  if (additions.length) return { op: 'add', path: 'tags', value: additions };
}
