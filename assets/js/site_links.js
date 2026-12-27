/* ==========================================================================
 * site_links.js — 个人主页版 #link[...]{...} 渲染
 * 在 article_render.js 之前加载。
 * 知识库内部的题目/收藏/聊天等链接在公开主页上不可访问，渲染为带提示的文本；
 * 已发布到主页的文章 / 微博链接则渲染为站内可点击链接。
 * ========================================================================== */
(function () {
    'use strict';

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function siteIndex() {
        return window.SITE_INDEX || { articles: {}, microblogs: {} };
    }

    window.renderLinksInline = function (text) {
        if (!text) return text;
        var idx = siteIndex();
        return String(text).replace(/#link\[([^\]]*)\]\{([^}]*)\}/g, function (match, display, target) {
            var disp = (display || '').trim() || '链接';
            var tgt = (target || '').trim();
            if (!tgt) return escapeHtml(disp);
            var norm = tgt.replace(/^https?:\/\/[^\/]+/i, '');

            // 文章 a:<id>
            var aMatch = norm.match(/^\/?a:(\d+)/) || norm.match(/^\/a\/(\d+)/);
            if (aMatch) {
                var aid = aMatch[1];
                var art = idx.articles && idx.articles[aid];
                if (art) {
                    return '<a href="/articles/' + encodeURIComponent(aid) + '/" class="site-cross-link">' + escapeHtml(disp) + '</a>';
                }
                return '<span class="site-internal-ref" title="知识库内部链接：文章 #' + escapeHtml(aid) + '（未发布到主页）">' + escapeHtml(disp) + '</span>';
            }

            // 微博 m:<id>
            var mMatch = norm.match(/^\/?m:(\d+)/) || norm.match(/^\/m\/(\d+)/);
            if (mMatch) {
                var mid = mMatch[1];
                var mbUrl = idx.microblogs && idx.microblogs[mid];
                if (mbUrl) {
                    return '<a href="' + escapeHtml(mbUrl) + '" class="site-cross-link">' + escapeHtml(disp) + '</a>';
                }
                return '<span class="site-internal-ref" title="知识库内部链接：微博 #' + escapeHtml(mid) + '（未发布到主页）">' + escapeHtml(disp) + '</span>';
            }

            // 题目 q:<id>（可带 /analysis/<seq> 解法子链）或 /q/<id>、/questions/<id>/
            var qMatch = norm.match(/^\/?q:(\d+)(?:\/(?:analysis\/)?(\d+))?/)
                || norm.match(/^\/?q\/(\d+)(?:\/(?:analysis\/)?(\d+))?/)
                || norm.match(/^\/?questions\/(\d+)\/?(?:#solution-(\d+))?/);
            if (qMatch) {
                var qid = qMatch[1];
                var qseq = qMatch[2] || '';
                var qEntry = idx.questions && idx.questions[qid];
                if (qEntry) {
                    var qUrl = (typeof qEntry === 'string') ? qEntry : (qEntry.url || ('/questions/' + qid + '/'));
                    var qTitle = (typeof qEntry === 'string') ? ('题目 #' + qid) : (qEntry.title || ('题目 #' + qid));
                    var qHref = qUrl + (qseq ? ('#solution-' + qseq) : '');
                    return '<a href="' + escapeHtml(qHref) + '" class="site-cross-link" title="' + escapeHtml(qTitle) + '">' + escapeHtml(disp) + '</a>';
                }
                return '<span class="site-internal-ref" title="知识库内部链接：题目 #' + escapeHtml(qid) + '（尚未上传到题目集锦）">' + escapeHtml(disp) + '</span>';
            }

            // 其余知识库内部协议：收藏 fav: / AI 聊天 c: / 书籍批注 ba: / 书籍页码 b: / 评注 comment:
            if (/^\/?(fav:\d+|c:\d+|ba:\d+|b:\d+:\d+|comment:\d+)/.test(norm)) {
                return '<span class="site-internal-ref" title="知识库内部链接：' + escapeHtml(tgt) + '">' + escapeHtml(disp) + '</span>';
            }

            // 外部链接
            var href = tgt;
            if (/^www\./i.test(href)) href = 'https://' + href;
            if (/^(https?:|mailto:)/i.test(href)) {
                return '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(disp) + '</a>';
            }
            return '<span class="site-internal-ref" title="' + escapeHtml(tgt) + '">' + escapeHtml(disp) + '</span>';
        });
    };
})();
