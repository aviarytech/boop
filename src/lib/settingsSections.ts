/** Sections a link can open Settings at, e.g. /d?settings=api-keys. */
export const SETTINGS_SECTIONS = ['api-keys'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The section named by a ?settings= value, or null for anything else. */
export function parseSettingsSection(value: string | null): SettingsSection | null {
  return SETTINGS_SECTIONS.find(section => section === value) ?? null;
}

/** In-app link that opens Settings at a section. */
export function settingsSectionHref(section: SettingsSection): string {
  return `/d?settings=${section}`;
}
