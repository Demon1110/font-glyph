/**
 * 字帖页入口。
 * 主体在 copybook.js，导出与笔顺演示各自装在单独模块里（mixin 方式装配）。
 */

import { CopybookMaker } from './copybook.js';
import { installStrokes } from './strokes.js';
import { installScrollHints } from '../core/scroll-hint.js';

installStrokes(CopybookMaker);

window.copybookMaker = new CopybookMaker();

// 滚动条只在滚动时浮现：左侧设置栏、窄屏下的预览区、弹窗正文
installScrollHints(['.cb-side', '.cb-stage', '.modal-scroll', '.stroke-stage']);