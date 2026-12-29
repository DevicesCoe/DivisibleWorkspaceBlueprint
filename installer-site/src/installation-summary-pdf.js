import pdfMake from 'pdfmake/build/pdfmake.js';
import fonts from 'pdfmake/build/vfs_fonts.js';

pdfMake.addVirtualFileSystem(fonts);

const rule = '#d5dee8';
const repositoryUrl = 'https://cs.co/dwsblueprint';
export const reportPage = { pageSize: { width: 612, height: 792 }, pageMargins: [38, 38, 38, 45] };
export const tableLayout = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0,
  hLineColor: () => rule,
  paddingTop: () => 5,
  paddingBottom: () => 5,
  paddingLeft: () => 9,
  paddingRight: () => 9,
};

export function introduction() {
  return {
    stack: [
      {
        text: [
          'The Divisible Workspaces Blueprint provides a simplified installation for two-way and three-way combinable workspaces while leveraging Cisco IP Peripherals. ' +
            'This solution is built on the flexibility and customization capabilities within Cisco Video Devices to provide this simplified ',
          { text: '"art of the possible"', bold: true },
          ' blueprint.',
        ],
        margin: [0, 0, 0, 10],
      },
      { text: 'Important Considerations:', style: 'sectionTitle', margin: [0, 0, 0, 4] },
      {
        ul: [
          {
            text: [
              'All Macros are considered ',
              { text: 'Custom Code', bold: true },
              ' and are ',
              { text: 'NOT', bold: true },
              ' supported by Cisco through the Technical Assistance Center (TAC) or any other means.',
            ],
          },
          {
            text: [
              'The Divisible Workspace Blueprint is provided ',
              { text: 'AS IS', bold: true },
              ', please reference the license included in the repository.',
            ],
          },
        ],
        margin: [0, 0, 0, 10],
      },
      {
        text: [
          'Additional details are available on the Github repository: ',
          { text: repositoryUrl, link: repositoryUrl, color: '#153c61', decoration: 'underline' },
        ],
      },
    ],
    margin: [0, 0, 0, 16],
  };
}

function headingRow(text, columns) {
  return [
    { text, style: 'sectionTitle', fillColor: '#eaf1f8', colSpan: columns },
    ...Array.from({ length: columns - 1 }, () => ({})),
  ];
}

// Keep ordinary text selectable. For lines outside the bundled Roboto font's
// coverage, let the browser draw the literal text with local fallback fonts.
const needsFallback = /[^\n\r\x20-\x7e\u00a0-\u017f\u038e-\u03a1\u03a3-\u03ce\u0400-\u0486\u0488-\u0513\u2013-\u2015\u2018-\u201e\u2020-\u2022…€™]/u;

function fieldValue(text, width) {
  const literal = value => ({
    text: value, preserveLeadingSpaces: true, preserveTrailingSpaces: true,
    wordBreak: /\S{26,}/u.test(value) ? 'break-all' : 'normal',
  });
  if (typeof document === 'undefined' || !needsFallback.test(text)) return literal(text);

  const canvas = document.createElement('canvas');
  const scale = 4;
  canvas.width = width * scale;
  canvas.height = 13 * scale;
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.font = '9px sans-serif';
  context.fillStyle = '#202d3a';
  const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const stack = [];
  function draw(line) {
    context.clearRect(0, 0, width, 13);
    context.fillText(line, 1, 10, width - 2);
    stack.push({ image: canvas.toDataURL(), width });
  }
  for (const line of text.split(/\r\n?|\n/)) {
    if (!needsFallback.test(line)) {
      stack.push(literal(line || '\n'));
      continue;
    }
    let part = '';
    for (const { segment } of segments.segment(line)) {
      if (part && context.measureText(part + segment).width > width - 2) {
        draw(part);
        part = '';
      }
      part += segment;
    }
    draw(part);
  }
  return { stack };
}

export function details(heading, rows, { allowRowBreaks = false, fullWidth = false } = {}) {
  const columns = fullWidth ? 1 : 2;
  const [left, , right] = reportPage.pageMargins;
  const width = (reportPage.pageSize.width - left - right) / columns - tableLayout.paddingLeft() - tableLayout.paddingRight();
  const fields = rows.map(([label, value]) => ({
    stack: [{ text: label, style: 'fieldLabel' }, fieldValue(value ?? '', width)],
  }));
  const body = [headingRow(heading, columns)];
  for (let index = 0; index < fields.length; index += columns) {
    body.push(fullWidth ? [fields[index]] : [fields[index], fields[index + 1] ?? '']);
  }
  return {
    table: {
      widths: Array(columns).fill('*'), headerRows: 1, keepWithHeaderRows: allowRowBreaks ? 0 : 1,
      dontBreakRows: !allowRowBreaks, body,
    },
    layout: tableLayout,
    margin: [0, 0, 0, 12],
  };
}
