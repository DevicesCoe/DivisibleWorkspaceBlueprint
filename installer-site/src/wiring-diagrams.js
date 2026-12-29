export const wiringDiagrams = import.meta.glob('../../wire-diagrams/*.pdf', {
  eager: true, import: 'default', query: '?url',
});
