/**
 * 字帖页入口。
 * 主体在 copybook.js，PNG 导出在 png.js（mixin 方式装配）。
 */

import { CopybookMaker } from './copybook.js';
import { installScrollHints } from '../core/scroll-hint.js';

window.copybookMaker = new CopybookMaker();

// 滚动条只在滚动时浮现：左侧设置栏、窄屏下的预览区、弹窗正文
installScrollHints(['.cb-side', '.cb-stage', '.modal-scroll']);