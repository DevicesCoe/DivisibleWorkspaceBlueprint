## Divisible Workspace Blueprint

**[Launch Web Installer](https://devicescoe.github.io/DivisibleWorkspaceBlueprint/)**

The Divisible Workspaces Blueprint provides a drastically simplified installation for two-way and three-way combinable workspaces while leveraging Cisco Pro Series Microphones. This solution leverages the flexibility and customization capabilities within Room OS on Cisco Video Devices to provide a simplified **"art of the possible"** blueprint. 

Important Considerations:
- All Macros are considered **Custom Code** and are <ins>**NOT**</ins> supported by Cisco through the Technical Assistance Center (TAC).
- The Divisible Workspace Blueprint is provided **AS IS**, please reference the license included in this repository.

The solution leverages the following: 
- Cisco Codec EQ, Codec Pro, Codec Pro G2
- Cisco Table or Ceiling Microphone Pros (up to 8)
- Cisco Quad Cameras and Room Vision PTZs
- Cisco Ceiling Speaker Pro
- Cisco Catalyst 9K Series Switches (**Minimum Switch Software: IOS XE 17.15**)
- Third Party HDMI Distribution Amplifiers

| Minimum RoomOS Version | Room OS (Cloud) | Room OS (Premise) | Microsoft Teams Room |
|:-----------------------|:------------|:------------|:--------------------------|
| 27.1.1 | ✅ Yes      | ✅ Yes      | ✅ Yes                    | ✅ Yes     |

### Please join this Webex messaging space for best effort and community level support: https://eurl.io/#nakTe_Vn3

---
## Key Terminology
| **Term** | **Definition** |
|---|---|
| Primary / Primary Codec | References the codec/workspace that provides the main control for all Divisible state changes. |
| Node / Node Codec | References the codec/workspace that will **not** have an active role in a combined state. |
| AV Integrator Option Key | References the add on license for the Codec EQ that enables Audio Console and advanced xAPIs for audio. |
| Audience Camera | Refers to the Quad Camera at the front of each room. |
| Presenter Camera | Refers to the Speaker Tracking enabled PTZ camera in each room. |
| Automation Mode | Refers to the automatic compositing/switching of the front of room audience cameras based on microphone activity. |
| Presenter Reinforcement | Describes the use of amplified speakers to project a presenter's audio into the same room they are being captured from. | 

| **File** | **Purpose** |
|---|---|
| [manifest.json](macros/manifest.json) | Lists the macro package version, each file’s codec role and dependencies, and the records the web installer generates. |
| [DWS_Core.js](macros/DWS_Core.js) | Runs on the Primary Codec. Coordinates startup, settings, calls, and requests to combine or split workspaces. |
| [DWS_Node.js](macros/DWS_Node.js) | Runs on each Node Codec. Applies commands from the Primary, manages local displays and standby, and restores settings when rooms split. |
| [DWS_Navigator.js](macros/DWS_Navigator.js) | Shared by the Primary and Nodes. Checks peripheral connections for IP address conflicts and restarts affected devices when needed. |
| [DWS_Workspace.js](macros/DWS_Workspace.js) | Coordinates Combine and Split on the Primary, checks participating Nodes, and resumes interrupted operations. |
| [DWS_Communication.js](macros/DWS_Communication.js) | Lets the Primary check Node activity, send commands, and confirm that each Node responded. |
| [DWS_Switch.js](macros/DWS_Switch.js) | Lets the Primary change and verify Catalyst switch port VLAN assignments during Combine and Split. |
| [DWS_Peripherals.js](macros/DWS_Peripherals.js) | Lets the Primary verify that microphones and Room Navigators connect to the expected codec during Combine and Split. |
| [DWS_Storage.js](macros/DWS_Storage.js) | Saves and verifies the Primary’s configuration, workspace state, and recovery checkpoints. |
| [DWS_UI.js](macros/DWS_UI.js) | Creates and updates the Primary’s Room Navigator panels for room controls, settings, and calls. |
| [DWS_Images.js](macros/DWS_Images.js) | Supplies icons for the Primary’s Room Navigator controls. |
| [DWS_Audio.js](macros/DWS_Audio.js) | Monitors microphone levels by zone on the Primary and reports which zone has speech activity. |
| [DWS_AudioRouting.js](macros/DWS_AudioRouting.js) | Configures audio routing, Presenter Reinforcement, and microphone monitoring on the Primary. |
| [DWS_Camera.js](macros/DWS_Camera.js) | Controls camera selection and Presenter Track on the Primary. Uses microphone activity to select and combine camera views. |
| DWS_Config.js | The web installer generates this file for the Primary Codec. It stores the room layout, Node assignments, switch settings, and audio options. |
| DWS_State.js | The web installer generates a copy for each codec. It records each codec’s workspace state and the information it needs to recover after a restart. |
| [ciscortr.cfg](#switch-configuration-files) | Configures the Catalyst switch for the selected switch model and Two-Way or Three-Way layout. |
| [DWS_Validation.js](macros/DWS_Validation.js) | Template for temporary Cloud Workflow macros that verify access between codecs and check the Catalyst switch configuration. |
---

## Supported Hardware

This blueprint has been validated with following Codecs:
- Codec Pro
- Codec Pro G2
- Codec EQ (AV Integrator license required on Primary)

The following Cameras have been validated:
- Cisco Quad Camera
- Cisco Room Vision PTZ
- Cisco PTZ4K

The following Microphones have been validated:
- Cisco Table Microphone Pro
- Cisco Ceiling Microphone Pro

The following models (SKUs) of switches have been validated:
- C9200CX-8P-2X2G-E
- C9200CX-12P-2X2G-E
- C9200L-24P-4G-E
- C9200L-48P-4G-E
- C9300L-24P-4G-E
- C9300L-48P-4G-E
- C9200-24P-E
- C9200-48P-E
- C9300-24P-E
- C9300-48P-E

The blueprint supports the Cisco Ceiling Speaker Pro:
- Ceiling Speaker Pro is **NOT** supported on Codec Pro G1
- Max of 8 Ceiling Speaker Pro total for all spaces in EQ based deployments
- Max of 16 Ceiling Speaker Pro total for all spaces in Pro G2 based deployments

**Minimum Switch Software: IOS XE 17.15**

## Permission Scopes

The Divisible Workspace Blueprint installer requests six Webex OAuth scopes for Cloud Workflow. You will require a user with the **Full Admin** role to authorize the installer integration. 

| Scope | What the installer uses it for |
|--- | --- |
| spark-admin:devices_read | List organization devices, read device details, and verify device configurations. |
| spark-admin:devices_write | Update device configurations and apply blueprint device tags when requested. |
| spark:xapi_commands | Run RoomOS commands for local account management, Catalyst checks, and macro deployment. |
| spark:xapi_statuses | Read Codec, camera, and peripheral status. |
| spark:people_read | Read the signed-in user’s name and email |
| spark-admin:organizations_read | Look up the signed-in user’s organization name. |

Local Workflow uses direct Codec sign-in and needs no Webex scopes.

## Bill of Materials

These Bill of Materials are provided as STARTING POINTS only. They have not been validated for cables, colors, mounting options, etc. You may be required to modify these to fit your specific requirements. Responsibility for incorrect, invalidate or incomplete orders based on these provided configurations rests solely on the end customer / partner / AV integrator. 

You can import these files directly into Cisco Commerce Workspace (CCW) and modify as required.

#### Bill of Material Examples
| Codec | # of Rooms | Link to BOM | 
|---|---|---|
| Codec EQ | Two Way | [BOM](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/bom/2W-KitEQ.xlsx) |
| Codec EQ | Three Way | [BOM](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/bom/3W-KitEQ.xlsx) |
| Codec Pro G2 | Two Way | [BOM](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/bom/2W-ProG2.xlsx) |
| Codec Pro G2 | Three Way | [BOM](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/bom/3W-ProG2.xlsx) |

## Wire Diagrams

These tables provides the supported combinations of codecs and number of secondary displays and their respective wiring diagram.

### Two Way Wiring Diagrams
| Codec | Port Count | Room OS | Microsoft Teams Rooms | Zoom Signed In |
|---|---|---|---|---|
| Codec EQ | 8 Port | [Room OS](wire-diagrams/2W-EQ-8P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-EQ-8P-ZM.pdf) |
| Codec EQ | 12 Port | [Diagram](wire-diagrams/2W-EQ-12P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-EQ-12P-ZM.pdf) |
| Codec EQ | 24 Port | [Diagram](wire-diagrams/2W-EQ-24P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-EQ-24P-ZM.pdf) |
| Codec EQ | 48 Port | [Diagram](wire-diagrams/2W-EQ-48P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-EQ-48P-ZM.pdf) |
| Codec Pro G1 | 8 Port | [Diagram](wire-diagrams/2W-G1-8P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-G1-8P-ZM.pdf) |
| Codec Pro G1 | 12 Port | [Diagram](wire-diagrams/2W-G1-12P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-G1-12P-ZM.pdf) |
| Codec Pro G1 | 24 Port | [Diagram](wire-diagrams/2W-G1-24P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-G1-24P-ZM.pdf) |
| Codec Pro G1 | 48 Port | [Diagram](wire-diagrams/2W-G1-48P.pdf) | Not Supported | [Diagram](wire-diagrams/2W-G1-48P-ZM.pdf) |
| Codec Pro G2 | 8 Port | [Diagram](wire-diagrams/2W-G2-8P.pdf) | [Diagram](wire-diagrams/2W-G2-8P-MTR.pdf) | [Diagram](wire-diagrams/2W-G2-8P-MTR.pdf) |
| Codec Pro G2 | 12 Port | [Diagram](wire-diagrams/2W-G2-12P.pdf) | [Diagram](wire-diagrams/2W-G2-12P-MTR.pdf) | [Diagram](wire-diagrams/2W-G2-12P-MTR.pdf) |
| Codec Pro G2 | 24 Port | [Diagram](wire-diagrams/2W-G2-24P.pdf) | [Diagram](wire-diagrams/2W-G2-24P-MTR.pdf) | [Diagram](wire-diagrams/2W-G2-24P-MTR.pdf) |
| Codec Pro G2 | 48 Port | [Diagram](wire-diagrams/2W-G2-48P.pdf) | [Diagram](wire-diagrams/2W-G2-48P-MTR.pdf) | [Diagram](wire-diagrams/2W-G2-48P-MTR.pdf) |

### Three Way Wiring Diagrams
| Codec | Port Count | Room OS | Microsoft Teams Rooms | Zoom Signed In |
|---|---|---|---|---|
| Codec EQ | 12 Port | [Diagram](wire-diagrams/3W-EQ-12P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-EQ-12P-ZM.pdf) |
| Codec EQ | 24 Port | [Diagram](wire-diagrams/3W-EQ-24P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-EQ-24P-ZM.pdf) |
| Codec EQ | 48 Port | [Diagram](wire-diagrams/3W-EQ-48P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-EQ-48P-ZM.pdf) |
| Codec Pro G1 | 12 Port | [Diagram](wire-diagrams/3W-G1-12P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-G1-12P-ZM.pdf) |
| Codec Pro G1 | 24 Port | [Diagram](wire-diagrams/3W-G1-24P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-G1-24P-ZM.pdf) |
| Codec Pro G1 | 48 Port | [Diagram](wire-diagrams/3W-G1-48P.pdf) | Not Supported | [Diagram](wire-diagrams/3W-G1-48P-ZM.pdf) |
| Codec Pro G2 | 12 Port | [Diagram](wire-diagrams/3W-G2-12P.pdf) | [Diagram](wire-diagrams/3W-G2-12P-MTR.pdf) | [Diagram](wire-diagrams/3W-G2-12P-MTR.pdf) |
| Codec Pro G2 | 24 Port | [Diagram](wire-diagrams/3W-G2-24P.pdf) | [Diagram](wire-diagrams/3W-G2-24P-MTR.pdf) | [Diagram](wire-diagrams/3W-G2-24P-MTR.pdf) |
| Codec Pro G2 | 48 Port | [Diagram](wire-diagrams/3W-G2-48P.pdf) | [Diagram](wire-diagrams/3W-G2-48P-MTR.pdf) | [Diagram](wire-diagrams/3W-G2-48P-MTR.pdf) |

### Switch Configuration Files
Download the switch configuration based on your design: 

| **Switch Model** | Two Way | Three Way |
|---|---|---|
| C9200CX-8P-2X2G-E | [ciscortr.cfg](switch-configs/2Way/C9200CX-8P/ciscortr.cfg) | Not supported |
| C9200CX-12P-2X2G-E | [ciscortr.cfg](switch-configs/2Way/C9200CX-12P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9200CX-12P/ciscortr.cfg) |
| C9200L-24P-4G-E | [ciscortr.cfg](switch-configs/2Way/C9200L-24P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9200L-24P/ciscortr.cfg) |
| C9200-24P-E| [ciscortr.cfg](switch-configs/2Way/C9200-24P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9200-24P/ciscortr.cfg) |
| C9300L-24P-4G-E | [ciscortr.cfg](switch-configs/2Way/C9300L-24P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9300L-24P/ciscortr.cfg) |
| C9300-24P-E | [ciscortr.cfg](switch-configs/2Way/C9300-24P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9300-24P/ciscortr.cfg) |
| C9200L-48P-4G-E | [ciscortr.cfg](switch-configs/2Way/C9200L-48P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9200L-48P/ciscortr.cfg) |
| C9200-48P-E | [ciscortr.cfg](switch-configs/2Way/C9200-48P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9200-48P/ciscortr.cfg) |
| C9300L-48P-4G-E | [ciscortr.cfg](switch-configs/2Way/C9300L-48P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9300L-48P/ciscortr.cfg) |
| C9300-48P-E | [ciscortr.cfg](switch-configs/2Way/C9300-48P/ciscortr.cfg) | [ciscortr.cfg](switch-configs/3Way/C9300-48P/ciscortr.cfg) |
 
---
## User Guide

Access the end user documentation here: [End User Guide](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/EndUserGuide.pdf)
  
---

## Administrator Guide

Access the end user documentation here: [Admin Guide](https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/AdministratorGuide.pdf)
  
---
## FAQ
**Is this a Cisco TAC supported deployment?**
- **No.** This repository is a custom blueprint and is not supported through Cisco Technical Assistance Center. Implementation, troubleshooting and support is the express responsibility of the end customer and/or AV Integrator.

**Do I need the AV Integrator Option Key / License?**
- Yes! You will require the AV Integrator Option Key to be purchased and installed on the **Primary** Codec EQ. It is not required on any node Codec EQs. This is **not** required for Codec Pro/Pro G2 (as this functionality is already included).

**How many Microphone Pros (Ceiling and Table) can I use in each room?**
- Combined mode operation can support a maximum of 8 microphones. They can be split amongst either room during split operation in any variation.

**How many Ceiling Speaker Pros can I use in each room?**
- Combined mode operation can support a maximum of 8 speakers on EQ and 16 on Codec Pro G2. They can be split amongst either room during split operation in any variation.

**Can I use Third Party IP Microphones instead of Cisco Ceiling or Table Mic Pro with this blueprint?**
- The blueprint provides support for **only** Cisco Pro Series Microphones as **audience** microphones. Third party audio support is limited to presenter use cases and must leverage USB or Analog.

**How many divisible spaces can I combine with this blueprint?**
- This blueprint is specifically designed to support two and three way divisible spaces only.

**Is the blueprint compatible with "Cinematic Meeting" features such as Cross View, Dual PTZ speaker tracking or Extended Speaker Mode?**
- The use of multi-camera cinematic features have not been validated with this blueprint. 

**Does this blueprint support Amplified Audio (in addition to the Quad Camera speakers)?**
- Yes! The use of amplified audio output from the codecs is supported via the Ceiling Speaker Pro (recommended) as well through third party systems over USB and Analog outputs.

**Does the blueprint support in room lift / speaker reinforcement scenarios?**
- Yes! The Blueprint supports presenter reinforcement directly. All configurations are automatically applied when reinforcement is selected during install or enabled via Advanced Settings post deployment.

**Where is the Partition Sensor?**
- This blueprint does not leverage a partition sensor. The Combine/Split operation is manually controlled by the end user.

**Can you help me make this do "X"?**
- Any additional capabilities would require you or your AV Integrator to make **and** support any required modifications to the provided examples.