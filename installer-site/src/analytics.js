import { codecModelsForExperience } from './device.js';
import { supportedSwitches } from './prerequisites.js';

// Only picker values cross this boundary. Never forward installer state to the SDK.
function selections({ topology, experience, displays, switchModel, codecModels, workflow }) {
  if (!['two-way', 'three-way'].includes(topology) || !['cisco', 'mtr'].includes(experience) ||
      !['1', '2'].includes(displays) || !['cloud', 'local'].includes(workflow) ||
      !supportedSwitches(topology).some(([model]) => model === switchModel)) return;
  const count = topology === 'three-way' ? 3 : 2;
  const models = codecModelsForExperience(experience);
  if (!Array.isArray(codecModels) || codecModels.length !== count ||
      ![...codecModels].every(model => models.includes(model))) return;

  return Object.freeze({
    room_count: count,
    primary_codec: codecModels[0],
    node_1_codec: codecModels[1],
    ...(count === 3 && { node_2_codec: codecModels[2] }),
    screen_configuration: displays === '1' ? 'single' : 'dual',
    experience,
    switch_model: switchModel,
    workflow,
  });
}

export function installerAnalytics({ appKey, installerUrl, page }, loadSdk = () => import('@aptabase/web')) {
  if (!/^A-(EU|US)-[a-zA-Z0-9]+$/.test(appKey) || page.protocol !== 'https:' ||
      page.origin + page.pathname !== installerUrl ||
      /(^|\.)localhost\.?$|^127\.|^\[::1\]$/.test(page.hostname) ||
      /[?#&](access_token|code|error|state)=/.test(page.search + page.hash)) return;

  let sdk;
  async function send(name, props) {
    try {
      sdk ??= loadSdk().then(module => {
        module.init(appKey);
        return module;
      });
      const { trackEvent } = await sdk;
      await trackEvent(name, props);
    } catch {
      // Delivery is best effort. Never block installation or replay missed events.
    }
  }

  return function installationStarted(values) {
    const props = selections(values);
    if (!props) return;
    void send('installation_started', props);

    // Aptabase counts each choice by event name. Only the milestones carry the full snapshot.
    void send(props.room_count === 2 ? 'Rooms · Two-Way' : 'Rooms · Three-Way');
    void send('Primary · ' + props.primary_codec);
    void send('Node 1 · ' + props.node_1_codec);
    if (props.room_count === 3) void send('Node 2 · ' + props.node_2_codec);
    void send(props.screen_configuration === 'single' ? 'Screen · Single Display' : 'Screen · Dual Display');
    void send(props.experience === 'cisco' ? 'Experience · Cisco Rooms' : 'Experience · Microsoft Teams Rooms');
    void send('Switch · ' + props.switch_model);
    void send(props.workflow === 'local' ? 'Workflow · Local' : 'Workflow · Cloud');

    let validated = false;
    return function installationValidated() {
      if (validated) return;
      validated = true;
      void send('installation_validated', props);
    };
  };
}
