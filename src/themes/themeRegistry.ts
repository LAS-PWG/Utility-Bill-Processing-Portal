export type VisualThemeId = 'warm' | 'classic';

export interface VisualThemeMeta {
  id: VisualThemeId;
  label: string;
  shortLabel: string;
  description: string;
  htmlClass: string;
}

export const VISUAL_THEME_STORAGE_KEY = 'ubpp_visual_theme_v1';

export const VISUAL_THEMES: Record<VisualThemeId, VisualThemeMeta> = {
  warm: {
    id: 'warm',
    label: 'Warm Studio',
    shortLabel: 'Warm',
    description: 'Warm alabaster & espresso surfaces with terracotta primary accent',
    htmlClass: 'theme-warm',
  },
  classic: {
    id: 'classic',
    label: 'Classic Slate',
    shortLabel: 'Classic',
    description: 'Original cool slate surfaces with royal blue accent',
    htmlClass: '',
  },
};

export function loadInitialVisualTheme(): VisualThemeId {
  if (typeof window === 'undefined') return 'warm';
  try {
    const saved = window.localStorage.getItem(VISUAL_THEME_STORAGE_KEY);
    if (saved === 'classic' || saved === 'warm') return saved;
  } catch {
    // ignore storage errors
  }
  return 'warm';
}

export function applyVisualThemeToDocument(themeId: VisualThemeId): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('theme-warm', themeId === 'warm');
  try {
    window.localStorage.setItem(VISUAL_THEME_STORAGE_KEY, themeId);
  } catch {
    // ignore storage errors
  }
}
