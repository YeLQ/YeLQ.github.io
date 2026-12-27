/* question_render.js — 题目集锦渲染（改编自知识库 question.js 的 Markdown/公式/图片管线） */
function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeHtmlInline(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- 图片/视频后处理：把 {width=N align=xxx} 元数据应用到 <img>/<video> ----------
function postProcessImages(html) {
    if (!html) return html;
    // 将视频文件的 <img> 标签替换为 <video> 标签
    const videoExts = /\.(mp4|webm|ogg|mov|avi|mkv|flv|wmv|m4v)(\?|$)/i;
    html = html.replace(/<img\b[^>]*src="([^"]+)"[^>]*>/g, (match, src) => {
        if (!videoExts.test(src)) return match;
        const altMatch = match.match(/alt="([^"]*)"/);
        const alt = altMatch ? altMatch[1] : '视频';
        const styleMatch = match.match(/style="([^"]*)"/);
        const style = styleMatch ? styleMatch[1] : '';
        const clsMatch = match.match(/class="([^"]*)"/);
        const cls = clsMatch ? clsMatch[1] : 'preview-img img-align-center';
        return `<video controls class="${cls}" style="${style}" alt="${alt}"><source src="${src}">您的浏览器不支持视频播放。</video>`;
    });
    const imgMetaPattern = /(<(?:img|video)\b[^>]*?>)\s*\{([^}]*)\}/g;
    // 带标题（caption=）的图先包成 <figure>：容器宽度=图片宽度，标题在图片正下方居中
    const captionedFigures = [];
    html = html.replace(imgMetaPattern, (match, imgTag, meta) => {
        let width = null, align = null, caption = null;
        const wMatch = meta.match(/width\s*=\s*(\d+(?:\.\d+)?)/);
        if (wMatch) width = parseFloat(wMatch[1]);
        const aMatch = meta.match(/align\s*=\s*(left|right|center)/);
        if (aMatch) align = aMatch[1];
        // 解析 caption：优先引号形式 caption="..."，其次无引号取到下一个键或 meta 结尾
        let cMatch = meta.match(/caption\s*=\s*"([^"]*)"/i);
        if (cMatch) {
            caption = cMatch[1];
        } else {
            cMatch = meta.match(/caption\s*=\s*([^}]+?)(?=\s+(?:width|align|caption)\s*=|\s*$)/i);
            if (cMatch) caption = cMatch[1].trim();
        }
        if (caption !== null && caption !== '') {
            const figCls = 'preview-figure'
                + (align === 'left' ? ' img-fig-left' : (align === 'right' ? ' img-fig-right' : ' img-fig-center'));
            const figStyle = width !== null ? ' style="width:' + width + '%;"' : '';
            const escCaption = String(caption).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            const fig = '<figure class="' + figCls + '"' + figStyle + '>'
                + imgTag
                + '<figcaption>' + escCaption + '</figcaption></figure>';
            const ph = '\x00FIG' + captionedFigures.length + '\x00';
            captionedFigures.push(fig);
            return ph;
        }
        let style = '';
        let cls = 'preview-img';
        if (width !== null) style += 'width:' + width + '%;';
        if (align === 'left') { cls += ' img-align-left'; }
        else if (align === 'right') { cls += ' img-align-right'; }
        else { cls += ' img-align-center'; }
        if (imgTag.indexOf('class=') !== -1) {
            imgTag = imgTag.replace(/class="([^"]*)"/, 'class="$1 ' + cls + '"');
        } else {
            imgTag = imgTag.replace(/<img\b/, '<img class="' + cls + '"');
        }
        if (style) {
            if (imgTag.indexOf('style=') !== -1) {
                imgTag = imgTag.replace(/style="([^"]*)"/, 'style="$1;' + style + '"');
            } else {
                imgTag = imgTag.replace(/<img\b/, '<img style="' + style + '"');
            }
        }
        return imgTag;
    });
    // 兜底：没有元数据的 <img> 加默认居中类
    html = html.replace(/<img\b[^>]*>/g, (imgTag) => {
        if (imgTag.indexOf('class=') !== -1) return imgTag;
        return imgTag.replace(/<img\b/, '<img class="preview-img img-align-center"');
    });
    // 多图横向并排，每行至多 4 张
    const imgTagRe = /<img\b[^>]*>/g;
    const imgs = [];
    html = html.replace(imgTagRe, (m) => { const ph = '\x00IMG' + imgs.length + '\x00'; imgs.push(m); return ph; });
    html = html.replace(/(\x00IMG\d+\x00(?:\s*(?:<\/p>\s*<p[^>]*>|<br\s*\/?>|\s)*\x00IMG\d+\x00)+)/g, (group) => {
        const ids = group.match(/\x00IMG(\d+)\x00/g) || [];
        if (ids.length < 2) return group;
        const rows = [];
        for (let i = 0; i < ids.length; i += 4) rows.push(ids.slice(i, i + 4));
        return rows.map((chunk) => {
            const inner = chunk.map(ph => {
                const idx = parseInt(ph.match(/\d+/)[0], 10);
                return '<div style="flex:1 1 0;min-width:0;">' + imgs[idx] + '</div>';
            }).join('');
            return '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0.5rem 0;">' + inner + '</div>';
        }).join('');
    });
    html = html.replace(/\x00IMG(\d+)\x00/g, (m, idx) => imgs[parseInt(idx, 10)] || '');
    // 还原带标题的 figure 占位符（最后执行，避免被多图分组逻辑拆散）
    html = html.replace(/\x00FIG(\d+)\x00/g, (m, idx) => captionedFigures[parseInt(idx, 10)] || '');
    return html;
}

