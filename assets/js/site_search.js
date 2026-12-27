/* ==========================================================================
 * site_search.js — 文章 / 微博 / 题目 列表页站内搜索
 * 读取 /data/search.json，纯前端过滤当前页面条目（不跳转、不刷新）。
 * 文章：标题 + 正文 + 标签；微博：标题 + 内容 + 标签；
 * 题目：题干 + 全部解答 + 标签 + 题型/难度/原创性/来源。
 * ========================================================================== */
(function () {
    'use strict';

    var box = document.querySelector('.page-search');
    if (!box) return;
    var moduleName = box.getAttribute('data-search-module') || '';
    var url = box.getAttribute('data-search-url') || '/data/search.json';
    var input = box.querySelector('.search-input');
    var clearBtn = box.querySelector('.search-clear');
    var statusEl = box.querySelector('.search-status');
    if (!input) return;

    var SEL = {
        articles: '[data-article-id]',
        microblogs: '[data-mb-id]',
        questions: '.q-num-chip[data-question-id]'
    };
    var ATTR = {
        articles: 'data-article-id',
        microblogs: 'data-mb-id',
        questions: 'data-question-id'
    };
    var COPY = {
        articles: { unit: '篇文章', emptyTitle: '没有找到匹配的文章', emptySub: '试试更换关键词，标题、正文和标签都会被搜索' },
        microblogs: { unit: '条微博', emptyTitle: '没有找到匹配的微博', emptySub: '试试更换关键词，标题、内容和标签都会被搜索' },
        questions: { unit: '道题目', emptyTitle: '没有找到匹配的题目', emptySub: '题干与解答都已纳入搜索，试试其他关键词' }
    };
    var sel = SEL[moduleName];
    var attr = ATTR[moduleName];
    var copy = COPY[moduleName];
    if (!sel || !attr || !copy) return;

    var items = Array.prototype.slice.call(document.querySelectorAll(sel));
    if (!items.length) {
        box.style.display = 'none';
        return;
    }

    // 空结果提示（复用 .empty-state 样式）
    var emptyEl = document.querySelector('.search-empty');
    if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.className = 'empty-state search-empty';
        emptyEl.hidden = true;
        emptyEl.innerHTML = '<p class="empty-title"></p><p class="empty-sub"></p>';
        var listEl = moduleName === 'articles' ? document.querySelector('.article-list')
            : moduleName === 'microblogs' ? document.querySelector('.timeline')
            : document.querySelector('.q-num-grid');
        if (listEl && listEl.parentNode) listEl.parentNode.insertBefore(emptyEl, listEl.nextSibling);
        else (document.querySelector('.page-body') || document.body).appendChild(emptyEl);
    }

    var totalEl = moduleName === 'questions' ? document.querySelector('.q-total') : null;
    var totalText = totalEl ? totalEl.textContent : '';

    var indexPromise = null;
    function loadIndex() {
        if (indexPromise) return indexPromise;
        indexPromise = fetch(url, { cache: 'no-cache' })
            .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status);
                return r.json();
            })
            .then(function (data) {
                var map = {};
                var arr = (data && data[moduleName]) || [];
                arr.forEach(function (it) {
                    if (!it || it.id == null) return;
                    var hay = [
                        it.title || '',
                        it.text || '',
                        (it.tags || []).join(' '),
                        it.source || ''
                    ].join(' ').toLowerCase();
                    map[String(it.id)] = hay;
                });
                return map;
            })
            .catch(function (err) {
                indexPromise = null;
                throw err;
            });
        return indexPromise;
    }
    // 预加载（失败时静默，输入时会重试）
    loadIndex()['catch'](function () {});

    function setEmpty(show) {
        if (!emptyEl) return;
        if (show) {
            emptyEl.querySelector('.empty-title').textContent = copy.emptyTitle;
            emptyEl.querySelector('.empty-sub').textContent = copy.emptySub;
        }
        emptyEl.hidden = !show;
    }

    function updateTotal(count, active) {
        if (!totalEl) return;
        totalEl.textContent = active ? ('找到 ' + count + ' 道 / ' + totalText) : totalText;
    }

    function syncUrl(q) {
        try {
            var u = new URL(window.location.href);
            if (q) u.searchParams.set('q', q); else u.searchParams.delete('q');
            window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
        } catch (e) { /* ignore */ }
    }

    function apply() {
        var q = (input.value || '').trim();
        if (clearBtn) clearBtn.hidden = !q;
        if (!q) {
            items.forEach(function (el) { el.classList.remove('is-search-hidden'); });
            setEmpty(false);
            if (statusEl) statusEl.textContent = '';
            updateTotal(0, false);
            syncUrl('');
            return;
        }
        var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
        if (statusEl) statusEl.textContent = '搜索中…';
        loadIndex().then(function (map) {
            if ((input.value || '').trim() !== q) return;
            var count = 0;
            items.forEach(function (el) {
                var id = String(el.getAttribute(attr) || '');
                var hay = map[id];
                var ok = hay != null;
                if (ok) {
                    for (var i = 0; i < terms.length; i++) {
                        if (hay.indexOf(terms[i]) === -1) { ok = false; break; }
                    }
                }
                el.classList.toggle('is-search-hidden', !ok);
                if (ok) count++;
            });
            setEmpty(count === 0);
            if (statusEl) statusEl.textContent = count > 0 ? ('找到 ' + count + ' ' + copy.unit) : '没有匹配结果';
            updateTotal(count, true);
            syncUrl(q);
        })['catch'](function () {
            if (statusEl) statusEl.textContent = '搜索索引加载失败，请稍后重试';
        });
    }

    var timer = null;
    input.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(apply, 120);
    });
    input.addEventListener('search', function () {
        clearTimeout(timer);
        apply();
    });
    input.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.key === 'Esc') {
            input.value = '';
            apply();
        }
    });
    if (clearBtn) {
        clearBtn.addEventListener('click', function () {
            input.value = '';
            apply();
            input.focus();
        });
    }

    // 支持 ?q=关键词 直达搜索结果
    try {
        var initQ = new URLSearchParams(window.location.search).get('q');
        if (initQ) {
            input.value = initQ;
            apply();
        }
    } catch (e) { /* ignore */ }
})();
