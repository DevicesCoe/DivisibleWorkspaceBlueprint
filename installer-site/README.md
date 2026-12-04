# Divisible Workspace Blueprint Installer

The web app includes the repository README, verifies the selected release, records prerequisite certifications, and checks the Primary Codec over a read-only connection before presenting room settings. The on-device Setup Wizard remains an independent installation path.

## Run locally

```sh
npm ci
npm test
npm run dev
```

`npm run dev` uses two sample releases for offline work. To browse official releases on localhost, run `npm run dev:releases`. It downloads and verifies the release assets at startup and serves them locally. To preview a packaged fixture build, run `npm run build:fixtures` followed by `npm run preview:fixtures`. Fixture builds go to `dist-fixtures/`.

The default installer address is `http://localhost:5180`. When local developer tools are installed, the bottom-right gear can skip pages or simulate equipment checks and deployment without hardware. Use **Prerequisites** to select the room layout and certify the sample checklist before simulating a deployment. Local tools live in the Git-ignored `.local/` directory.

## Prepare the room

Select and verify the release on **Prerequisites** before certifying the checklist or signing in to a codec. For the built-in official releases, the installation guides, hardware references, and switch files link to the selected release’s source revision. Use the wiring diagram for the chosen topology and provision the Catalyst from the matching `ciscortr.cfg`. Save its running configuration to startup config. Review the checklist again when changing releases.

- **Cloud or Hybrid**. Create the Control Hub baseline template, register the codecs in their workspaces, then apply the template and create the local Node administrator account on each Node.
- **Premise**. Register the codecs with the deployment’s call-control system. Create the local administrator account on each Node and apply the baseline settings from the codec Web UI.

Review each prerequisite and select its certification after completing the work or checking it on site. Continue and confirm that the certifications are accurate. If the Primary Codec cannot read switch status, the installer uses the switch certification already supplied. A detected failure requires correction before deployment.

Open the installer from a computer that can reach every codec. The codec Web UI links open each device’s HTTPS page so you can verify its identity and establish certificate trust. Allow local-network access if the browser prompts. Enter the expected serial number and local administrator credentials. Disconnect closes the Primary session and clears sign-in credentials from the installer.

## Review, deploy and recover

**Verify and review** checks the Node identities and reads Catalyst IOS XE status through the Primary Codec. Review existing macros, the selected release and the proposed settings and macro changes per codec. Generated previews redact Node and switch credentials and the Advanced Settings PIN.

In a deployment-enabled build, verify that every room is idle, confirm **Deploy**, and keep the installer open. The installer rechecks the release, endpoints and required settings, reads back staged files, and then verifies Split on each codec after restarting its macro runtime. An active Setup Wizard or an existing combined room requires attention in the codec UI first. The on-device Setup Wizard remains a separate installation option. Use its installation guide and prerequisites when choosing that path.

If a deployment stops, use **Last deployment attempt** to identify the affected codec and stage. Inspect the relevant codec Web UI, correct the reported condition and return to **Configuration** to verify the equipment again before retrying. Already acknowledged changes may remain on the codecs. Keep the room out of service until every codec reports Split and the applicable post-install checks pass. Configure Presenter Track on the Primary Codec for presenter-based camera automation and verify the room’s controls and AV behavior against the installation guide.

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

The installer offers up to five compatible stable releases from 0.10 onward, newest by publication date. **Explore older releases** opens GitHub in a new tab and keeps the current selection. The official `DevicesCoe/DivisibleWorkspaceBlueprint` releases 0.10.3, 0.10.2, and 0.10.1 use their published, commit-pinned macro files with a generated manifest and pre-recorded SHA-256 digests. The 0.9.x series uses the legacy `DWS_AZM_Lib.js` audio module and requires a different installer payload. Other releases need the attached manifest and assets. A supported release with incomplete or altered assets fails packaging.

## GitHub Pages preview

Run `npm run build:pages` to build the read-only GitHub Pages preview with the official stable release catalog. The output in `dist/` includes `.nojekyll` and is ready to publish at the root of a dedicated `gh-pages` branch. In the publishing repository’s Pages settings, select **Deploy from a branch**, then **gh-pages** and **/(root)**. The application, release catalog and installer assets load from the published site’s own origin.

After publication, verify the default release and an older release from the public URL, then check read-only access to a lab Primary Codec from that origin. Before enabling public deployment, verify both room layouts on lab hardware, including Node 2 recovery for Three Way and the observed Split and post-install checks. Use a standard publisher-configured build on a secure lab origin to exercise deployment.
