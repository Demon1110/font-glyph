/**
 * 站点根目录。
 *
 * 工具页放在 tools/ 下，页面里的相对路径（./fonts/…）会解析到 tools/fonts/…，
 * 所以数据和字体清单不能跟着页面层级走，得锚在仓库根上。
 *
 * 这里按「模块自身位置」推算：本文件固定是 src/js/core/paths.js，
 * 往上三级就是站点根。这样不管页面在第几层、甚至被嵌进别的项目里，路径都不变。
 */
export const SITE_ROOT = new URL('../../../', import.meta.url).href;

/** 拼一个站内资源的绝对地址，如 asset('fonts/fonts.json') */
export const asset = (path) => new URL(String(path).replace(/^\.?\//, ''), SITE_ROOT).href;