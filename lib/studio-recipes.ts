export type RecipeAttachment = {
  name: string;
  data: string;
};

export type StudioRecipe = {
  id: string;
  name: string;
  prompt: string;
  mode?: string;
  model?: string;
  aspectRatio?: string;
  resolution?: string;
  attachments?: RecipeAttachment[];
  createdAt: number;
};

export const MAX_STUDIO_RECIPES = 30;

export function isValidStudioRecipe(value: unknown): value is StudioRecipe {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<StudioRecipe>;
  if (typeof item.id !== "string" || !item.id.trim()) return false;
  if (typeof item.name !== "string" || !item.name.trim()) return false;
  if (typeof item.prompt !== "string") return false;
  if (typeof item.createdAt !== "number" || !Number.isFinite(item.createdAt)) return false;
  if (item.attachments !== undefined) {
    if (!Array.isArray(item.attachments)) return false;
    for (const att of item.attachments) {
      if (!att || typeof att !== "object") return false;
      if (typeof att.name !== "string" || typeof att.data !== "string") return false;
    }
  }
  return true;
}

export function normalizeStudioRecipes(items: unknown[]): StudioRecipe[] {
  const seen = new Set<string>();
  const valid: StudioRecipe[] = [];
  for (const raw of items) {
    if (!isValidStudioRecipe(raw)) continue;
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    valid.push({
      id: raw.id.trim(),
      name: raw.name.trim().slice(0, 40),
      prompt: raw.prompt,
      mode: typeof raw.mode === "string" ? raw.mode : undefined,
      model: typeof raw.model === "string" ? raw.model : undefined,
      aspectRatio: typeof raw.aspectRatio === "string" ? raw.aspectRatio : undefined,
      resolution: typeof raw.resolution === "string" ? raw.resolution : undefined,
      attachments: raw.attachments?.slice(0, 6),
      createdAt: raw.createdAt,
    });
  }
  return valid
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_STUDIO_RECIPES);
}
