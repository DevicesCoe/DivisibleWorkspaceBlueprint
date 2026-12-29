export const blueprintTags = Object.freeze(['divisible_workspace_blueprint', 'dws']);

export function missingBlueprintTags({ tags }) {
  const existing = new Set(tags.map((tag) => tag.trim().toLowerCase()));
  return blueprintTags.filter((tag) => !existing.has(tag));
}
