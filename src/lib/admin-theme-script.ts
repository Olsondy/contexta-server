/**
 * 主题初始化脚本：在 hydration 前根据 Cookie 偏好解析暗色，
 * `system` 时订阅系统外观变化。与服务端 getAdminThemePref 配合使用。
 */
export const themeInitScript = `
(function () {
  var COOKIE = 'ctxa_admin_theme';
  function readPref() {
    var match = document.cookie.match(new RegExp('(?:^|;\\\\s*)' + COOKIE + '=([^;]+)'));
    return match ? match[1] : 'system';
  }
  function apply(pref) {
    var dark =
      pref === 'dark' ||
      (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  }
  apply(readPref());
  var query = window.matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener('change', function () {
    if (readPref() === 'system') apply('system');
  });
})();
`
