export const reportLabels = [
  'Customer or organization', 'Site or building', 'Installation partner', 'Technician name', 'Project or reference number',
];

// Keep the filter for automatically collected device aliases.
export function reportAlias(value) {
  if (typeof value !== 'string' || value.length > 70 || !/^[\p{L}\p{M}\d ,'&-]+$/u.test(value) ||
      /password|username|passphrase|token|secret|authorization|\bpin\b|meeting|participant|bearer|\badmin\b/i.test(value)) return '';
  return value.trim();
}

// Pass user input only as literal PDF text. Never accept a pdfmake node or array.
export function reportText(value) {
  return typeof value === 'string' ? value : '';
}