// ---------- Markdown + 数学公式渲染（与 editor.js parseMarkdownWithMath 同源精简版） ----------
function parseMarkdownWithMath(text) {
    if (!text) return "";
    // 扩展语法：脚注（[^id] / [^id]: ）与 Obsidian callout（> [!type]）—— md_extras.js
    var _mdExtras = (typeof window.MDExtras === 'function') ? window.MDExtras(text, parseMarkdownWithMath) : null;
    if (_mdExtras) text = _mdExtras.text;

    // 1. 清理 LaTeX 环境周围的冗余换行
    text = text.replace(/\\\\\s*\\begin\{/g, '\\begin{')
               .replace(/\\begin\{([^}]+?)\}\s*\\\\/g, '\\begin{$1}')
               .replace(/\\\\\s*\\end\{/g, '\\end{')
               .replace(/\\end\{([^}]+?)\}\s*\\\\/g, '\\end{$1}')
               .replace(/\\\\\s*\\item/g, '\\item')
               .replace(/\\item\s*\\\\/g, '\\item');

    // 2. LaTeX 排版环境转 HTML
    text = text.replace(/\\begin\{center\}/g, '<div class="text-center my-2">')
               .replace(/\\end\{center\}/g, '</div>')
               .replace(/\\item\s*\[([^\]]+?)\]/g, '</li><li class="my-1 list-none -ml-5">$1 ')
               .replace(/\\item/g, '</li><li class="my-1">')
               .replace(/\\begin\{itemize\}/g, '<ul class="list-disc pl-5 my-2">')
               .replace(/\\begin\{enumerate\}/g, '<ol class="list-decimal pl-5 my-2">')
               .replace(/\\end\{itemize\}/g, '</li></ul>')
               .replace(/\\end\{enumerate\}/g, '</li></ol>')
               .replace(/<ul class="list-disc pl-5 my-2">\s*<\/li>/g, '<ul class="list-disc pl-5 my-2">')
               .replace(/<ol class="list-decimal pl-5 my-2">\s*<\/li>/g, '<ol class="list-decimal pl-5 my-2">');

    // 3. 修正 \underline 与 KaTeX 嵌套
    text = text.replace(/(\\underline\s*\{[^}]*?)\$([^$]+?)\$([^}]*?\})/g, function(match, p1, p2, p3) {
        return '$' + p1 + p2 + p3 + '$';
    });
    text = text.replace(/\\underline\s*\{\s*\\hspace\s*\{([^}]+?)\}\s*\}/g, '\\underline{\\vphantom{A}\\hspace{$1}}');
    text = text.replace(/(\$?)\\underline\s*\{\s*\\vphantom\s*\{\s*\w+\s*\}\s*\\hspace\s*\{([^}]+?)\}\s*\}(\$?)/g, function(match, p1, p2, p3) {
        if (p1 === '$' || p3 === '$') return match;
        return '$\\underline{\\vphantom{A}\\hspace{' + p2 + '}}$';
    });

    // 3.5 Protect $ and \ inside inline code spans (`...`) and fenced code blocks (```...``` / ~~~)
    //     so the math-delimiter regex below never treats code content as math. \( \) \[ \] $$ $
    //     inside (or straddling) backtick code would otherwise be yanked out as math and corrupt
    //     / merge the code spans. Hide the chars behind sentinels, restore after marked+sanitize.
    var _HIDDEN_USD = '@@@USD@@@';
    var _HIDDEN_BS = '@@@BS@@@';
    text = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?:\n|$)/gm, function (m) {
        return m.replace(/\$/g, _HIDDEN_USD).replace(/\\/g, _HIDDEN_BS);
    });
    text = text.replace(/`([^`\n]+)`/g, function (m) {
        return m.replace(/\$/g, _HIDDEN_USD).replace(/\\/g, _HIDDEN_BS);
    });

    // 4. 用占位符保护数学公式
    const placeholders = [];
    let placeholderCounter = 0;
    function savePlaceholder(match) {
        const placeholder = `@@MATH_PLACEHOLDER_${placeholderCounter++}@@`;
        placeholders.push({ placeholder, original: match });
        return placeholder;
    }
    let tempText = text;
    tempText = tempText.replace(/\$\$([\s\S]*?)\$\$/g, savePlaceholder);
    tempText = tempText.replace(/\\\[([\s\S]*?)\\\]/g, savePlaceholder);
    tempText = tempText.replace(/\\\(([\s\S]*?)\\\)/g, savePlaceholder);
    tempText = tempText.replace(/\$([^\$]+?)\$/g, savePlaceholder);

    // 4.1 Preserve empty lines: extra blank lines become empty <p> tags so marked keeps visual spacing
    tempText = tempText.replace(/\n{3,}/g, function (match) {
        var extraBlanks = match.split('\n').length - 2;
        var result = '\n\n';
        for (var i = 0; i < extraBlanks; i++) result += '<p style="margin:0;height:1em;">&nbsp;</p>\n\n';
        return result;
    });

    // 5. 非数学的 LaTeX 间距命令转 span
    tempText = tempText.replace(/\\\\qquad/g, '<span style="display:inline-block; width:2em;"></span>')
                       .replace(/\\\\quad/g, '<span style="display:inline-block; width:1em;"></span>')
                       .replace(/\\qquad/g, '<span style="display:inline-block; width:2em;"></span>')
                       .replace(/\\quad/g, '<span style="display:inline-block; width:1em;"></span>');
    // LaTeX 换行
    tempText = tempText.replace(/\\\\/g, '<br>');

    // 6. #link 转换（links.js 提供 renderLinksInline，识别 q:<id>）
    if (typeof renderLinksInline === 'function') {
        tempText = renderLinksInline(tempText);
    }

    // 6.5 跨文引用 [[文章标题#^blockid]] 和 [[文章标题]] 转为待解析占位符
    // 用数学占位符保护，避免 marked.parse() 破坏 HTML 属性
    var escInline = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    var refPlaceholders = [];
    function saveRefPh(html) {
        var ph = '@@ARTREFPH_' + refPlaceholders.length + '@@';
        refPlaceholders.push({ ph: ph, html: html });
        return ph;
    }
    tempText = tempText.replace(/\[\[\s*([^\]#\|]+?)\s*#\^\s*([A-Za-z0-9_-]+)\s*\|\s*([^\]]+?)\s*\]\]/g, function (m, title, bid, alias) {
        return saveRefPh('<a class="article-ref-pending" data-title="' + escInline(title.trim()) + '" data-block="' + escInline(bid.trim()) + '" data-alias="' + escInline(alias.trim()) + '">' + escInline(alias.trim()) + '</a>');
    });
    tempText = tempText.replace(/\[\[\s*([^\]#\|]+?)\s*#\^\s*([A-Za-z0-9_-]+)\s*\]\]/g, function (m, title, bid) {
        var display = title.trim() + ' ‹' + bid.trim() + '›';
        return saveRefPh('<a class="article-ref-pending" data-title="' + escInline(title.trim()) + '" data-block="' + escInline(bid.trim()) + '" data-alias="">' + escInline(display) + '</a>');
    });
    tempText = tempText.replace(/\[\[\s*([^\]#\|]+?)\s*\]\]/g, function (m, title) {
        return saveRefPh('<a class="article-link-pending" data-title="' + escInline(title.trim()) + '">' + escInline(title.trim()) + '</a>');
    });

    // 7. marked 解析 + 图片后处理 + 消毒
    let html = marked.parse(tempText);
    html = postProcessImages(html);
    html = DOMPurify.sanitize(html, { ADD_TAGS: ['details', 'summary', 'video', 'source'], ADD_ATTR: ['data-title', 'data-block', 'data-alias', 'data-callout', 'open', 'class', 'style', 'controls', 'src', 'alt'] });

    // 8. 还原占位符。引用占位符后于数学占位符创建（其内容可能嵌套数学占位符），故先还原引用、
    //    再倒序还原数学；均用全局替换，避免 $$ 与 $ 跨占位符嵌套时留下 @@MATH_PLACEHOLDER_N@@ 残留。
    refPlaceholders.slice().reverse().forEach(function (item) {
        html = html.split(item.ph).join(item.html);
    });
    placeholders.slice().reverse().forEach(({ placeholder, original }) => {
        html = html.split(placeholder).join(escapeHtml(original));
    });
    // 8.6 Restore $ and \ hidden inside inline code spans / fenced code blocks
    html = html.split(_HIDDEN_USD).join('$');
    html = html.split(_HIDDEN_BS).join('\\');

    // 9. 还原 callout 块 / 追加脚注区（md_extras.js）
    if (_mdExtras) html = _mdExtras.finish(html);

    return html;
}

// ---------- KaTeX 渲染配置 ----------
const KATEX_OPTIONS = {
    delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '\\[', right: '\\]', display: true },
        { left: '\\(', right: '\\)', display: false },
        { left: '$', right: '$', display: false }
    ],
    throwOnError: false
};


// ==========================================================================
// 题目集锦（公开主页）渲染与交互：题干/选项/多解法/图片/公式/复制
// 依赖全局：marked, DOMPurify, renderMathInElement, window.MDExtras,
//           renderLinksInline, enhanceCodeBlocks, resolveCrossArticleRefs
// ==========================================================================
(function () {
    'use strict';

    var qdata = null;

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

    function plainTextFromMd(md) {
        var s = String(md == null ? '' : md).replace(/\r\n/g, '\n');
        s = s.replace(/%%[\s\S]*?%%/g, ' ');
        s = s.replace(/!\[[^\]]*\]\([^)]*\)(\{[^}]*\})?/g, '');
        s = s.replace(/#link\[([^\]]*)\]\{[^}]*\}/g, '$1');
        s = s.replace(/\\begin\{(itemize|enumerate)\}/g, '');
        s = s.replace(/\\end\{(itemize|enumerate)\}/g, '');
        s = s.replace(/\\item\s*(?:\[([^\]]*)\])?/g, function (m, label) {
            return '\n' + (label ? '• ' + label + ' ' : '• ');
        });
        s = s.replace(/^\s*#{1,6}\s+/gm, '');
        s = s.replace(/^\s*>\s?/gm, '');
        s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
        s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
        s = s.replace(/`([^`]+)`/g, '$1');
        s = s.replace(/[ \t]+\n/g, '\n');
        s = s.replace(/\n{3,}/g, '\n\n').trim();
        return s;
    }

    function extraImagesHtml(paths, existing) {
        var out = '';
        (paths || []).forEach(function (p) {
            var path = (p && typeof p === 'object') ? (p.path || '') : (typeof p === 'string' ? p : '');
            if (!path) return;
            if (existing && existing.indexOf(path) !== -1) return;
            var w = (p && typeof p === 'object' && p.width) ? p.width : null;
            var align = (p && typeof p === 'object' && p.align) || 'center';
            var cls = 'preview-img ' + (align === 'left' ? 'img-align-left' : (align === 'right' ? 'img-align-right' : 'img-align-center'));
            var style = w ? ' style="width:' + w + '%;"' : '';
            out += '<img class="' + cls + '" src="' + String(path).replace(/"/g, '&quot;') + '" alt=""' + style + '>';
        });
        return out;
    }

    // 把 {width=N%} 转为 --img-pct 自定义属性，交给 CSS 统一控制成图尺寸（避免图过大/过小）
    function normalizeImageSizes(container) {
        if (!container) return;
        container.querySelectorAll('img.preview-img, .preview-figure').forEach(function (el) {
            var w = el.style ? el.style.width : '';
            if (w && /%\s*$/.test(w)) {
                var pct = parseFloat(w);
                if (!isNaN(pct)) el.style.setProperty('--img-pct', String(pct));
            }
            el.style.removeProperty('width');
        });
    }

    // 过长的行间公式自动缩小字号以适配卡片宽度（最多缩到 0.72em），仍超出则横向滚动
    function fitDisplayMath(container) {
        if (!container) return;
        container.querySelectorAll('.katex-display').forEach(function (el) {
            el.style.removeProperty('font-size');
            var guard = 0;
            while (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && guard < 8) {
                guard++;
                var cur = parseFloat(el.style.fontSize) || 1;
                var next = Math.max(0.72, cur * (el.clientWidth / el.scrollWidth) * 0.985);
                if (next >= cur - 0.01) break;
                el.style.fontSize = next.toFixed(2) + 'em';
            }
        });
    }

    // 清除 Markdown 多个空行产生的空白段落（<p>&nbsp;</p>），避免题干/解答出现大片空隙
    function cleanupEmptyParagraphs(container) {
        if (!container) return;
        container.querySelectorAll('p').forEach(function (p) {
            if (p.querySelector('img, video, svg, .katex, math')) return;
            var txt = (p.textContent || '').replace(/\u00a0/g, '').trim();
            if (!txt) p.remove();
        });
    }

    function afterRender(container) {
        cleanupEmptyParagraphs(container);
        normalizeImageSizes(container);
        try { renderMathInElement(container, KATEX_OPTIONS); } catch (e) { /* ignore */ }
        fitDisplayMath(container);
        if (typeof enhanceCodeBlocks === 'function') enhanceCodeBlocks(container);
        if (typeof resolveCrossArticleRefs === 'function') resolveCrossArticleRefs(container);
        decorateLinks(container);
    }

    function renderStem(data, container) {
        var html = '';
        if ((data.lead_in || '').trim()) {
            html += '<div class="q-leadin"><div class="q-leadin-label">引导语</div>' + parseMarkdownWithMath(data.lead_in) + '</div>';
        }
        html += parseMarkdownWithMath(data.content || '');
        if (data.options && data.options.length && (data.question_type === 'single_choice' || data.question_type === 'multi_choice')) {
            var layout = data.option_layout || 'single';
            var lc = layout === 'double' ? ' layout-double' : (layout === 'row' ? ' layout-row' : '');
            html += '<ol class="choice-options' + lc + '">';
            data.options.forEach(function (opt) {
                var label = (opt && opt.label) ? opt.label : '';
                var oc = (opt && opt.content) ? parseMarkdownWithMath(opt.content) : '';
                html += '<li class="choice-option-item"><span class="opt-label">' + escapeHtmlInline(label) + '.</span> <span class="opt-content">' + oc + '</span></li>';
            });
            html += '</ol>';
        }
        if ((data.conclusion || '').trim()) {
            html += '<div class="q-conclusion"><div class="q-conclusion-label">结束语</div>' + parseMarkdownWithMath(data.conclusion) + '</div>';
        }
        var extra = extraImagesHtml(data.image_paths, data.content || '');
        if (extra) html += extra;
        container.innerHTML = html;
        afterRender(container);
    }

    function renderSolution(data, container) {
        var content = data.content || '';
        container.innerHTML = content ? parseMarkdownWithMath(content) : '';
        var extra = extraImagesHtml(data.image_paths, content);
        if (extra) container.insertAdjacentHTML('beforeend', extra);
        afterRender(container);
    }

    function stemPlainText(data) {
        var parts = [];
        if ((data.lead_in || '').trim()) parts.push(plainTextFromMd(data.lead_in));
        parts.push(plainTextFromMd(data.content || ''));
        if (data.options && data.options.length) {
            var opts = data.options.map(function (o, i) {
                var label = (o && o.label) ? o.label : String.fromCharCode(65 + i);
                return label + '. ' + plainTextFromMd((o && o.content) || '');
            });
            parts.push(opts.join('\n'));
        }
        if ((data.conclusion || '').trim()) parts.push(plainTextFromMd(data.conclusion));
        return parts.filter(function (x) { return x && x.trim(); }).join('\n\n');
    }

    function fallbackCopy(text) {
        try {
            var ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            var ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (e) { return false; }
    }

    function copyText(text, btn) {
        var span = btn ? btn.querySelector('span') : null;
        function done(ok) {
            if (!btn) return;
            if (span) span.textContent = ok ? '已复制' : '复制失败';
            btn.classList.toggle('is-copied', !!ok);
            setTimeout(function () {
                var kind = btn.getAttribute('data-copy');
                if (span) span.textContent = kind === 'stem' ? '复制题干' : '复制解答';
                btn.classList.remove('is-copied');
            }, 1800);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { done(true); }).catch(function () { done(fallbackCopy(text)); });
        } else {
            done(fallbackCopy(text));
        }
    }

    function bindCopyButtons() {
        document.querySelectorAll('.copy-btn').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                if (!qdata) return;
                var kind = btn.getAttribute('data-copy');
                var text = '';
                if (kind === 'stem') {
                    text = stemPlainText(qdata);
                } else if (kind === 'solution') {
                    var idx = parseInt(btn.getAttribute('data-seq') || '0', 10);
                    var sols = qdata.analyses || [];
                    text = plainTextFromMd((sols[idx] || {}).content || '');
                }
                if (!text) return;
                copyText(text, btn);
            });
        });
    }

    function init() {
        var el = document.getElementById('question-data');
        if (!el) return;
        try { qdata = JSON.parse(el.textContent || '{}'); } catch (e) { return; }
        var stemEl = document.getElementById('questionStem');
        if (stemEl) renderStem(qdata, stemEl);
        var sols = qdata.analyses || [];
        document.querySelectorAll('[data-solution-content]').forEach(function (box) {
            var idx = parseInt(box.getAttribute('data-solution-content') || '0', 10);
            renderSolution(sols[idx] || {}, box);
        });
        bindCopyButtons();
        // 解答默认折叠：展开后重新适配一次行间公式宽度
        document.querySelectorAll('details.q-solution').forEach(function (d) {
            d.addEventListener('toggle', function () {
                if (!d.open) return;
                var body = d.querySelector('.q-solution-body');
                if (body) fitDisplayMath(body);
            });
        });
        openSolutionFromHash();
        window.addEventListener('hashchange', openSolutionFromHash);
    }

    // 从题目内链 q:<id>/analysis/<seq> 跳转过来时，展开并定位到对应解答
    function openSolutionFromHash() {
        var m = String(window.location.hash || '').match(/^#solution-(\d+)$/);
        if (!m) return;
        var det = document.querySelector('details.q-solution[data-seq="' + (parseInt(m[1], 10) - 1) + '"]');
        if (!det) return;
        det.open = true;
        var body = det.querySelector('.q-solution-body');
        if (body) fitDisplayMath(body);
        setTimeout(function () { det.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 60);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
