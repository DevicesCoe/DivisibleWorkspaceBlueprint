/*========================================================================//
This file is part of the Divisible Workspace Blueprint deployment

Macro Author:  
Mark Lula
Cisco Systems

Contributing Engineers:
Svein Terje Steffensen
Robert(Bobby) McGonigle Jr
Chase Voisin
William Mills
Community Contributors

Complete details for this macro are available on Github:
https://cs.co/dwsblueprint

//=========================================================================//
//                    **** DO NOT EDIT BELOW HERE ****                     //
//=========================================================================*/

/**
 * Primary Room Navigator controls for the Divisible Workspace Blueprint.
 * createUI owns panel availability and verifies writes. Workspace owns selection.
 * Core owns call generations, settings sessions and event dispatch.
 * @module DWS_UI
 */

import IMAGES from './DWS_Images';

/**
 * @typedef {object} PendingPair
 * @property {function(): (boolean|undefined)} readEnabled Verified routing, or unknown.
 * @property {boolean} [revealing] Allow taps while the visible action is being verified.
 * @property {boolean} [retry] Recheck both locations on the next attempt.
 * @property {number} [revision] Last verified feedback generation for this pair.
 */

/**
 * @typedef {object} ControlButton
 * @property {string} PanelId Base ID used by the template.
 * @property {string} scopedId Panel ID for this call.
 * @property {string} Location Required visibility.
 */

/**
 * @param {*} value Dynamic panel text.
 * @returns {string} XML-safe text without prohibited control characters.
 */
