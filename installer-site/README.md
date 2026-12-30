# Divisible Workspace Blueprint Installer

[Launch Web Installer](https://devicescoe.github.io/DivisibleWorkspaceBlueprint/)

See the [Blueprint](../README.md) for supported equipment, Webex permissions, wiring diagrams and installation guides.

## Production build

Use Node.js 24 and run `npm ci` in `installer-site/`. Run `npm run check:release` to verify the tracked files and runtime package. The [pull request check](../.github/workflows/check-installer.yml) runs `npm run build:check` without production settings. Discard its output after verification.

The [official build](../.github/workflows/build-official-installer.yml) runs manually on `DevicesCoe/DivisibleWorkspaceBlueprint` at `main`. GitHub Actions supplies the full commit SHA and maps the following repository settings into `npm run build:official`.

| Setting | Value |
|---|---|
| Variable `INSTALLER_URL` | `https://devicescoe.github.io/DivisibleWorkspaceBlueprint/` including the trailing slash |
| Secret `WEBEX_CLIENT_ID` | Public Client ID of the Divisible Workspace Blueprint Installer integration with that redirect URI |
| Secret `APTABASE_EU` | Approved browser App Key for installer analytics |

These values are visible in the browser. Never include a client secret, access token or administrative key. The installer fetches the manifest and runtime sources at the build commit and verifies their digest before deployment. The artifact contains only `dist/`. Building it does not publish the site.
