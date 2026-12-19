import { cookies } from 'next/headers'
import { ADMIN_THEME_COOKIE, type AdminThemePref, adminThemeValues } from './admin-theme-config'

/**
 * 读取管理端主题偏好 Cookie。服务端预渲染 `<html>` class，避免闪烁；
 * `system` 与缺失 Cookie 时返回 `system`，由 beforeInteractive 脚本在客户端解析。
 */
export async function getAdminThemePref(): Promise<AdminThemePref> {
  const cookieStore = await cookies()
  const value = cookieStore.get(ADMIN_THEME_COOKIE)?.value
  return adminThemeValues.includes(value as AdminThemePref) ? (value as AdminThemePref) : 'system'
}