function xmlText(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * Create one UI service for the Primary runtime. Importing registers no listeners.
 * @param {object} options Dependencies supplied by Core.
 * @param {object} options.xapi RoomOS API.
 * @param {object} options.config Live topology, aliases, software mode and defaults.
 * @param {Function} options.checkedResponse Reject explicit command errors.
 * @param {Function} options.verifyReadback Retry only reads, three attempts 150 ms apart.
 * @param {Function} options.queueAudio Serialize a corrective display change with routing.
 * @param {function(): Promise<void>} options.waitForAudio Drain previously queued work.
 * @param {function(): string} options.readCallSuffix Current suffix or the empty string.
 * @param {function(string): (PendingPair|undefined)} options.readPendingPair Current reveal.
 * @param {function(boolean): (boolean|undefined)} options.readMicrophone Audience or presenter routing.
 * @returns {object} Panel, widget and call feedback operations.
 */
export function createUI({ xapi, config: DWS, checkedResponse, verifyReadback, queueAudio,
  waitForAudio, readCallSuffix, readPendingPair, readMicrophone }) {
  /** @type {Set<string>} Base IDs unavailable until verified for this call. */
  const missingCallPanels = new Set();
  const menuMarker = 'dws_restore_settings_menu_auto';
  let closingPage;
  /** @type {string[]} Base IDs eligible for call cleanup. */
  const callPanelIds = ['dws_automation_enabled', 'dws_automation_disabled', 'dws_audience_enabled',
    'dws_audience_disabled', 'dws_wireless_enabled', 'dws_wireless_disabled', 'dws_fixed_randp',
    'dws_fixed_sxs', 'dws_incall'];

  /**
   * @param {string} id Base panel or widget ID.
   * @returns {string} ID scoped to the current call.
   */
  function callControlId(id) {
    return id + readCallSuffix();
  }

  /**
   * @param {string} id Incoming panel or widget ID.
   * @returns {string|undefined} Base ID only for a current, installed control.
   */
  function currentControl(id) {
    const callSuffix = readCallSuffix();
    if (!callSuffix || typeof id !== 'string' || !id.endsWith(callSuffix)) return;
    const control = id.slice(0, -callSuffix.length);
    const panel = control.startsWith('dws_incall_') ? 'dws_incall' : control;
    if (usesCallPanel(panel) && !missingCallPanels.has(panel)) return control;
  }

  /**
   * @param {{WidgetId: string, Value?: string}} widget Base ID and value, omitted to clear.
   * @returns {Promise<void>} Skip unavailable call widgets. Verify all issued writes.
   * @throws {Error} Write or verification failed.
   */
  async function setWidget({ WidgetId, Value }) {
    if (WidgetId.startsWith('dws_incall_')) {
      if (missingCallPanels.has('dws_incall')) return;
      WidgetId = callControlId(WidgetId);
    }
    await writeWidget(WidgetId, Value);
    await verifyWidget(WidgetId, Value);
  }

  /**
   * @param {string} WidgetId Exact device ID.
   * @param {string} [Value] Omit to clear the widget.
   * @returns {Promise<object>} Command response before readback.
   * @throws {Error} Command failed.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Widget.SetValue/
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Widget.UnsetValue/
   */
  function writeWidget(WidgetId, Value) {
    const widget = xapi.Command.UserInterface.Extensions.Widget;
    return checkedResponse(Value === undefined ? widget.UnsetValue({ WidgetId }) : widget.SetValue({ WidgetId, Value }));
  }

  /**
   * @param {string} WidgetId Exact device ID.
   * @param {string} [Value] Omit for an empty or absent widget.
   * @returns {Promise<void>} Resolves after readback.
   * @throws {Error} Value unconfirmed.
   */
  function verifyWidget(WidgetId, Value) {
    return verifyWidgets({ [WidgetId]: Value });
  }

  /**
   * @param {Object<string, string|undefined>} expected Values keyed by exact widget ID.
   * @returns {Promise<void>} Require one readable snapshot matching all expected values.
   * @throws {Error} Inventory or values unconfirmed.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.UserInterface.Extensions.Widget.Value/
   * @roomosxapi https://roomos.cisco.com/xapi/Status.UserInterface.Extensions.Widget.WidgetId/
   */
  function verifyWidgets(expected) {
    return verifyReadback(async () => {
      const records = await xapi.Status.UserInterface.Extensions.Widget.get();
      const widgets = [].concat(records);
      if (!widgets.every(item => item && typeof item.WidgetId === 'string' && item.WidgetId.trim() &&
          (!item.status || item.status === 'OK') && (item.Value === undefined || typeof item.Value === 'string'))) return false;
      return Object.keys(expected).every(id => {
        const matches = widgets.filter(item => item.WidgetId === id);
        if (expected[id] === undefined) return !matches.length || (matches.length === 1 && !matches[0].Value);
        return matches.length === 1 && matches[0].Value === expected[id];
      });
    });
  }

  /**
   * @returns {Promise<object[]>} Current custom panels.
   * @throws {Error} Inventory unavailable.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.List/
   */
  async function readPanels() {
    const result = await xapi.Command.UserInterface.Extensions.List({ ActivityType: 'Custom' });
    if (!result || (result.status && result.status !== 'OK')) throw new Error('Panel inventory unavailable');
    return [].concat((result.Extensions || result).Panel || []);
  }

  /**
   * A duplicate panel ID cannot confirm which action the controller displays.
   * @param {object[]} panels One inventory snapshot.
   * @param {string} PanelId Exact device ID.
   * @param {string} location Expected visibility.
   * @returns {object|undefined} Unique matching panel or no evidence.
   */
  function panelAt(panels, PanelId, location) {
    const matches = panels.filter(item => item.PanelId === PanelId);
    if (matches.length === 1 && matches[0].Location === location) return matches[0];
  }

  /**
   * @param {string} PanelId Exact device ID.
   * @param {string} location Expected visibility.
   * @param {object} [options] Additional checks.
   * @param {string} [options.xml] Saved template with required widget IDs.
   * @param {Function} [options.current] Stop checking superseded visibility.
   * @returns {Promise<void>} Resolves on confirmation or supersession.
   * @throws {Error} Panel or widgets unconfirmed.
   */
  function verifyPanel(PanelId, location, { xml, current } = {}) {
    return verifyReadback(async () => {
      const panel = panelAt(await readPanels(), PanelId, location);
      if (current && !current()) return true;
      if (!panel) return false;
      if (!xml) return true;
      const expected = xml.match(/<WidgetId>[^<]+<\/WidgetId>/g) || [];
      const pages = [].concat(panel.Page || []);
      const ids = [];
      for (const page of pages) {
        for (const row of [].concat(page.Row || [])) {
          for (const widget of [].concat(row.Widget || [])) ids.push('<WidgetId>' + widget.WidgetId + '</WidgetId>');
        }
      }
      return expected.every(id => ids.includes(id));
    });
  }

  /**
   * Identify the failed panel operation without logging a raw device response.
   * @param {{PanelId: string, Location: string}} button Exact ID and destination.
   * @param {Function} [current] Whether this change still owns visibility.
   * @returns {Promise<void>} Resolves on confirmation or supersession.
   * @throws {Error} Current change failed with the command path and panel context.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Panel.Update/
   */
  async function updatePanel({ PanelId, Location }, current) {
    let path = 'UserInterface.Extensions.Panel.Update';
    try {
      await checkedResponse(xapi.Command.UserInterface.Extensions.Panel.Update({ PanelId, Location }));
      path = 'UserInterface.Extensions.List';
      await verifyPanel(PanelId, Location, { current });
    } catch (error) {
      if (current && !current()) return;
      const failure = new Error('Panel visibility unconfirmed');
      failure.Context = { path, PanelId, Location };
      console.warn('DWS: ' + path + ' failed for ' + PanelId + ' at ' + Location + '.');
      throw failure;
    }
  }

  /**
   * @param {string} PanelId Base ID. Scope call panels and their widgets together.
   * @param {string} xml Complete extension template.
   * @returns {Promise<boolean>} True after location and widget verification.
   * @throws {Error} Save or readback failed.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Panel.Save/
   */
  async function savePanel(PanelId, xml) {
    if (callPanelIds.includes(PanelId)) {
      PanelId = callControlId(PanelId);
      xml = xml.replace(/<(PanelId|WidgetId)>(\w+)<\/\1>/g,
        (match, tag, id) => '<' + tag + '>' + callControlId(id) + '</' + tag + '>');
    }
    await checkedResponse(xapi.Command.UserInterface.Extensions.Panel.Save({ PanelId }, xml));
    await verifyPanel(PanelId, xml.match(/<Location>([^<]+)<\/Location>/)[1], { xml });
    return true;
  }

  /**
   * Only the Room Controls page on the confirming Navigator can release the wait.
   * @param {object} event RoomOS PageClosed feedback.
   * @roomosxapi https://roomos.cisco.com/xapi/Event.UserInterface.Extensions.Event.PageClosed/
   */
  function roomControlsClosed(event) {
    const page = closingPage;
    if (!page || event.PageId !== page.id || (event.Origin && event.Origin !== 'Controller')) return;
    if (page.peripheralId && event.PeripheralId && page.peripheralId !== event.PeripheralId) return;
    page.closed = true;
    if (page.resolve) page.resolve();
  }

  /** A stale marker must not override a later administrator choice on restart. */
  async function removeMenuMarker() {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
      await removePanelIds([menuMarker]);
      try {
        if (!(await readPanels()).some(panel => panel.PanelId === menuMarker)) return;
      } catch (error) { /* Retry only this marker. */ }
    }
    console.warn('DWS: Settings menu recovery marker removal unconfirmed.');
  }

  /**
   * Restore only a menu this macro temporarily hid. A lost acknowledgement can
   * follow a successful write, so check the configuration before retrying.
   * @roomosxapi https://roomos.cisco.com/xapi/Configuration.UserInterface.SettingsMenu.Visibility/
   */
  async function restoreSettingsMenu() {
    const menu = xapi.Config.UserInterface.SettingsMenu.Visibility;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
      try { await checkedResponse(menu.set('Auto')); }
      catch (error) { /* Verify even after a lost reply. */ }
      try {
        if (await menu.get() !== 'Auto') continue;
        await removeMenuMarker();
        return;
      } catch (error) { /* Keep the recovery marker until restoration is verified. */ }
    }
    console.error('DWS: Could not restore UserInterface SettingsMenu Visibility to Auto.');
  }

  /** Recover a restart between the two configuration writes without exposing an intentionally hidden menu. */
  async function recoverSettingsMenu() {
    if (DWS.OS_MODE !== 'RoomOS') return;
    try {
      if (!panelAt(await readPanels(), menuMarker, 'Hidden')) return;
      const current = await xapi.Config.UserInterface.SettingsMenu.Visibility.get();
      if (current === 'Hidden') await restoreSettingsMenu();
      else if (current === 'Auto') await removeMenuMarker();
    } catch (error) {
      console.warn('DWS: Could not check for interrupted settings menu restoration.');
    }
  }

  /**
   * The native control panel has no separate close command. Record ownership
   * before changing the persistent setting, then restore it before progress.
   * @roomosxapi https://roomos.cisco.com/xapi/Status.UserInterface.SettingsMenu.Visibility/
   */
  async function dismissSettingsMenu() {
    if (DWS.OS_MODE !== 'RoomOS') return;
    const menu = xapi.Config.UserInterface.SettingsMenu.Visibility;
    try {
      if (await menu.get() !== 'Auto') return;
      try {
        await savePanel(menuMarker, '<Extensions><Version>1.11</Version><Panel><PanelId>' + menuMarker +
          '</PanelId><Location>Hidden</Location><Name>Room Controls</Name><ActivityType>Custom</ActivityType></Panel></Extensions>');
      } catch (error) {
        await removeMenuMarker();
        throw error;
      }
      try {
        await checkedResponse(menu.set('Hidden'));
        await verifyReadback(async () => await xapi.Status.UserInterface.SettingsMenu.Visibility.get() === 'Hidden');
        // Give paired Navigators time to apply the hidden state before restoring access.
        await new Promise(resolve => setTimeout(resolve, 200));
      } finally {
        await restoreSettingsMenu();
      }
    } catch (error) {
      console.warn('DWS: Could not confirm settings menu dismissal.');
    }
  }

  /**
   * @param {'Combine'|'Split'} action Confirmed workspace change.
   * @param {string} [peripheralId] Controller that confirmed the request.
   * @returns {Promise<void>} Allow a delayed Navigator close and retry once without blocking older firmware.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Panel.Close/
   */
  async function closeRoomControls(action, peripheralId) {
    const page = { id: action === 'Split' ? 'dws_roomcontrols' : 'dws_room_control', peripheralId };
    closingPage = page;
    try {
      for (let attempt = 0; attempt < 2 && !page.closed; attempt++) {
        const options = peripheralId ? { PeripheralId: peripheralId } : {};
        if (!attempt || !peripheralId) options.Target = 'Controller';
        try {
          await checkedResponse(xapi.Command.UserInterface.Extensions.Panel.Close(options));
        } catch (error) {
          console.warn('DWS: Could not close Room Controls.');
        }
        if (!attempt) await dismissSettingsMenu();
        if (!page.closed) {
          let timer;
          await new Promise(resolve => {
            page.resolve = resolve;
            timer = setTimeout(resolve, 400);
          });
          clearTimeout(timer);
          page.resolve = undefined;
        }
      }
      if (!page.closed) console.warn('DWS: Room Controls page closure unconfirmed after retry.');
    } finally {
      closingPage = undefined;
    }
  }

  /**
   * @param {string} workspace Split or the exact Combined membership.
   * @returns {string} Room Controls XML with escaped room aliases.
   */
  function workspacePanel(workspace) {
    if (workspace === 'Split') {
      if (DWS.NWAY === 'Three Way') return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Origin>local</Origin><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Current Room Status:</Name><Widget><WidgetId>widget_15</WidgetId><Name>Current Room Status:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_state</WidgetId><Name>Text</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name>Manual Control</Name><Widget><WidgetId>widget_127</WidgetId><Name>Toggle all workspaces required then click Combine Rooms.</Name><Type>Text</Type><Options>size=4;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_alias_node1</WidgetId><Name>${xmlText(DWS.NODE1_ALIAS)}</Name><Type>Text</Type><Options>size=3;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combine_node1</WidgetId><Type>ToggleButton</Type><Options>size=1</Options></Widget><Widget><WidgetId>dws_alias_node2</WidgetId><Name>${xmlText(DWS.NODE2_ALIAS)}</Name><Type>Text</Type><Options>size=3;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combine_node2</WidgetId><Type>ToggleButton</Type><Options>size=1</Options></Widget><Widget><WidgetId>dws_combine</WidgetId><Name>Combine Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_room_control</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
      return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Origin>local</Origin><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Current Room Status:</Name><Widget><WidgetId>widget_15</WidgetId><Name>Current Room Status:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_state</WidgetId><Name>Text</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name>Manual Control</Name><Widget><WidgetId>dws_combine</WidgetId><Name>Combine Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_room_control</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
    }
    if (DWS.NWAY === 'Three Way') {
      if (workspace === 'Combined All') return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Row</Name><Widget><WidgetId>widget_314</WidgetId><Name>Combined with:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combined_details</WidgetId><Name>${xmlText(DWS.NODE1_ALIAS)}, ${xmlText(DWS.NODE2_ALIAS)}</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name/><Widget><WidgetId>dws_split</WidgetId><Name>Split Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_roomcontrols</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
      if (workspace === 'Combined Node1') return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Row</Name><Widget><WidgetId>widget_314</WidgetId><Name>Combined with:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combined_details</WidgetId><Name>${xmlText(DWS.NODE1_ALIAS)}</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name/><Widget><WidgetId>dws_split</WidgetId><Name>Split Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_roomcontrols</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
      if (workspace === 'Combined Node2') return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Row</Name><Widget><WidgetId>widget_314</WidgetId><Name>Combined with:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combined_details</WidgetId><Name>${xmlText(DWS.NODE2_ALIAS)}</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name/><Widget><WidgetId>dws_split</WidgetId><Name>Split Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_roomcontrols</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
    }
    return `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>Room Controls</Name><Row><Name>Row</Name><Widget><WidgetId>widget_314</WidgetId><Name>Combined with:</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_combined_details</WidgetId><Name>${xmlText(DWS.NODE1_ALIAS)}</Name><Type>Text</Type><Options>size=2;fontSize=normal;align=center</Options></Widget></Row><Row><Name/><Widget><WidgetId>dws_split</WidgetId><Name>Split Rooms</Name><Type>Button</Type><Options>size=4</Options></Widget></Row><PageId>dws_roomcontrols</PageId><Options>hideRowNames=1</Options></Page></Panel></Extensions>`;
  }

  /**
   * @param {boolean} unlocked Core has authorized this settings session.
   * @returns {Promise<boolean>} True once Core can populate the verified widgets.
   * @throws {Error} Save or readback failed.
   */
  function saveAdvancedPanel(unlocked) {
    if (!unlocked) return savePanel('dws_advanced', `<Extensions><Version>1.11</Version><Panel><Order>15</Order><PanelId>dws_advanced</PanelId><Origin>local</Origin><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Adv. Room Settings</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.ADVANCED_ICON}</Content><Id>a1da32f04d333f289e8c827aafb8dd1d417923604f11c46e5b4d838f6859100d</Id></CustomIcon><Page><Name>Advanced Room Settings</Name><Row><Name>Row</Name><Widget><WidgetId>widget_272</WidgetId><Name>The advanced settings panel allows administrators to modify configurations for your Divisible Workspaces.</Name><Type>Text</Type><Options>size=4;fontSize=small;align=center</Options></Widget></Row><Row><Name>Row</Name><Widget><WidgetId>dws_unlock</WidgetId><Name>Unlock Advanced Settings</Name><Type>Button</Type><Options>size=3</Options></Widget></Row><Options>hideRowNames=1</Options></Page></Panel></Extensions>`);
    return savePanel('dws_advanced', `<Extensions><Version>1.11</Version><Panel><Order>15</Order><PanelId>dws_advanced</PanelId><Origin>local</Origin><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Adv. Room Settings</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.ADVANCED_ICON}</Content><Id>a1da32f04d333f289e8c827aafb8dd1d417923604f11c46e5b4d838f6859100d</Id></CustomIcon><Page><Name>Advanced Settings</Name><Row><Name>Default Camera Automation Mode</Name><Widget><WidgetId>dws_adv_automode</WidgetId><Name>${xmlText(DWS.AUTOMODE_DEFAULT)}</Name><Type>Text</Type><Options>size=3;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_adv_edit_automode</WidgetId><Name>Edit</Name><Type>Button</Type><Options>size=1</Options></Widget></Row><Row><Name>Presenter Reinforcement</Name><Widget><WidgetId>dws_adv_reinforce</WidgetId><Type>ToggleButton</Type><Options>size=1</Options></Widget><Widget><WidgetId>dws_adv_reinforce_gain_help</WidgetId><Name>Input Gain</Name><Type>Text</Type><Options>size=1;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_adv_reinforce_gain</WidgetId><Type>Spinner</Type><Options>size=2;style=plusminus</Options></Widget></Row><Row><Name>Primary Audio Output Delay (ms)</Name><Widget><WidgetId>widget_268</WidgetId><Name>Use this setting to sync the audio output of the primary codec with the node codecs.</Name><Type>Text</Type><Options>size=2;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_adv_primary_delay</WidgetId><Type>Spinner</Type><Options>size=2;style=plusminus</Options></Widget></Row><Row><Name>Microphone "High" Thresholds</Name><Widget><WidgetId>widget_225</WidgetId><Name>Primary Audience Mics</Name><Type>Text</Type><Options>size=2;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_adv_primary_high</WidgetId><Type>Spinner</Type><Options>size=2;style=plusminus</Options></Widget><Widget><WidgetId>widget_226</WidgetId><Name>Node 1 Audience Mics</Name><Type>Text</Type><Options>size=2;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_adv_node1_high</WidgetId><Type>Spinner</Type><Options>size=2;style=plusminus</Options></Widget><Widget><WidgetId>widget_230</WidgetId><Name>Node 2 Audience Mics</Name><Type>Text</Type><Options>size=2;fontSize=small;align=center</Options></Widget><Widget><WidgetId>dws_adv_node2_high</WidgetId><Type>Spinner</Type><Options>size=2;style=plusminus</Options></Widget></Row><Row><Name/><Widget><WidgetId>dws_adv_save</WidgetId><Name>Apply Configuration</Name><Type>Button</Type><Options>size=2</Options></Widget></Row><PageId>dws_adv_unlocked</PageId><Options/></Page></Panel></Extensions>`);
  }

  /**
   * Stage panels hidden. A single-button repair uses its verified routing target.
   * @param {string} [location] Visibility for staging or repair.
   * @returns {Object<string, string>} XML by base ID.
   */
  function microphonePanels(location = 'Hidden') {
    return {
      'dws_audience_enabled': `<Extensions><Version>1.11</Version><Panel><Order>3</Order><PanelId>dws_audience_enabled</PanelId><Origin>local</Origin><Location>${location}</Location><Icon>Custom</Icon><Name>Audience Mics: Enabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUDIENCE_ENABLED}</Content><Id>d4cc76056723a7360328640335139480e579defcbdee2aa696001b868e885cc4</Id></CustomIcon></Panel></Extensions>`,
      'dws_audience_disabled': `<Extensions><Version>1.11</Version><Panel><Order>4</Order><PanelId>dws_audience_disabled</PanelId><Origin>local</Origin><Location>${location}</Location><Icon>Custom</Icon><Name>Audience Mics: Disabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUDIENCE_DISABLED}</Content><Id>6216bc698e2abde23818a638f7cba1e6c861dea9bc173e064cedd4f191aaa0ad</Id></CustomIcon></Panel></Extensions>`,
      'dws_wireless_enabled': `<Extensions><Version>1.11</Version><Panel><Order>5</Order><PanelId>dws_wireless_enabled</PanelId><Origin>local</Origin><Location>${location}</Location><Icon>Custom</Icon><Name>Presenter Mics: Enabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.WIRELESS_ENABLED}</Content><Id>338d32e2efa45518d0e86b56f5f5e392a67ef42a38c6efe30ab132a0831328ad</Id></CustomIcon></Panel></Extensions>`,
      'dws_wireless_disabled': `<Extensions><Version>1.11</Version><Panel><Order>6</Order><PanelId>dws_wireless_disabled</PanelId><Origin>local</Origin><Location>${location}</Location><Icon>Custom</Icon><Name>Presenter Mics: Disabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.WIRELESS_DISABLED}</Content><Id>8c2ae16b6f29220701e7b35af864e2780a0d11b7e7063599a5b015877a720479</Id></CustomIcon></Panel></Extensions>`,
    };
  }

  /**
   * A microphone toggle needs both the mute and the unmute action.
   * @param {string} name Microphone panel prefix.
   * @returns {boolean} Both actions have verified saves.
   */
  function microphonePairInstalled(name) {
    return !missingCallPanels.has(name + '_enabled') && !missingCallPanels.has(name + '_disabled');
  }

  /**
   * Neither taps nor monitoring updates may expose a staged button early.
   * @param {string} name Microphone panel prefix.
   * @returns {boolean} Both actions are installed and reveal has started or finished.
   */
  function microphonePairReady(name) {
    const pending = readPendingPair(name);
    return microphonePairInstalled(name) && (!pending || pending.revealing);
  }

  /**
   * Hide the stale label before revealing its partner. Unknown routing hides both.
   * @param {string} name Panel prefix.
   * @param {boolean|undefined} enabled Verified state or unknown.
   * @returns {ControlButton[]} Installed buttons in update order.
   */
  function controlPair(name, enabled) {
    const pair = [
      { PanelId: name + '_enabled', Location: enabled ? 'CallControls' : 'Hidden' },
      { PanelId: name + '_disabled', Location: enabled === false ? 'CallControls' : 'Hidden' }
    ].filter(button => !missingCallPanels.has(button.PanelId))
      .map(button => ({ ...button, scopedId: callControlId(button.PanelId) }));
    return enabled ? pair.reverse() : pair;
  }

  /**
   * @param {string} name Automation or microphone panel prefix.
   * @param {boolean|undefined} enabled Verified state or unknown.
   * @param {Function} [current] Whether this update still owns the buttons.
   * @returns {Promise<void>} Skip staged or stale changes. Verify both locations together.
   * @throws {Error} Locations remain unconfirmed after repair.
   */
  async function showControlPair(name, enabled, current = () => true) {
    if (name !== 'dws_automation' && !microphonePairReady(name)) return;
    const pending = readPendingPair(name);
    const pair = controlPair(name, enabled);
    for (const button of pair) {
      let updated = false;
      for (let attempt = 0; attempt < 2 && !updated; attempt++) {
        if (!current()) return;
        try {
          await updatePanel({ PanelId: button.scopedId, Location: button.Location });
          updated = true;
        } catch (error) {
          console.warn('DWS: Control visibility unconfirmed.');
        }
      }
      if (!current()) return;
      if (!updated && name !== 'dws_automation') {
        try {
          await savePanel(button.PanelId, microphonePanels(button.Location)[button.PanelId]);
        } catch (error) {
          if (button.Location === 'Hidden') {
            try { await checkedResponse(xapi.Command.UserInterface.Extensions.Panel.Remove({ PanelId: button.scopedId })); }
            catch (removeError) { console.warn('DWS: Could not remove stale microphone control.'); }
          }
        }
      }
    }
    await verifyReadback(() => !current() || controlPairMatches(pair));
    if (pending && current()) pending.revision = (pending.revision || 0) + 1;
  }

  /**
   * Check both locations against one inventory snapshot.
   * @param {ControlButton[]} pair Requested locations.
   * @returns {Promise<boolean>} Whether all locations match.
   * @throws {Error} Inventory unavailable.
   */
  async function controlPairMatches(pair) {
    const panels = await readPanels();
    return pair.every(button => panelAt(panels, button.scopedId, button.Location));
  }

  /**
   * @param {object} event Originating panel or widget event.
   * @param {string|undefined} cameraMode Verified mode or unknown.
   * @param {Function} current Whether the camera selection still owns feedback.
   * @returns {Promise<void>} Update the originating control.
   * @throws {Error} Current feedback unconfirmed.
   */
  async function displayCameraMode(event, cameraMode, current) {
    if (event.PanelId) return showControlPair('dws_automation', cameraMode === undefined ? undefined : cameraMode === 'auto', current);
    await setWidget({ WidgetId: 'dws_incall_camera', Value: cameraMode });
  }

  /**
   * @param {boolean} audience True for audience, false for presenter.
   * @param {boolean|undefined} enabled Verified routing or unknown.
   * @param {boolean} widget Use a toggle instead of paired buttons.
   * @returns {Promise<void>} Publish observed routing.
   * @throws {Error} Feedback unconfirmed after retry.
   */
  async function showMicrophone(audience, enabled, widget) {
    if (widget) {
      const WidgetId = audience ? 'dws_incall_audience' : 'dws_incall_presenter';
      const Value = enabled === undefined ? undefined : enabled ? 'on' : 'off';
      try {
        await setWidget({ WidgetId, Value });
      } catch (error) {
        try { await setWidget({ WidgetId, Value }); }
        catch (retry) {
          await setWidget({ WidgetId, Value: undefined });
          throw retry;
        }
      }
    } else {
      await showControlPair(audience ? 'dws_audience' : 'dws_wireless', enabled);
    }
  }

  /**
   * Keep a verified tap in control when the original visibility read returns late.
   * @param {string} name Microphone panel prefix.
   * @param {PendingPair} pair Visibility evidence for this setup.
   * @param {Function} current Whether the call still owns the controls.
   * @returns {Promise<void>} Reconcile late feedback with queued audio changes.
   * @throws {Error} Current reveal or repair failed.
   */
  async function revealMicrophonePair(name, pair, current) {
    const enabled = pair.readEnabled();
    if (enabled === undefined && !pair.retry) return;
    const [sibling, action] = controlPair(name, enabled);
    // A mute followed by unmute restores the same value with a newer verified pair.
    const stillCurrent = (value, revision) => current() && pair.readEnabled() === value && pair.revision === revision;
    const revision = pair.revision;
    const unchanged = () => stillCurrent(enabled, revision);
    try {
      if (pair.retry) {
        await updatePanel({ PanelId: sibling.scopedId, Location: sibling.Location }, unchanged);
      }
      if (unchanged()) {
        // RoomOS can display the action before the visibility read completes.
        pair.revealing = true;
        await updatePanel({ PanelId: action.scopedId, Location: action.Location }, unchanged);
      }
    } catch (error) {
      // An accepted tap may still be moving connectors. Let it publish its
      // observed state before spending a retry or retiring the pair.
      await waitForAudio();
      if (unchanged()) throw error;
    }
    if (!current() || enabled === pair.readEnabled()) return;
    // Read outside the audio queue so a slow inventory cannot block another tap.
    await waitForAudio();
    if (!current()) return;
    const latest = pair.readEnabled();
    const verified = pair.revision;
    const matches = await controlPairMatches(controlPair(name, latest)).catch(() => false);
    if (matches || !current()) return;
    await queueAudio(async () => {
      if (!stillCurrent(latest, verified)) return;
      pair.revealing = true;
      await showControlPair(name, latest, current);
    });
  }

  /**
   * Keep successful controls in place while retrying only unverified panel saves.
   * @param {Function} current Whether this call still owns setup.
   * @param {Map<string, PendingPair>} pendingPairs Unfinished reveals retained across retries.
   * @param {boolean} automatic Initial automation state.
   * @returns {Promise<boolean|void>} True for verified widgets, otherwise no value.
   * @throws {Error} An installation or reveal needs another attempt.
   */
  async function callPanels(current, pendingPairs, automatic) {
    let failed = false;
    /**
     * @param {string} id Base panel ID.
     * @param {string} xml Panel template.
     * @returns {Promise<void>} Record failures for retry only while setting up this call.
     */
    async function install(id, xml) {
      if (!current() || !missingCallPanels.has(id)) return;
      try {
        await savePanel(id, xml);
        if (current()) missingCallPanels.delete(id);
      } catch (error) {
        failed = true;
        console.warn('DWS: Could not verify call panel ' + id);
      }
    }
    if (DWS.OS_MODE !== 'RoomOS') {
      await install('dws_incall', `<Extensions><Version>1.11</Version><Panel><Order>2</Order><PanelId>dws_incall</PanelId><Origin>local</Origin><Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.CONTROLS_ICON}</Content><Id>4ba5089042ecbae6dab45ccf0e5075492e1fbc179828305ff78fd44aed5da925</Id></CustomIcon><Page><Name>In Call Controls</Name><Row><Name/><Widget><WidgetId>widget_321</WidgetId><Name>When automation is enabled it allows for the dynamic switching between the combined spaces and presenter cameras based on voice activity.</Name><Type>Text</Type><Options>size=4;fontSize=small;align=center</Options></Widget></Row><Row><Name>Camera Mode</Name><Widget><WidgetId>dws_incall_camera</WidgetId><Type>GroupButton</Type><Options>size=4;columns=2</Options><ValueSpace><Value><Key>auto</Key><Name>Automation Enabled</Name></Value><Value><Key>manual</Key><Name>Automation Disabled</Name></Value><Value><Key>sxs</Key><Name>Fixed: All Rooms Equal</Name></Value><Value><Key>randp</Key><Name>Fixed: Rooms &amp; Presenter</Name></Value></ValueSpace></Widget><Widget><WidgetId>widget_322</WidgetId><Name>Fixed views provide predefined compositions of cameras.</Name><Type>Text</Type><Options>size=4;fontSize=small;align=center</Options></Widget></Row><Row><Name>Microphone Control</Name><Widget><WidgetId>widget_317</WidgetId><Name>Audience Microphone(s)</Name><Type>Text</Type><Options>size=3;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_incall_audience</WidgetId><Type>ToggleButton</Type><Options>size=1</Options></Widget><Widget><WidgetId>widget_320</WidgetId><Name>Presenter Microphone(s)</Name><Type>Text</Type><Options>size=3;fontSize=normal;align=center</Options></Widget><Widget><WidgetId>dws_incall_presenter</WidgetId><Type>ToggleButton</Type><Options>size=1</Options></Widget></Row><Options>hideRowNames=0</Options></Page></Panel></Extensions>`);
      if (!current()) return;
      if (failed) throw new Error('In-call controls unavailable');
      await setWidget({
        WidgetId: 'dws_incall_camera', Value: automatic ? 'auto' : 'manual'
      });
      await showMicrophone(true, readMicrophone(true), true);
      await showMicrophone(false, readMicrophone(false), true);
      return true;
    }
    if (automatic) {
      await install('dws_automation_enabled', `<Extensions><Version>1.11</Version><Panel><Order>2</Order><PanelId>dws_automation_enabled</PanelId><Origin>local</Origin><Location>CallControls</Location><Icon>Custom</Icon><Name>Automation Enabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUTOMATION_ENABLED}</Content><Id>e602eeacb23516168a8ea8d193b1fee534b45d14f0a59e035cd616795f67a0e0</Id></CustomIcon></Panel></Extensions>`);
      await install('dws_automation_disabled', `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_automation_disabled</PanelId><Origin>local</Origin><Location>Hidden</Location><Icon>Custom</Icon><Name>Automation Disabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUTOMATION_DISABLED}</Content><Id>d96c86c03fb4f5e0577ff8ad7011c7875aea984545a271fbf9ebb243ca4eb0e4</Id></CustomIcon></Panel></Extensions>`);
    } else {
      await install('dws_automation_disabled', `<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_automation_disabled</PanelId><Origin>local</Origin><Location>CallControls</Location><Icon>Custom</Icon><Name>Automation Disabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUTOMATION_DISABLED}</Content><Id>d96c86c03fb4f5e0577ff8ad7011c7875aea984545a271fbf9ebb243ca4eb0e4</Id></CustomIcon></Panel></Extensions>`);
      await install('dws_automation_enabled', `<Extensions><Version>1.11</Version><Panel><Order>2</Order><PanelId>dws_automation_enabled</PanelId><Origin>local</Origin><Location>Hidden</Location><Icon>Custom</Icon><Name>Automation Enabled</Name><ActivityType>Custom</ActivityType><CustomIcon><Content>${IMAGES.AUTOMATION_ENABLED}</Content><Id>e602eeacb23516168a8ea8d193b1fee534b45d14f0a59e035cd616795f67a0e0</Id></CustomIcon></Panel></Extensions>`);
    }
    // Verify both hidden buttons before exposing an action to the user.
    const microphones = microphonePanels();
    for (const id of Object.keys(microphones)) await install(id, microphones[id]);
    // A slow visibility change must not hold the audio queue or the other controls.
    const reveals = Array.from(pendingPairs, async ([name, pair]) => {
      if (!current() || !microphonePairInstalled(name)) return;
      try {
        await revealMicrophonePair(name, pair, current);
        pendingPairs.delete(name);
      } catch (error) {
        pair.revealing = false;
        pair.retry = true;
        failed = true;
      }
    });
    await install('dws_fixed_randp', `<Extensions><Version>1.11</Version><Panel><Order>9</Order><PanelId>dws_fixed_randp</PanelId><Origin>local</Origin><Location>CallControls</Location><Icon>Camera</Icon><Name>Fixed View: Rooms &amp; Presenter</Name><ActivityType>Custom</ActivityType></Panel></Extensions>`);
    await install('dws_fixed_sxs', `<Extensions><Version>1.11</Version><Panel><Order>10</Order><PanelId>dws_fixed_sxs</PanelId><Origin>local</Origin><Location>CallControls</Location><Icon>Camera</Icon><Name>Fixed View: All Rooms Equal</Name><ActivityType>Custom</ActivityType></Panel></Extensions>`);
    await Promise.all(reveals);
    if (failed) throw new Error('In-call controls unavailable');
  }

  /**
   * @param {string} id Base panel ID.
   * @returns {boolean} Whether the software mode uses this panel family.
   */
  function usesCallPanel(id) {
    return DWS.OS_MODE === 'RoomOS' ? id !== 'dws_incall' : id === 'dws_incall';
  }

  /**
   * @returns {Promise<boolean>} True after best-effort cleanup, even with a stale inventory.
   */
  async function removeCallPanels() {
    // At hangup the current IDs are known even when the extension tree is stale.
    const ids = new Set();
    if (readCallSuffix()) {
      for (const id of callPanelIds) {
        if (usesCallPanel(id)) ids.add(callControlId(id));
      }
    }
    try {
      for (const { PanelId } of await readPanels()) {
        if (typeof PanelId === 'string' && callPanelIds.includes(PanelId.replace(/_c[a-z0-9]+_\d+$/, ''))) ids.add(PanelId);
      }
    } catch (error) {
      console.warn('DWS: Could not list previous call panels.');
    }
    await removePanelIds(ids);
    return true;
  }

  /**
   * Only remove explicit IDs, including ambiguous saves scoped to one call.
   * @param {Iterable<string>} ids Exact IDs to remove.
   * @returns {Promise<void>} Log individual failures and continue cleanup.
   * @roomosxapi https://roomos.cisco.com/xapi/Command.UserInterface.Extensions.Panel.Remove/
   */
  async function removePanelIds(ids) {
    for (const PanelId of ids) {
      try {
        await checkedResponse(xapi.Command.UserInterface.Extensions.Panel.Remove({ PanelId }));
      } catch (error) {
        console.warn('DWS: Could not remove panel ' + PanelId);
      }
    }
  }

  /**
   * @param {string} panelState Split, Combined, Locked or HideCall.
   * @param {string} [workspace] Exact membership required for Combined.
   * @returns {Promise<boolean>} Verified save or completed cleanup. False on failure.
   */
  async function createPanels(panelState, workspace) {
    try {
      switch (panelState) {
        case 'Split':
        case 'Combined':
          return await savePanel('dws_controls', workspacePanel(panelState === 'Split' ? 'Split' : workspace));
        case 'Locked':
          return await saveAdvancedPanel(false);
        case 'HideCall':
          return await removeCallPanels();
      }
    } catch (error) {
      console.warn('DWS: Could not update panels for ' + panelState);
    }
    return false;
  }

  /**
   * Save and verify destination controls and the Split label at the requested visibility.
   * @param {string} target Exact destination workspace.
   * @param {boolean} [hidden] Stage without advertising an uncommitted workspace.
   * @returns {Promise<void>} Verify controls before Workspace proceeds.
   * @throws {Error} Panel or Split label unconfirmed.
   */
  async function writeWorkspaceControls(target, hidden = false) {
    const xml = workspacePanel(target);
    await savePanel('dws_controls', hidden ?
      xml.replace('<Location>ControlPanel</Location>', '<Location>Hidden</Location>') : xml);
    if (target === 'Split') await setWidget({ WidgetId: 'dws_state', Value: 'Split' });
  }

  /**
   * @param {string} message Recovery status chosen by Workspace.
   * @param {boolean} retry Offer Retry Controls instead of Check Again.
   * @returns {Promise<boolean>} True after the recovery panel is verified.
   * @throws {Error} Save or readback failed.
   */
  function savePendingControls(message, retry) {
    const xml = '<Extensions><Version>1.11</Version><Panel><Order>1</Order><PanelId>dws_controls</PanelId>' +
      '<Location>ControlPanel</Location><Icon>Custom</Icon><Name>Room Controls</Name><Page><Name>Room Controls</Name>' +
      '<Row><Name>' + message + '</Name><Widget><WidgetId>dws_recheck</WidgetId><Type>Button</Type>' +
      '<Name>' + (retry ? 'Retry Controls' : 'Check Again') + '</Name></Widget></Row></Page></Panel></Extensions>';
    return savePanel('dws_controls', xml);
  }

  /**
   * @param {Map<string, PendingPair>} pendingPairs Empty map owned by the new setup.
   * @returns {void} Mark all controls unavailable before the first installation attempt.
   */
  function prepareCallPanels(pendingPairs) {
    missingCallPanels.clear();
    for (const id of callPanelIds) if (usesCallPanel(id)) missingCallPanels.add(id);
    if (DWS.OS_MODE === 'RoomOS') {
      pendingPairs.set('dws_audience', { readEnabled: () => readMicrophone(true) });
      pendingPairs.set('dws_wireless', { readEnabled: () => readMicrophone(false) });
    }
  }

  /**
   * @param {Map<string, PendingPair>} pendingPairs Reveals left after the final attempt.
   * @returns {Promise<void>} Retire unverified controls and attempt removal.
   */
  function removeUnverifiedPanels(pendingPairs) {
    // A reveal without verified visibility cannot remain interactive.
    for (const name of pendingPairs.keys()) {
      if (!microphonePairInstalled(name)) continue;
      missingCallPanels.add(name + '_enabled');
      missingCallPanels.add(name + '_disabled');
    }
    return removePanelIds([...missingCallPanels].map(callControlId));
  }

  return {
    roomControlsClosed, closeRoomControls, recoverSettingsMenu,
    createPanels, saveAdvancedPanel, savePendingControls, writeWorkspaceControls, updatePanel,
    setWidget, writeWidget, verifyWidget, verifyWidgets,
    callControlId, currentControl, prepareCallPanels, callPanels, removeUnverifiedPanels,
    microphonePairReady, displayCameraMode, showMicrophone
  };
}
