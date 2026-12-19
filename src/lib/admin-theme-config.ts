export const ADMIN_THEME_COOKIE = 'ctxa_admin_theme'

export const adminThemeValues = ['system', 'light', 'dark'] as const

export type AdminThemePref = (typeof adminThemeValues)[number]
