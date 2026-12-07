# Divisible Workspace Blueprint Installer

The web installer verifies a Blueprint release and guides you from Room Architecture through Deployment and Verification. Start at Home, select your Room Architecture, and choose your installation workflow. The on-device Setup Wizard remains available for installations that use the existing Cloud or Premise guides.

## Run locally

```sh
npm ci
npm test
npm run dev
```

`npm run dev` uses two sample releases for offline work. To browse official releases on localhost, run `npm run dev:releases`. It downloads and verifies the release assets at startup and serves them locally. To preview a packaged fixture build, run `npm run build:fixtures` followed by `npm run preview:fixtures`. Fixture builds go to `dist-fixtures/`.

The default installer address is `http://localhost:5180`. When local developer tools are installed, the bottom-right gear can skip pages or simulate equipment checks and deployment without hardware. The gear also opens the sample equipment screens for preview. Local tools live in the Git-ignored `.local/` directory.

## Installer workflow

1. **Select Room Architecture and choose a workflow.** After **Start installation**, select a verified release, Two or Three rooms, and the Catalyst model. Current releases use Cisco Rooms and require RoomOS 11.31 or newer. Microsoft Teams Rooms is marked Future. Continue and pick **Cloud Workflow** to select Codecs in Collaboration Control Hub, or **Local Workflow** if you have their addresses and credentials. Both paths use the Room Architecture you selected.
2. **Cloud only: Webex Sign-In and account checks.** Fetch the inventory, assign one Primary Codec and one Node Codec per additional room, and verify active local administrator accounts. If cloud account creation is unavailable, use Users in the Codec Web UI and check again. RoomOS can require the acting administrator's own passphrase when creating another administrator. The installer holds Webex access for up to three hours, subject to the provider expiry.
3. **Local Sign-In.** Both workflows connect directly to each Codec on the same screen. Cloud Workflow uses the addresses and serial numbers selected in Collaboration Control Hub. Local Workflow asks you to enter them. Open the installer from a computer on the management network, trust each Codec HTTPS certificate in its Web UI, and allow browser local network access if prompted. The installer verifies serial numbers and administrator access. The current Blueprint runtime needs one common Node administrator account for the room macros, even when installer sign-ins use distinct credentials.
4. **Component Confirmation and Codec Validation.** Inspect the installed hardware, wiring, switch USB preparation, and any Booking Navigators. Read the observed baseline and review any available corrections before approving them. The installer compares the chosen Codec models with the local readings.
5. **Switch Configuration.** Install the matching `ciscortr.cfg` from USB. The Primary Codec checks the Catalyst model, IOS XE version, management VLAN interface and room access port layout through RESTCONF. The switch certificate must be trusted by the Primary Codec and valid for `169.254.1.254`. Confirm the startup configuration save and let the installer recheck the switch. The existing Blueprint macro baseline still includes RoomOS `HttpClient AllowInsecureHTTPS` for the runtime assets; the installer's Catalyst validation and save requests explicitly require certificate validation.
6. **Deployment and Verification.** Review the settings, macros and projected capacity for every Codec. Capacity uses all macro source returned by RoomOS, with planned files replacing existing matching files. The installer counts UTF-8 bytes against 2 MiB and checks the 10 active macro limit. Confirm the deployment while the rooms are idle. With the Primary Room Navigator, exercise each listed Combine scenario and its following Split, then verify each resulting state in the installer. Keep the room out of service until all Codecs report final Split and complete the applicable Presenter Track and on-site AV checks in the installation guide.

If a write or readback fails, use the per-Codec progress to identify the affected step, then inspect the device Web UI before retrying. Acknowledged changes may remain. Verify a new plan before repeating deployment. If the room state test fails, use the recovery action to request Split on the Primary Room Navigator, confirm there if prompted, and check every Codec before restarting the test.

The progress rail shows your current step. Use **Continue** to advance. To change earlier choices, choose **Restart installation** and confirm the warning. This returns you to Home and clears the installer session. Changes already applied to Codecs or the Catalyst switch stay in place. The localhost developer gear can still simulate equipment readings and a deployment with sample releases.

## Configure Webex Sign-In

Register a Webex integration with `spark-admin:devices_read`, `spark-admin:devices_write` and `spark:xapi_commands`. Register each exact installer URL, including the trailing slash when present. Webex requires the integration secret during the Authorization Code with PKCE exchange. For localhost, register `http://localhost:5180/` exactly, including its trailing slash. Copy `.env.local.example` to the Git ignored `.env.local` and set `WEBEX_CLIENT_ID` and `WEBEX_CLIENT_SECRET` there. Use owner-only file permissions and restart `npm run dev` or `npm run dev:releases` after updating the values. Open the installer at that address and choose Cloud Workflow. The dev server handles the code exchange and forwards only the Webex device operations used by the installer because Webex blocks direct browser API calls from localhost. Only the client ID goes to the browser.

For a hosted build, set these public build values:

- `VITE_WEBEX_CLIENT_ID`, the integration's public client ID.
- `VITE_WEBEX_REDIRECT_URIS`, a comma separated list of exact installer redirect URLs.
- `VITE_WEBEX_TOKEN_BROKER`, the HTTPS endpoint of the code exchange service.

The reference exchange service is `server/webex-token.mjs`. Set `WEBEX_CLIENT_ID`, `WEBEX_CLIENT_SECRET` and `WEBEX_REDIRECT_URIS` in the service's private environment and run it behind an HTTPS reverse proxy at `/webex/token`. It binds to loopback and accepts only the configured installer origins and redirect URLs. Configure the proxy's request limits and keep authorization codes, verifiers and token responses out of request logging. The service returns only the access token and capped lifetime. Use Local Workflow to sign in to the Codecs directly when Webex Sign-In is unavailable.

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
