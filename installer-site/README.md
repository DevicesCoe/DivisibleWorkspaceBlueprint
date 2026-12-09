# Divisible Workspace Blueprint Installer

The web installer verifies a Blueprint release and guides you from Room Architecture through Installation Readiness, Deployment, and Verification. Start at Home, select your Room Architecture, confirm the physical installation is ready, and choose your installation workflow. The on-device Setup Wizard remains available for installations that use the existing Cloud or Premise guides.

## Run locally

```sh
npm ci
npm test
npm run dev
```

`npm run dev` fetches the official release catalog and assets when you enter Room Architecture, then serves them from the local dev server. If GitHub's anonymous API limit is exhausted, set `GITHUB_TOKEN` in the shell before starting the server; the token stays server-side. For offline work with two sample releases, use `npm run dev:fixtures`. To preview a packaged fixture build, run `npm run build:fixtures` followed by `npm run preview:fixtures`. Fixture builds go to `dist-fixtures/`.

The default installer address is `http://localhost:5180`. When local developer tools are installed, the bottom-right gear can skip pages or simulate equipment checks and deployment without hardware. The gear also opens the sample equipment screens for preview. Local tools live in the Git-ignored `.local/` directory.

## Installer workflow

1. **Select Room Architecture.** After **Start installation**, select a verified release, Two or Three rooms, and the Catalyst model. Current releases use Cisco Rooms and require RoomOS 11.31 or newer. Microsoft Teams Rooms is marked Future.
2. **Installation Readiness.** Choose the installed Codec model for the Primary Codec and each Node; Codec Pro G2 is selected by default. The page shows the wiring reference for each selected model, room count, and switch port count. The repository has diagrams for Codec EQ and Codec Pro G2; for Codec Pro, follow the applicable installation guide. Mixed Codec models have no combined repository diagram. Confirm peripheral wiring, camera and microphone placement, the display and HDMI distribution setup, USB availability, and that the Catalyst switch is factory fresh and powered down. The switch preparation step later uses a 4 GB FAT32 partition and places the matching `ciscortr.cfg` at the drive root. Booking Navigators stay disconnected from the Catalyst until prompted.
3. **Choose an installation workflow.** Pick **Cloud Workflow** to select Codecs in Collaboration Control Hub, or **Local Workflow** if you have their addresses and credentials. Both paths use the Room Architecture you selected.
4. **Cloud only: Webex Sign-In and local accounts.** Fetch the inventory and confirm **All devices are registered and ready** to unlock role selection. Assign one online Primary Codec and one online Node Codec per additional room. Offline devices appear for reference. Create dedicated accounts or choose **Use Existing Accounts** and enter credentials at Local Sign-In. Use **Check local administrators** to inspect the accounts on each Codec. This check is optional. If cloud account creation is unavailable, use Users in the Codec Web UI. RoomOS can require the acting administrator's own passphrase when creating another administrator. The installer holds Webex access for up to three hours, subject to the provider expiry.
5. **Local Sign-In.** Both workflows connect directly to each Codec on the same screen. Cloud Workflow uses the addresses and serial numbers selected in Collaboration Control Hub. Local Workflow asks you to enter them. Open the installer from a computer on the management network, trust each Codec HTTPS certificate in its Web UI, and allow browser local network access if prompted. The installer verifies serial numbers and administrator access. The current Blueprint runtime needs one common Node administrator account for the room macros, even when installer sign-ins use distinct credentials.
6. **Codec Validation.** Read the observed baseline and review any available corrections before approving them. The installer compares the selected Codec models with local readings and lets you update the selection if a Codec reports a different model.
7. **Switch Configuration.** Prepare a 4 GB FAT32 USB drive with the matching `ciscortr.cfg` at its root, then install that configuration with the Codecs off. The Primary Codec checks the Catalyst model, IOS XE version, management VLAN interface and room access port layout through RESTCONF. The switch certificate must be trusted by the Primary Codec and valid for `169.254.1.254`. Confirm the startup configuration save and let the installer recheck the switch. The existing Blueprint macro baseline still includes RoomOS `HttpClient AllowInsecureHTTPS` for the runtime assets; the installer's Catalyst validation and save requests explicitly require certificate validation.
8. **Deployment and Verification.** Review the settings, macros and projected capacity for every Codec. Capacity uses all macro source returned by RoomOS, with planned files replacing existing matching files. The installer counts UTF-8 bytes against 2 MiB and checks the 10 active macro limit. Confirm the deployment while the rooms are idle. With the Primary Room Navigator, exercise each listed Combine scenario and its following Split, then verify each resulting state in the installer. At the end of a verified Cloud Workflow deployment, choose **Add Tags & Finish** to apply both DWS tags and record the running release in `dws_version: <version>`, or choose **Skip & Finish**. Keep the room out of service until all Codecs report final Split and complete the applicable Presenter Track and on-site AV checks in the installation guide.

If a write or readback fails, use the per-Codec progress to identify the affected step, then inspect the device Web UI before retrying. Acknowledged changes may remain. Verify a new plan before repeating deployment. If the room state test fails, use the recovery action to request Split on the Primary Room Navigator, confirm there if prompted, and check every Codec before restarting the test.

The progress rail shows your current step. Fields marked with an asterisk are required. Choose **Continue** to advance or see which requirements are still incomplete. To change earlier choices, choose **Start over** and confirm the warning. This returns you to Home and clears the installer session. Changes already applied to Codecs or the Catalyst switch stay in place. The localhost developer gear can still simulate equipment readings and a deployment with sample releases.

## Configure Webex Sign-In

Register a temporary Webex integration named **Divisible Workspace Blueprint Installer (Local Test)** with these scopes.

- `spark-admin:devices_read` for device inventory and details.
- `spark-admin:devices_write` for applying `divisible_workspace_blueprint` and `dws` when requested and recording the verified `dws_version`.
- `spark:xapi_commands` for checking local administrator accounts and creating them when requested.
- `spark:people_read` for the signed-in name, email, and available profile photo.
- `spark-admin:organizations_read` for the signed-in organization name.

Register `http://localhost:5180/` as the exact redirect URI, including the trailing slash. The installer uses the Client ID for the Webex implicit flow. The token persists across reloads of the installer tab in `sessionStorage`. It expires after up to three hours or when Webex expires it, whichever is sooner. Signing out, starting over, finishing, or choosing Local Workflow clears the Cloud Workflow session.

For localhost, copy `.env.local.example` to the Git-ignored `.env.local` and set `VITE_WEBEX_CLIENT_ID` there. Restart `npm run dev`, open `http://localhost:5180/`, and choose Cloud Workflow. Webex blocks direct browser API calls from localhost, so the dev server forwards the installer's supported device API requests.

The installer requests all five scopes in one sign-in. If an older session lacks account permissions, choose **Sign in again** on the account bar to renew it. Open **Account** for the exact expiry times and sign-out.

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

## GitHub Pages build

Run `npm run build:pages` to package the read-only Pages build with the official stable release catalog. The manual **Build installer preview** workflow runs the same build and uploads `installer-preview` as an artifact. It can pass the repository Actions secret `WEBEX_CLIENT_ID` to Vite as `VITE_WEBEX_CLIENT_ID` at build time.

Testing takes place on localhost. The Pages integration will go through a future pull request to the main repository. Configure its hosted Webex redirect and integration when the publish destination is confirmed. Creating a Pages deployment workflow requires explicit approval.
