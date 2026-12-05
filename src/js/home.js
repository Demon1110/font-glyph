/* 首页交互：分类折叠 + 滚动时高亮当前分类
   都是纯 DOM 操作，没有外部依赖 */

const group = document.getElementById('navGroup');
const groupBtn = document.getElementById('navGroupBtn');

groupBtn?.addEventListener('click', () => {
  const open = group.dataset.open !== 'false';
  group.dataset.open = open ? 'false' : 'true';
  groupBtn.setAttribute('aria-expanded', String(!open));
});

const navLinks = [...document.querySelectorAll('.nav-sub a[data-spy]')];
const homeLink = document.querySelector('.nav-item[data-spy="top"]');
const sections = navLinks
  .map((a) => document.getElementById(a.dataset.spy))
  .filter(Boolean);

function setActive(id) {
  navLinks.forEach((a) => a.classList.toggle('is-active', a.dataset.spy === id));
  // 分类里有高亮时，首页不再算「当前」
  homeLink?.classList.toggle('is-active', !id);
}

if (sections.length && 'IntersectionObserver' in window) {
  // 取一条靠上但不贴边的窄带：哪个分类的标题穿过这条线就算当前分类，
  // 比单纯监听 0.5 可见比例稳，长分类短分类都不会跳来跳去
  const io = new IntersectionObserver(
    (entries) => {
      // 还在首屏（横幅区）时，导航停在「首页」，不抢分类的高亮
      if (window.scrollY < 120) {
        setActive(null);
        return;
      }
      const visible = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (visible) setActive(visible.target.id);
    },
    { rootMargin: '-72px 0px -68% 0px', threshold: 0 }
  );
  sections.forEach((s) => io.observe(s));

  // 滚到最顶部时把高亮还给「首页」
  window.addEventListener(
    'scroll',
    () => {
      if (window.scrollY < 120) setActive(null);
    },
    { passive: true }
  );
}