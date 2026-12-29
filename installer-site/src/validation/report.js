import pdfMake from 'pdfmake/build/pdfmake.js';
import installer from '../../package.json' with { type: 'json' };
import { introduction, details, reportPage, tableLayout } from '../installation-summary-pdf.js';
import { reportLabels, reportAlias, reportText } from './fields.js';
import { summary } from './engine.js';
import { presenterReinforcementEnabled } from './equipment.js';

const repo = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint';
const timestamp = new Intl.DateTimeFormat('en-US', {
  month: 'long', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', timeZoneName: 'short',
});

function deploymentTable(deployment, counts) {
  const results = counts.passed + ' passed · ' + counts.failed + ' failed · ' +
    counts.outstanding + ' outstanding · ' + counts.warnings + ' warnings';
  return {
    layout: { ...tableLayout, paddingTop: () => 3, paddingBottom: () => 3 },
    margin: [0, 0, 0, 12],
    table: { headerRows: 2, keepWithHeaderRows: deployment.length, widths: [100, '*', '*'], body: [
      [{ text: 'Deployment', style: 'sectionTitle', fillColor: '#eaf1f8' },
        { text: [{ text: 'Results   ', bold: true }, results], colSpan: 2, alignment: 'right', fillColor: '#eaf1f8' }, {}],
      ['Verified sequence', 'Role', 'Phase'].map(text => ({ text, bold: true })),
      ...deployment.map((event, index) => {
        const [role, phase] = event.split(' · ');
        return [String(index + 1), role, phase];
      }),
    ] },
  };
}

export function reportDefinition(run, fields = {}) {
  const { design } = run;
  const { verified, outcome, rows, counts } = summary(run);
  const title = 'Post Deployment Validation Report';
  const prefix = design.simulated ? 'SIMULATED · ' : '';
  const metadata = reportLabels.map((label, i) => [label, reportText(fields[i])]).filter(([, value]) => value);
  const content = [
    { text: prefix + 'Divisible Workspace Blueprint', style: 'sectionTitle' },
    { text: title, fontSize: 22, bold: true, margin: [0, 6, 0, 12] },
    ...(!verified ? [{ text: outcome, fontSize: 16, bold: true, margin: [0, 0, 0, 8] }] : []),
    details('Installation overview', [
      ['Installation time', timestamp.format(run.created)], ['Installer', installer.version + ' · ' + design.workflow],
      ['Software Experience', design.experience === 'mtr' ? 'Microsoft Teams Rooms' : 'Cisco Rooms'],
      ['Room Architecture', (design.rooms.length === 3 ? 'Three-Way' : 'Two-Way') + ' · ' + design.displays + ' main display(s)'],
      ['Wiring reference', design.wiring ?? '—'],
      ['Link-Local Switch', design.switchModel + ' · ' + design.switchSerial + ' · IOS XE ' + design.ios],
      ['Automation', design.automation], ['Presenter Microphone', design.microphone],
      ['Presenter Reinforcement', presenterReinforcementEnabled(design) ? 'On' : 'Off'], ...metadata,
    ], { allowRowBreaks: true }),
    ...design.rooms.map((room, i) => details([room.role, reportAlias(room.alias)].filter(Boolean).join(' · '), [
      ['Codec', room.model + ' · ' + room.serial], ['Release', room.version],
      ['Booking Navigator', room.scheduler], ['Startup', room.started ? 'Verified' : 'Unconfirmed'],
      ['Peripherals', [...room.devices.map(d => d.type + ' · ' + (d.id || 'Unavailable')),
        ...(room.cameras ?? []).map(c => (c.model || c.name) + ' · ' + c.serial)].join('\n')],
      design.simulated ? ['Simulated host', room.host || (i ? 'node-' + i : 'primary') + '.example.test']
        : ['Codec address', room.host || 'Unavailable'],
    ])),
    deploymentTable(design.deployment, counts),
  ];
  content.push({
    layout: tableLayout, margin: [0, 0, 0, 12],
    table: { headerRows: 1, dontBreakRows: true, widths: [65, 78, 76, '*'], body: [
      ['Role', 'Check', 'Result', 'Details'].map(text => ({ text, bold: true, fillColor: '#eaf1f8' })),
      ...rows.map(r => [r.subject, r.phase === 'Switch' ? '—' : r.phase,
        r.phase === 'Switch' && r.status === 'Passed' ? 'Registered' : r.status,
        r.observed || 'This check has not started.']),
    ] },
  });
  const notes = reportText(fields.notes);
  if (notes) {
    content.push(details('Handoff', [['Installation notes', notes]], { allowRowBreaks: true, fullWidth: true }));
  }
  const resources = [{ text: 'Resources', style: 'sectionTitle' }];
  for (const [text, link] of [['End User Guide', repo + '/blob/main/EndUserGuide.pdf'],
    ...(design.wiring ? [['Wiring diagram', repo + '/blob/main/wire-diagrams/' + design.wiring]] : []),
    ['Webex community', 'https://eurl.io/#nakTe_Vn3'],
    ['License', repo + '/blob/main/LICENSE.txt']]) resources.push({ text, link, decoration: 'underline', color: '#155985' });
  content.push({ stack: resources, unbreakable: true });
  content.push({ ...introduction(), margin: [0, 12, 0, 16] });
  return {
    ...reportPage, info: { title: prefix + title },
    defaultStyle: { fontSize: 9, color: '#202d3a', lineHeight: 1.1 },
    styles: { sectionTitle: { fontSize: 11, bold: true, color: '#153c61' }, fieldLabel: { fontSize: 8, bold: true } },
    content, footer: (page, total) => ({ margin: [38, 12], text: page + ' / ' + total, alignment: 'right' }),
  };
}

export function validationPdf(run, fields) {
  return pdfMake.createPdf(reportDefinition(run, fields)).getBlob();
}
