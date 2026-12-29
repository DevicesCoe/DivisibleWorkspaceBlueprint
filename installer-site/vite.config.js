import { defineConfig } from 'vite';
import { readRuntime, validationTemplate } from './scripts/runtime-inputs.mjs';

const installerUrl = 'https://devicescoe.github.io/DivisibleWorkspaceBlueprint/';

export function officialRevision(env) {
  if (env.GITHUB_ACTIONS === 'true' && (env.GITHUB_REPOSITORY !== 'DevicesCoe/DivisibleWorkspaceBlueprint' ||
      env.GITHUB_REF !== 'refs/heads/main')) throw Error('Official builds require upstream main.');
  if (!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '')) throw Error('Expected a full GITHUB_SHA for the official build.');
  if (env.VITE_INSTALLER_URL !== installerUrl) throw Error('Check the official INSTALLER_URL.');
  if (!env.VITE_WEBEX_CLIENT_ID?.trim()) throw Error('Set WEBEX_CLIENT_ID for the official build.');
  return env.GITHUB_SHA;
}

export async function buildSettings({ command, mode }, localWebex = false, codecDetails = false) {
  const official = command === 'build' && mode === 'official';
  const revision = official ? officialRevision(process.env) : '';
  return {
    define: {
      'import.meta.env.BLUEPRINT_BUILD_SHA': JSON.stringify(revision),
      'import.meta.env.BLUEPRINT_PACKAGE_REVISION': JSON.stringify(command === 'build' ? (await readRuntime()).revision : ''),
      'import.meta.env.BLUEPRINT_VALIDATION': JSON.stringify(validationTemplate),
      'import.meta.env.BLUEPRINT_LOCAL_WEBEX': JSON.stringify(localWebex),
      'import.meta.env.BLUEPRINT_LOCAL_CODEC_DETAILS': JSON.stringify(Boolean(codecDetails)),
    },
    base: './',
    publicDir: '.generated-public',
  };
}

export default defineConfig(({ command, mode }) => {
  if (command !== 'build' || !['official', 'check'].includes(mode)) throw Error('Use a release build script.');
  return buildSettings({ command, mode });
});
