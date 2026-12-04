# Divisible Workspace Blueprint Installer

The web app includes the repository README, records prerequisite certifications, verifies the Primary Codec over a read-only connection, and then presents room settings and release selection. The on-device Setup Wizard remains an independent installation path.

## Run locally

```sh
npm ci
npm test
npm run dev
```

Development uses two clearly labeled sample releases. To preview a packaged build of those fixtures, run `npm run build:fixtures` followed by `npm run preview:fixtures`. Fixture builds go to `dist-fixtures/`.

When local developer tools are installed, the bottom-right gear appears on every localhost fixture page. It can skip pages or simulate Primary Codec, Node Codec, and switch checks. Local tools are loaded from the Git-ignored `.local/` directory.

The codec Web UI link opens the endpoint's HTTPS page for certificate trust. Connect from a computer on the codec's network with a RoomOS administrator account and the expected serial number. Allow local-network access if the browser prompts. Disconnect closes the read-only session and clears the sign-in fields.

**Verify and review** matches each Node Codec against its expected serial and reads Catalyst IOS XE status through the Primary Codec. If switch status is unavailable, the review shows the installer’s earlier switch certification. The review lists existing Blueprint macros and proposed settings and macro changes for each codec. Generated previews redact credentials and the Advanced Settings PIN.

## Build from published releases

Set `DWS_RELEASE_REPO` to the GitHub repository that publishes supported Blueprint installer releases. Set `GITHUB_TOKEN` in the build environment if release access or API limits require it. Run `npm run build` to generate the site in `dist/`. A build with no publisher configured shows an empty release catalog.

Each compatible stable release attaches `release-manifest.json` and the four named JavaScript assets below. The release tag and asset SHA-256 digests must match GitHub release metadata. The manifest declares the codec scope of each macro. The installer verifies the same-origin assets again before marking a selection verified.

```json
{
  "version": 1,
  "tag": "v1.2.3",
  "files": [
    { "name": "DWS_Core.js", "scope": "primary" },
    { "name": "DWS_Audio.js", "scope": "primary" },
    { "name": "DWS_Images.js", "scope": "primary" },
    { "name": "DWS_Node.js", "scope": "node" }
  ]
}
```

The build excludes drafts, prereleases, and releases without an installer manifest. A release with an installer manifest and incomplete or altered assets fails packaging.
