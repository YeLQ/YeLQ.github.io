/* ==========================================================================
 * site.js — 个人主页交互：markdown 渲染、跨文引用解析、目录、图片灯箱
 * 依赖：marked / DOMPurify / KaTeX auto-render / article_render.js / site_links.js
 * ========================================================================== */
(function () {
    'use strict';

    var INDEX = window.SITE_INDEX || { articles: {}, microblogs: {} };

    // ---------- 跨文章引用（公开主页版，无后端接口） ----------
    window.resolveCrossArticleRefs = function (container) {
        if (!container) return;

        container.querySelectorAll('.article-ref-pending').forEach(function (el) {
            var title = el.getAttribute('data-title') || '';
            var bid = el.getAttribute('data-block') || '';
            var alias = el.getAttribute('data-alias') || '';
            var tgt = findArticleByTitle(title);
            if (tgt) {
                var href = tgt.url + (bid ? '#callout-' + encodeURIComponent(bid) : '');
                el.classList.remove('article-ref-pending');
                el.classList.add('article-ref');
                el.setAttribute('href', href);
                el.setAttribute('title', tgt.title + (bid ? ' › 引用块' : ''));
                if (!alias) el.textContent = tgt.title + (bid ? ' › ' + bid : '');
                el.onclick = function (e) {
                    e.preventDefault();
                    window.location.href = href;
                };
            } else {
                el.classList.remove('article-ref-pending');
                el.classList.add('article-ref-broken');
                el.title = '该文章尚未在个人主页发布';
                if (!alias) el.textContent = title + (bid ? ' ‹' + bid + '›' : '');
            }
        });

        container.querySelectorAll('.article-link-pending').forEach(function (el) {
            var title = el.getAttribute('data-title') || '';
            var tgt = findArticleByTitle(title);
            if (tgt) {
                el.classList.remove('article-link-pending');
                el.classList.add('article-ref');
                el.setAttribute('href', tgt.url);
                el.setAttribute('title', tgt.title);
                el.textContent = tgt.title;
                el.onclick = function (e) {
                    e.preventDefault();
                    window.location.href = tgt.url;
                };
            } else {
                el.classList.remove('article-link-pending');
                el.classList.add('article-ref-broken');
                el.title = '该文章或题目尚未在个人主页发布';
            }
        });
    };

    function findArticleByTitle(title) {
        var titles = INDEX.articleTitles || {};
        if (titles[title]) return titles[title];
        var qtitles = INDEX.questionTitles || {};
        return qtitles[title] || null;
    }

    // ---------- 外部链接在新标签页打开 ----------
    function decorateLinks(container) {
        if (!container) return;
        container.querySelectorAll('a[href]').forEach(function (a) {
            var href = a.getAttribute('href') || '';
            if (/^https?:\/\//i.test(href) && !a.hasAttribute('target')) {
                a.setAttribute('target', '_blank');
                a.setAttribute('rel', 'noopener noreferrer');
            }
        });
    }

    // ---------- 渲染单段内容 ----------
    function renderContent(md, container) {
        if (!container || typeof renderArticleToContainer !== 'function') return;
        try {
            renderArticleToContainer(md || '', container);
            decorateLinks(container);
        } catch (err) {
            container.innerHTML = '<p class="render-error">内容渲染失败，请刷新页面重试。</p>';
            if (window.console && console.error) console.error('render failed:', err);
        }
    }

    // ---------- 文章详情页 ----------
    function initArticlePage() {
        var srcEl = document.getElementById('article-source');
        if (!srcEl) return;
        var md = '';
        try {
            md = JSON.parse(srcEl.textContent || '""') || '';
        } catch (e) {
            md = '';
        }
        var container = document.getElementById('articleContent');
        if (!container) return;
        renderContent(md, container);

        // 阅读时长
        var rt = document.getElementById('readingTime');
        if (rt) {
            var plain = md
                .replace(/\$\$[\s\S]*?\$\$/g, ' ')
                .replace(/\$[^$\n]+\$/g, ' ')
                .replace(/\s+/g, '');
            var mins = Math.max(1, Math.round(plain.length / 420));
            rt.textContent = '约 ' + mins + ' 分钟读完';
        }

        buildToc(container);

        // 定位到 hash 指向的区块
        if (window.location.hash) {
            setTimeout(function () {
                var id = '';
                try { id = decodeURIComponent(window.location.hash.slice(1)); } catch (e) { id = window.location.hash.slice(1); }
                var target = document.getElementById(id);
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            }, 160);
        }
    }

    // ---------- 自动目录 ----------
    function buildToc(container) {
        var tocEl = document.getElementById('articleToc');
        if (!tocEl) return;
        var heads = Array.prototype.slice.call(container.querySelectorAll('h2, h3'));
        var usable = heads.filter(function (h) {
            var txt = (h.textContent || '').trim();
            return txt.length > 0 && !h.classList.contains('no-toc');
        });
        if (usable.length < 2) {
            tocEl.style.display = 'none';
            return;
        }
        var list = document.createElement('ul');
        list.className = 'toc-list';
        var links = [];
        usable.forEach(function (h, i) {
            if (!h.id) h.id = 'section-' + (i + 1);
            var li = document.createElement('li');
            li.className = h.tagName === 'H3' ? 'toc-l3' : 'toc-l2';
            var a = document.createElement('a');
            a.href = '#' + h.id;
            a.textContent = (h.textContent || '').trim().replace(/\s+/g, ' ');
            a.addEventListener('click', function (e) {
                e.preventDefault();
                h.scrollIntoView({ behavior: 'smooth', block: 'start' });
                if (window.history && history.replaceState) history.replaceState(null, '', '#' + h.id);
            });
            li.appendChild(a);
            list.appendChild(li);
            links.push({ link: a, heading: h });
        });
        var title = document.createElement('p');
        title.className = 'toc-title';
        title.textContent = '目录';
        tocEl.innerHTML = '';
        tocEl.appendChild(title);
        tocEl.appendChild(list);

        // 滚动高亮
        var ticking = false;
        function updateActive() {
            ticking = false;
            var y = window.scrollY + 120;
            var current = links[0];
            for (var i = 0; i < links.length; i++) {
                var top = links[i].heading.getBoundingClientRect().top + window.scrollY;
                if (top <= y) current = links[i]; else break;
            }
            links.forEach(function (item) {
                item.link.classList.toggle('is-active', item === current);
            });
        }
        window.addEventListener('scroll', function () {
            if (!ticking) {
                ticking = true;
                window.requestAnimationFrame(updateActive);
            }
        }, { passive: true });
        updateActive();
    }

    // ---------- 微博内容渲染 ----------
    function initMicroblogs() {
        var data = window.SITE_MICROBLOG_DATA || {};
        document.querySelectorAll('[data-mb-content]').forEach(function (el) {
            var id = el.getAttribute('data-mb-content');
            var item = data[id];
            if (!item) return;
            var md = item.content || '';
            if (typeof window.MDPreserveLineBreaks === 'function') {
                md = window.MDPreserveLineBreaks(md);
            }
            renderContent(md, el);
        });
    }

    // ---------- 图片灯箱 ----------
    function initLightbox() {
        var box = document.createElement('div');
        box.className = 'site-lightbox';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-label', '图片预览');
        box.innerHTML = '<button type="button" class="site-lightbox-close" aria-label="关闭">×</button><img alt="">';
        document.body.appendChild(box);
        var imgEl = box.querySelector('img');

        function open(src, alt) {
            imgEl.src = src;
            imgEl.alt = alt || '';
            box.classList.add('is-open');
            document.documentElement.style.overflow = 'hidden';
        }
        function close() {
            box.classList.remove('is-open');
            document.documentElement.style.overflow = '';
            setTimeout(function () { if (!box.classList.contains('is-open')) imgEl.src = ''; }, 240);
        }
        box.addEventListener('click', function (e) {
            if (e.target === box || e.target.classList.contains('site-lightbox-close') || e.target === imgEl) close();
        });
        document.addEventListener('keydown', function (e) {
            if ((e.key === 'Escape' || e.key === 'Esc') && box.classList.contains('is-open')) close();
        });
        document.addEventListener('click', function (e) {
            var img = e.target.closest ? e.target.closest('.article-preview img') : null;
            if (!img) return;
            if (img.closest('a')) return;
            e.preventDefault();
            open(img.currentSrc || img.src, img.alt);
        });
    }

    // ---------- 题目集锦标签树：默认折叠，点击箭头逐级展开 ----------
    function initTagTree() {
        document.querySelectorAll('.qtag-toggle').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var row = btn.closest('.qtag-row');
                var li = row ? row.parentElement : btn.parentElement;
                var children = null;
                if (li) {
                    for (var i = 0; i < li.children.length; i++) {
                        if (li.children[i].classList && li.children[i].classList.contains('qtag-children')) {
                            children = li.children[i];
                            break;
                        }
                    }
                }
                if (!children) return;
                var expanded = btn.getAttribute('aria-expanded') === 'true';
                children.hidden = expanded;
                btn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
                var label = expanded ? '展开子标签' : '收起子标签';
                btn.setAttribute('title', label);
                btn.setAttribute('aria-label', label);
            });
        });
    }

    // ---------- 页脚年份 ----------
    function initYear() {
        document.querySelectorAll('[data-current-year]').forEach(function (el) {
            el.textContent = String(new Date().getFullYear());
        });
    }

    // ---------- 启动 ----------
    function init() {
        initLightbox();
        initMicroblogs();
        initArticlePage();
        initTagTree();
        initYear();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
