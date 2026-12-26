/* ==========================================================================
 * article_render.js — 文章 Obsidian markdown 渲染器（共享模块）
 * 被 article.js（编辑器）和 article_viewer.js（公开查看页）共用。
 * 提供：
 *   - renderArticleMarkdown(text) — Obsidian md → HTML（callout 编号、公式编号、交叉引用）
 *   - renderArticleToContainer(text, container) — 渲染到 DOM（含 KaTeX 排版 + 跨文引用解析）
 *   - resolveCrossArticleRefs(container) — 异步解析 [[他文#^bid]] / [[他文]] 占位
 * 支持：嵌套 callout（>>[!type]）、公式 \label/\eqref、[[#^bid]] / [[title#^bid]] 引用
 * 依赖全局：marked, DOMPurify, renderMathInElement (KaTeX), renderLinksInline (links.js)
 * 纯原生 JS，无编译。
 * ========================================================================== */

// ---------- 工具 ----------
function escapeArticleHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------- 图片 lightbox（全局统一实现）----------
// 统一管理 #imageLightbox + #lightboxImg：SPA 主页、书籍查看页、三个分享页（/q /a /m）共用。
// 元素缺失时 no-op；同时兼容带 opacity/scale 过渡（SPA）与简单 hidden 切换（分享页）两种标记。
window.zoomImage = function (src) {
    var lightbox = document.getElementById('imageLightbox');
    var lightboxImg = document.getElementById('lightboxImg');
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightbox.classList.remove('hidden');
    // 兼容分享页用 flex 直接显示
    if (lightbox.classList.contains('opacity-0') || lightbox.style.opacity === '0' || getComputedStyle(lightbox).opacity === '0') {
        lightbox.classList.remove('opacity-0');
        lightbox.style.opacity = '';
    }
    // 触发重排以启动过渡
    void lightbox.offsetHeight;
    lightbox.classList.remove('opacity-0');
    if (lightboxImg.classList.contains('scale-95')) {
        lightboxImg.classList.remove('scale-95');
        lightboxImg.classList.add('scale-100');
    }
};

window.closeLightbox = function () {
    var lightbox = document.getElementById('imageLightbox');
    var lightboxImg = document.getElementById('lightboxImg');
    if (!lightbox) return;
    var hasTransition = lightbox.classList.contains('opacity-0') === false && lightbox.style.opacity !== '0';
    if (lightboxImg && lightboxImg.classList.contains('scale-100')) {
        lightboxImg.classList.remove('scale-100');
        lightboxImg.classList.add('scale-95');
    }
    lightbox.classList.add('opacity-0');
    setTimeout(function () {
        lightbox.classList.add('hidden');
        if (lightboxImg) lightboxImg.src = '';
        lightbox.classList.remove('opacity-0'); // 清理，避免再次打开时残留
    }, 300);
};

// 全局图片点击委托：点击正文中的 <img>（不在 <a> 内）放大查看；点空白或图片本身关闭。
// 覆盖：题目卡片、编辑预览、微博卡片/预览、文章预览、批注正文、分享页。
(function () {
    function _isZoomableImg(img) {
        if (!img || img.tagName !== 'IMG') return false;
        // 排除链接内的图片（点击应跳转，不放大）
        if (img.closest('a')) return false;
        var src = img.getAttribute('src') || img.src || '';
        if (!src) return false;
        // 仅放大本地上传图、data URI、http(s) 图，避免放大装饰图标
        return src.indexOf('/static/') === 0 || src.indexOf('data:') === 0 ||
               src.indexOf('http://') === 0 || src.indexOf('https://') === 0;
    }
    document.addEventListener('click', function (e) {
        var lightbox = document.getElementById('imageLightbox');
        // 若 lightbox 正在显示，点击任意处（含图片本身）均关闭
        if (lightbox && !lightbox.classList.contains('hidden')) {
            // 不阻止链接点击（点链接时让浏览器处理）；但 lightbox 显示时一般无链接被点
            window.closeLightbox();
            return;
        }
        var img = e.target.closest('img');
        if (_isZoomableImg(img)) {
            e.preventDefault();
            window.zoomImage(img.src);
        }
    });
    // Esc 关闭
    window.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' || e.key === 'Esc') {
            var lb = document.getElementById('imageLightbox');
            if (lb && !lb.classList.contains('hidden')) {
                window.closeLightbox();
            }
        }
    });
})();

// callout 类型 → 中文标签（与后端 ARTICLE_CALLOUT_TYPES 对齐）
const ARTICLE_CALLOUT_TYPES = {
    theorem: '定理', definition: '定义', lemma: '引理', proposition: '命题',
    corollary: '推论', claim: '断言', example: '例', remark: '注', note: '注',
    problem: '问题', exercise: '习题', question: '问题', proof: '证明',
};
// callout 类型 → 英文标签（中英切换时使用）
const ARTICLE_CALLOUT_TYPES_EN = {
    theorem: 'Theorem', definition: 'Definition', lemma: 'Lemma', proposition: 'Proposition',
    corollary: 'Corollary', claim: 'Claim', example: 'Example', remark: 'Remark', note: 'Note',
    problem: 'Problem', exercise: 'Exercise', question: 'Question', proof: 'Proof',
};
// 需要编号的 callout 类型（proof 证明不编号，与后端一致）
const NUMBERED_CALLOUT_TYPES = new Set([
    'theorem', 'definition', 'lemma', 'proposition', 'corollary', 'claim',
    'example', 'remark', 'note', 'problem', 'exercise', 'question'
]);

// 按当前语言返回 callout 标签；en → Theorem/Lemma/…，zh → 定理/引理/…
function getCalloutLabel(ctype) {
    var map = (typeof window.AppLang !== 'undefined' && window.AppLang.isEn())
        ? ARTICLE_CALLOUT_TYPES_EN
        : ARTICLE_CALLOUT_TYPES;
    return map[ctype] || '';
}

function isNumberedCallout(ctype) {
    return NUMBERED_CALLOUT_TYPES.has(ctype);
}

// 查看页模式标记：true 时跨文引用打开 /a/{id}#callout-{bid}；false 时打开编辑器
window.ARTICLE_VIEWER_MODE = window.ARTICLE_VIEWER_MODE || false;

// 预编号嵌套 callout：扫描 callout 体中的嵌套 callout，按深度优先顺序分配编号到 calloutMap
// 确保后续 _resolveRefs 能正确解析嵌套 callout 的引用编号
function _prenumberNestedCallouts(txt, state) {
    var lines = txt.split('\n');
    var n = lines.length;
    var i = 0;
    while (i < n) {
        var line = lines[i];
        var calloutStart = _matchCalloutStart(line);
        if (calloutStart) {
            var ctype = calloutStart.ctype;
            var rawBodyLines = [];
            var j = i + 1;
            var inMathBlock = false;
            while (j < n) {
                var bl = lines[j];
                if (/^\s*>/.test(bl)) {
                    rawBodyLines.push(_stripGtPrefix(bl, 1));
                    var st = _stripGtPrefix(bl, 1).trim();
                    if ((st.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else if (bl.startsWith(' ') || bl.startsWith('\t')) {
                    rawBodyLines.push(bl);
                    var st2 = bl.trim();
                    if ((st2.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else if ((inMathBlock && bl.trim()) || (bl.trim() && (bl.trim().match(/\$\$/g) || []).length > 0)) {
                    rawBodyLines.push(bl);
                    var st3 = bl.trim();
                    if ((st3.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else { break; }
            }
            var blockid = null;
            var cleanedBodyLines = [];
            for (var bi = 0; bi < rawBodyLines.length; bi++) {
                var bl2 = rawBodyLines[bi];
                var trimmed = bl2.trim();
                var bm = trimmed.match(/^(\^[A-Za-z0-9_-]+)$/);
                if (bm) { if (!blockid) blockid = bm[1].slice(1); continue; }
                var inlineBm = bl2.match(/\s+(\^[A-Za-z0-9_-]+)\s*$/);
                if (inlineBm) { if (!blockid) blockid = inlineBm[1].slice(1); cleanedBodyLines.push(bl2.replace(/\s+\^[A-Za-z0-9_-]+\s*$/, '')); }
                else cleanedBodyLines.push(bl2);
            }
            if (!blockid) {
                var k = j;
                while (k < n) {
                    var cur = lines[k].trim();
                    if (!cur) { k++; continue; }
                    var bm2 = cur.match(/^(\^[A-Za-z0-9_-]+)$/);
                    if (bm2) { blockid = bm2[1].slice(1); j = k + 1; break; }
                    break;
                }
            }
            var typeLabel = getCalloutLabel(ctype);
            if (typeLabel && isNumberedCallout(ctype)) {
                state.counters[ctype] = (state.counters[ctype] || 0) + 1;
                var num = state.counters[ctype];
                if (blockid && state.calloutMap[blockid]) {
                    state.calloutMap[blockid].number = num;
                }
            }
            _prenumberNestedCallouts(cleanedBodyLines.join('\n'), state);
            i = j;
            continue;
        }
        i++;
    }
}

// ==================== 文本管线（保护数学 -> 链接 -> marked -> DOMPurify -> 还原数学）====================
function _renderTextPipeline(text, state, sections) {
    if (!text) return '';
    var placeholders = [];
    var phCounter = 0;
    function savePlaceholder(match) {
        var ph = '@@ARTMATH_' + (phCounter++) + '@@';
        placeholders.push({ ph: ph, original: match });
        return ph;
    }
    var tempText = text;
    // 保护引用链接占位符（@@ARTREF_N@@）→ 转为数学占位符，避免 marked 破坏
    if (state && state._refPlaceholders) {
        tempText = tempText.replace(/@@ARTREF_\d+@@/g, function (m) {
            var rp = state._refPlaceholders.find(function (p) { return p.ph === m; });
            if (rp) {
                var ph = '@@ARTMATH_' + (phCounter++) + '@@';
                placeholders.push({ ph: ph, original: rp.html, isRef: true });
                return ph;
            }
            return m;
        });
    }
    // 保护 $ 和 \ 在行内代码 `...` 与围栏代码块 ```...``` 中，避免被下面的数学分隔符正则
    // 当成公式抓走（否则会破坏/合并代码段）。\( \) \[ \] $$ $ 均受保护。用哨兵隐藏，marked+消毒后还原。
    var _HIDDEN_USD = '@@@USD@@@';
    var _HIDDEN_BS = '@@@BS@@@';
    tempText = tempText.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?:\n|$)/gm, function (m) {
        return m.replace(/\$/g, _HIDDEN_USD).replace(/\\/g, _HIDDEN_BS);
    });
    tempText = tempText.replace(/`([^`\n]+)`/g, function (m) {
        return m.replace(/\$/g, _HIDDEN_USD).replace(/\\/g, _HIDDEN_BS);
    });

    tempText = tempText.replace(/\$\$([\s\S]*?)\$\$/g, savePlaceholder);
    tempText = tempText.replace(/\\\[([\s\S]*?)\\\]/g, savePlaceholder);
    tempText = tempText.replace(/\\\(([\s\S]*?)\\\)/g, savePlaceholder);
    tempText = tempText.replace(/\$([^\$]+?)\$/g, savePlaceholder);

    if (typeof renderLinksInline === 'function') {
        tempText = renderLinksInline(tempText);
    }

    var html = marked.parse(tempText);
    if (typeof DOMPurify !== 'undefined') {
        html = DOMPurify.sanitize(html, { ADD_TAGS: ['details', 'summary', 'h2', 'h3', 'h4', 'video', 'source'], ADD_ATTR: ['id', 'class', 'data-blockid', 'data-title', 'data-block', 'data-alias', 'data-eqlabel', 'style', 'controls', 'src', 'alt'] });
    }

    function escapeForRestore(str) {
        return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    // 倒序 + 全局还原：后创建的占位符内容可能嵌套先创建的占位符（如 $$ 与 $ 跨占位符匹配，
    // 或 $...$ 跨越引用占位符），正序/首次匹配会留下 @@ARTMATH_N@@ 残留。
    placeholders.slice().reverse().forEach(function (item) {
        if (item.isRef) {
            // 引用链接 HTML 直接还原（不转义，含 data-blockid 等属性）
            html = html.split(item.ph).join(item.original);
        } else {
            html = html.split(item.ph).join(escapeForRestore(item.original));
        }
    });
    // 还原被隐藏在代码段/围栏块中的 $ 和 \
    html = html.split(_HIDDEN_USD).join('$');
    html = html.split(_HIDDEN_BS).join('\\');
    // 后处理：注入小节编号和 id 到 marked 生成的 <hN> 标签（仅针对本段的 sections）
    if (sections && sections.length) {
        html = _injectSectionNumbers(html, sections);
    }
    // 图片后处理
    html = _postProcessImages(html);
    return html;
}

// ---------- 图片后处理：把 {width=N align=xxx} 元数据应用到 <img> ----------
// 与 question.js 的 postProcessImages 同源，支持图片大小调节与对齐。
function _postProcessImages(html) {
    if (!html) return html;
    // 将视频文件的 <img> 标签替换为 <video> 标签
    var videoExts = /\.(mp4|webm|ogg|mov|avi|mkv|flv|wmv|m4v)(\?|$)/i;
    html = html.replace(/<img\b[^>]*src="([^"]+)"[^>]*>/g, function (match, src) {
        if (!videoExts.test(src)) return match;
        // 提取 alt 文字
        var altMatch = match.match(/alt="([^"]*)"/);
        var alt = altMatch ? altMatch[1] : '视频';
        // 提取已有的 width/align
        var styleMatch = match.match(/style="([^"]*)"/);
        var style = styleMatch ? styleMatch[1] : '';
        var clsMatch = match.match(/class="([^"]*)"/);
        var cls = clsMatch ? clsMatch[1] : 'preview-img img-align-center';
        return '<video controls class="' + cls + '" style="' + style + '" alt="' + alt + '"><source src="' + src + '">您的浏览器不支持视频播放。</video>';
    });
    var imgMetaPattern = /(<(?:img|video)\b[^>]*?>)\s*\{([^}]*)\}/g;
    // 带标题（caption=）的图先包成 <figure>：容器宽度=图片宽度，标题在图片正下方居中
    var captionedFigures = [];
    html = html.replace(imgMetaPattern, function (match, imgTag, meta) {
        var width = null, align = null, caption = null;
        var wMatch = meta.match(/width\s*=\s*(\d+(?:\.\d+)?)/);
        if (wMatch) width = parseFloat(wMatch[1]);
        var aMatch = meta.match(/align\s*=\s*(left|right|center)/);
        if (aMatch) align = aMatch[1];
        // 解析 caption：优先引号形式 caption="..."，其次无引号取到下一个键或 meta 结尾
        var cMatch = meta.match(/caption\s*=\s*"([^"]*)"/i);
        if (cMatch) {
            caption = cMatch[1];
        } else {
            cMatch = meta.match(/caption\s*=\s*([^}]+?)(?=\s+(?:width|align|caption)\s*=|\s*$)/i);
            if (cMatch) caption = cMatch[1].trim();
        }
        if (caption !== null && caption !== '') {
            var figCls = 'preview-figure'
                + (align === 'left' ? ' img-fig-left' : (align === 'right' ? ' img-fig-right' : ' img-fig-center'));
            var figStyle = width !== null ? ' style="width:' + width + '%;"' : '';
            var escCaption = String(caption).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            var fig = '<figure class="' + figCls + '"' + figStyle + '>'
                + imgTag
                + '<figcaption>' + escCaption + '</figcaption></figure>';
            var ph = '\x00FIG' + captionedFigures.length + '\x00';
            captionedFigures.push(fig);
            return ph;
        }
        var style = '';
        var cls = 'preview-img';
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
    html = html.replace(/<img\b[^>]*>/g, function (imgTag) {
        if (imgTag.indexOf('class=') !== -1) return imgTag;
        return imgTag.replace(/<img\b/, '<img class="preview-img img-align-center"');
    });
    // 兜底：没有元数据的 <video> 加默认居中类
    html = html.replace(/<video\b[^>]*>/g, function (videoTag) {
        if (videoTag.indexOf('class=') !== -1) return videoTag;
        return videoTag.replace(/<video\b/, '<video class="preview-img img-align-center"');
    });
    // 还原带标题的 figure 占位符（最后执行，避免被兜底正则干扰）
    html = html.replace(/\x00FIG(\d+)\x00/g, function (m, idx) { return captionedFigures[parseInt(idx, 10)] || ''; });
    return html;
}

// ==================== 公式编号处理（使用共享 state）====================
function _processFormulas(txt, state) {
    txt = txt.replace(/\$\$([\s\S]*?)\$\$/g, function (match, body) {
        var lm = body.match(/\\label\{([^}]+)\}/);
        if (!lm) return match;
        var key = lm[1].trim();
        state.formulaCounter++;
        state.labelMap[key] = state.formulaCounter;
        var cleaned = body.replace(/\\label\{[^}]+\}/g, '').trim();
        // 在公式前注入锚点占位符（用于 \eqref 点击跳转）
        var anchor = _saveRefPlaceholder('<a id="eq-' + escapeArticleHtml(key) + '" class="eq-anchor"></a>', state);
        return anchor + '$$' + cleaned + ' \\tag{' + state.formulaCounter + '}$$';
    });
    txt = txt.replace(/\\begin\{equation\}([\s\S]*?)\\end\{equation\}/g, function (match, body) {
        var lm = body.match(/\\label\{([^}]+)\}/);
        if (!lm) return match;
        var key = lm[1].trim();
        state.formulaCounter++;
        state.labelMap[key] = state.formulaCounter;
        var cleaned = body.replace(/\\label\{[^}]+\}/g, '').trim();
        var anchor = _saveRefPlaceholder('<a id="eq-' + escapeArticleHtml(key) + '" class="eq-anchor"></a>', state);
        return anchor + '$$' + cleaned + ' \\tag{' + state.formulaCounter + '}$$';
    });
    return txt;
}

// ==================== 脚注处理 ====================
// 解析 markdown 脚注：提取 [^id]: text 定义，替换行内 [^id] 为上标编号链接。
// 脚注定义通常在文末，行内引用在正文中。脚注编号按首次出现顺序分配。
// state.footnotes: { id → { number, text } }，state.footnoteOrder: [id, ...]
function _processFootnotes(txt, state) {
    if (!state.footnotes) state.footnotes = {};
    if (!state.footnoteOrder) state.footnoteOrder = [];
    if (!state.footnoteCounter) state.footnoteCounter = 0;

    // 1. 提取脚注定义 [^id]: text（可能跨行，直到空行或下一个定义）
    // 格式：[^id]: 第一行内容
    //           续行内容（缩进）
    var footnoteDefs = {};
    var lines = txt.split('\n');
    var resultLines = [];
    var i = 0;
    var n = lines.length;
    while (i < n) {
        var line = lines[i];
        var m = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
        if (m) {
            var fid = m[1];
            var ftext = m[2];
            var defLines = [ftext];
            // 收集续行（缩进行）
            var j = i + 1;
            while (j < n) {
                var nextLine = lines[j];
                if (nextLine.startsWith('    ') || nextLine.startsWith('\t')) {
                    defLines.push(nextLine.replace(/^(?:    |\t)/, ''));
                    j++;
                } else if (nextLine.trim() === '' && j + 1 < n && (lines[j + 1].startsWith('    ') || lines[j + 1].startsWith('\t'))) {
                    // 空行后还有缩进行
                    defLines.push('');
                    j++;
                } else {
                    break;
                }
            }
            footnoteDefs[fid] = defLines.join('\n');
            i = j;
            continue;
        }
        resultLines.push(line);
        i++;
    }

    // 2. 将脚注定义存入 state（合并，递归调用时共享）
    for (var fid2 in footnoteDefs) {
        if (!state.footnotes[fid2]) {
            state.footnoteCounter++;
            state.footnotes[fid2] = { number: state.footnoteCounter, text: footnoteDefs[fid2] };
            state.footnoteOrder.push(fid2);
        }
    }

    // 3. 替换行内引用 [^id] 为上标链接（用占位符保护，避免 marked 破坏）
    var result = resultLines.join('\n');
    // 匹配脚注引用 [^id]，但不匹配 [[^id]]（blockid 引用，前面有 [）
    // 先保护 [[^...]] 占位符，处理完脚注后还原
    var wikiRefPlaceholders = [];
    result = result.replace(/\[\[\^[^\]]+\]\]/g, function (m) {
        var ph = '@@WIKIREFPROTECT_' + wikiRefPlaceholders.length + '@@';
        wikiRefPlaceholders.push({ ph: ph, text: m });
        return ph;
    });
    result = result.replace(/\[\^([^\]]+)\]/g, function (match, fid) {
        if (state.footnotes[fid]) {
            var num = state.footnotes[fid].number;
            var html = '<sup class="article-footnote-ref"><a href="#article-footnote-' + fid + '" id="article-footnote-ref-' + fid + '" data-footnote="' + fid + '">' + num + '</a></sup>';
            // 用引用占位符保护
            if (!state._refPlaceholders) state._refPlaceholders = [];
            var ph = '@@ARTREF_' + state._refPlaceholders.length + '@@';
            state._refPlaceholders.push({ ph: ph, html: html });
            return ph;
        }
        return match; // 未找到定义，保留原文
    });

    // 还原 [[^...]] blockid 引用占位符
    wikiRefPlaceholders.forEach(function (item) {
        result = result.replace(item.ph, item.text);
    });

    return result;
}

// ==================== 小节标题编号（使用共享 state）====================
// _extractSectionBlockids(txt, state) → { text: 处理后的文本, sections: 本段的标题列表 }
// state.sectionCounters 和 state.calloutMap 跨段共享（全局编号），
// 但 sections 列表是每段独立的（避免 _injectSectionNumbers 跨段错位）。
function _extractSectionBlockids(txt, state) {
    if (!state.sectionCounters) state.sectionCounters = [0, 0, 0];
    var lines = txt.split('\n');
    var result = [];
    var sections = [];  // 本段的标题列表（独立于 state._sections）
    var i = 0;
    var n = lines.length;
    while (i < n) {
        var line = lines[i];
        var hm = line.match(/^(#{2,4})\s+(.+)$/);
        if (hm) {
            var hashes = hm[1];
            var title = hm[2].trim();
            var level = hashes.length - 2;
            // 检测标题行后的 ^blockid（跳过空行）
            var blockid = null;
            var consumedAfter = 0;
            var k = i + 1;
            while (k < n) {
                var cur = lines[k].trim();
                if (!cur) { k++; consumedAfter++; continue; }
                var bm = cur.match(/^(\^[A-Za-z0-9_-]+)$/);
                if (bm) {
                    blockid = bm[1].slice(1);
                    consumedAfter = k - i + 1;
                    break;
                }
                break;
            }
            // 层次编号：递增当前层级，重置更深层级
            state.sectionCounters[level]++;
            for (var lv = level + 1; lv < 3; lv++) state.sectionCounters[lv] = 0;
            // 跳过未使用的上层（计数为 0 的顶层不显示）
            var numParts = [];
            for (var lv2 = 0; lv2 <= level; lv2++) {
                if (lv2 < level && state.sectionCounters[lv2] === 0) continue;
                numParts.push(state.sectionCounters[lv2]);
            }
            var sectionNumber = numParts.join('.');
            // 注册到 calloutMap（跨段共享，支持 [[#^bid]] 引用）
            if (blockid) {
                state.calloutMap[blockid] = {
                    type: 'section', type_label: '§', number: sectionNumber, title: title
                };
            }
            // 保留标题行（marked 会渲染为 <hN>），但剥离 blockid 行
            result.push(line);
            if (consumedAfter > 0) {
                for (var ci = 1; ci < consumedAfter; ci++) {
                    if (i + ci < n) {
                        var skipLine = lines[i + ci].trim();
                        if (skipLine.match(/^\^[A-Za-z0-9_-]+$/)) continue;
                        result.push(lines[i + ci]);
                    }
                }
                i += consumedAfter;
            } else {
                i += 1;
            }
            // 记录标题信息供本段后处理使用
            sections.push({ hashes: hashes, title: title, number: sectionNumber, blockid: blockid });
            continue;
        }
        // 剥离独立的 ^blockid 行（非标题后的，也非 callout 的）
        if (line.match(/^\s*\^[A-Za-z0-9_-]+\s*$/)) {
            i++;
            continue;
        }
        result.push(line);
        i++;
    }
    return { text: result.join('\n'), sections: sections };
}

// 在 marked.parse() + DOMPurify 后的 HTML 上注入小节编号和 id（仅针对本段的 sections）
function _injectSectionNumbers(html, sections) {
    if (!sections || !sections.length) return html;
    var idx = 0;
    html = html.replace(/<(h[234])[^>]*>([^<]*)<\/\1>/g, function (match, tag, title) {
        if (idx >= sections.length) return match;
        var sec = sections[idx];
        var expectedTag = 'h' + sec.hashes.length;
        if (tag !== expectedTag) return match;
        idx++;
        var idAttr = sec.blockid ? ' id="callout-' + sec.blockid + '"' : '';
        return '<' + tag + ' class="article-section"' + idAttr + '>'
            + '<span class="article-section-num">' + escapeArticleHtml(sec.number) + '</span> '
            + escapeArticleHtml(sec.title)
            + '</' + tag + '>';
    });
    return html;
}

// ==================== 交叉引用解析（使用共享 state）====================
function _resolveRefs(txt, state) {
    // 用占位符保护引用链接，避免 marked.parse() 破坏 HTML 属性
    if (!state._refPlaceholders) state._refPlaceholders = [];
    txt = txt.replace(/\\eqref\{([^}]+)\}/g, function (m, key) {
        var k = key.trim();
        var num = state.labelMap[k];
        if (num !== undefined) {
            var html = '<a class="article-eqref" data-eqlabel="' + escapeArticleHtml(k) + '" href="#eq-' + escapeArticleHtml(k) + '">(' + num + ')</a>';
            return _saveRefPlaceholder(html, state);
        }
        return '<span class="article-ref-broken">??</span>';
    });
    txt = txt.replace(/\\ref\{([^}]+)\}/g, function (m, key) {
        var num = state.labelMap[key.trim()];
        return num !== undefined ? String(num) : '<span class="article-ref-broken">??</span>';
    });
    // [[#^bid|alias]] 和 [[#^bid]] → 本文章引用（用占位符保护）
    // 允许 blockid/alias/管道符前后有空格（Obsidian 语法兼容）
    txt = txt.replace(/\[\[#\^\s*([A-Za-z0-9_-]+)\s*\|\s*([^\]]+?)\s*\]\]/g, function (m, bid, alias) {
        return _saveRefPlaceholder(_buildLocalRef(bid, alias.trim(), state.calloutMap), state);
    });
    txt = txt.replace(/\[\[#\^\s*([A-Za-z0-9_-]+)\s*\]\]/g, function (m, bid) {
        return _saveRefPlaceholder(_buildLocalRef(bid, null, state.calloutMap), state);
    });
    // [[^bid|alias]] 和 [[^bid]] -> 本文章引用（省略 # 的简写，与 [[#^bid]] 等价）
    txt = txt.replace(/\[\[\^\s*([A-Za-z0-9_-]+)\s*\|\s*([^\]]+?)\s*\]\]/g, function (m, bid, alias) {
        return _saveRefPlaceholder(_buildLocalRef(bid, alias.trim(), state.calloutMap), state);
    });
    txt = txt.replace(/\[\[\^\s*([A-Za-z0-9_-]+)\s*\]\]/g, function (m, bid) {
        return _saveRefPlaceholder(_buildLocalRef(bid, null, state.calloutMap), state);
    });
    // 跨文引用（用占位符保护）
    txt = txt.replace(/\[\[\s*([^\]#\|]+?)\s*#\^\s*([A-Za-z0-9_-]+)\s*\|\s*([^\]]+?)\s*\]\]/g, function (m, title, bid, alias) {
        return _saveRefPlaceholder(_buildCrossRef(title.trim(), bid.trim(), alias.trim()), state);
    });
    txt = txt.replace(/\[\[\s*([^\]#\|]+?)\s*#\^\s*([A-Za-z0-9_-]+)\s*\]\]/g, function (m, title, bid) {
        return _saveRefPlaceholder(_buildCrossRef(title.trim(), bid.trim(), null), state);
    });
    txt = txt.replace(/\[\[\s*([^\]#\|]+?)\s*\|\s*([^\]]+?)\s*\]\]/g, function (m, title, alias) {
        return _saveRefPlaceholder(_buildCrossLink(title.trim(), alias.trim()), state);
    });
    txt = txt.replace(/\[\[\s*([^\]#\|]+?)\s*\]\]/g, function (m, title) {
        return _saveRefPlaceholder(_buildCrossLink(title.trim(), null), state);
    });
    return txt;
}

// 保存引用链接 HTML 为占位符，返回占位符文本
function _saveRefPlaceholder(html, state) {
    if (!state._refPlaceholders) state._refPlaceholders = [];
    var ph = '@@ARTREF_' + state._refPlaceholders.length + '@@';
    state._refPlaceholders.push({ ph: ph, html: html });
    return ph;
}

// ---------- 引用构建辅助 ----------
function _buildLocalRef(bid, alias, calloutMap) {
    var info = calloutMap[bid];
    if (info) {
        var txt;
        if (info.type === 'section') {
            // 小节引用：§1.1
            txt = alias || ((info.type_label || '§') + info.number);
        } else {
            var label = info.type_label || info.type;
            var defaultTxt = info.number !== null ? (label + ' ' + info.number) : (info.title || label);
            txt = alias || defaultTxt;
        }
        return '<a href="#callout-' + bid + '" class="article-ref" data-blockid="' + bid + '">' + escapeArticleHtml(txt) + '</a>';
    }
    return '<a href="#callout-' + bid + '" class="article-ref article-ref-broken">' + escapeArticleHtml(alias || bid) + '</a>';
}

function _buildCrossRef(title, bid, alias) {
    var display = alias || (title + ' ‹' + bid + '›');
    return '<a class="article-ref-pending" data-title="' + escapeArticleHtml(title) + '" data-block="' + escapeArticleHtml(bid) + '" data-alias="' + escapeArticleHtml(alias || '') + '">' + escapeArticleHtml(display) + '</a>';
}

function _buildCrossLink(title, alias) {
    var display = alias || title;
    return '<a class="article-link-pending" data-title="' + escapeArticleHtml(title) + '">' + escapeArticleHtml(display) + '</a>';
}

// ==================== Callout 起始行匹配 ====================
// 匹配 >+[!type]（> 的数量表示嵌套深度），>+[!type]+ title 或 >+[!type]- title
// 返回 { ctype, fold, title, gtDepth } 或 null
function _matchCalloutStart(line) {
    var m = line.match(/^\s*(>+)\s*\[!([^\]]+)\]([+-]?)\s*(.*)$/);
    if (!m) return null;
    return { ctype: m[2].trim().toLowerCase(), fold: m[3], title: m[4].trim(), gtDepth: m[1].length };
}

// 计算 > 前缀深度（用于判断嵌套层级）
function _getGtDepth(line) {
    var m = line.match(/^(\s*>(?:\s*>)*)/);
    if (!m) return 0;
    var prefix = m[1];
    var depth = 0;
    for (var i = 0; i < prefix.length; i++) {
        if (prefix[i] === '>') depth++;
    }
    return depth;
}

// 从行首剥离指定数量的 > 前缀（每层 > 可带前后空格）
function _stripGtPrefix(line, depth) {
    var remaining = line;
    for (var d = 0; d < depth; d++) {
        remaining = remaining.replace(/^\s*>\s?/, '');
    }
    return remaining;
}

// 判断文本是否包含嵌套 callout（行首 >[! 模式）
function _hasNestedCallout(text) {
    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
        if (/^\s*>\s*\[!/.test(lines[i])) return true;
    }
    return false;
}

// ==================== 主渲染函数 ====================
// renderArticleMarkdown(text) → { html, calloutMap, labelMap }
// 使用共享 state 支持递归嵌套 callout 时的全局编号。
function renderArticleMarkdown(text, _state) {
    if (!text) return { html: '', calloutMap: {}, labelMap: {} };

    // 初始化或复用共享状态（递归调用时传入）
    var state = _state || { counters: {}, formulaCounter: 0, calloutMap: {}, labelMap: {} };

    // 0. 统一换行符（处理 Windows \r\n）
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    // 1. 剥离 Obsidian 注释 %%...%%
    text = text.replace(/%%[\s\S]*?%%/g, '');

    // 1.5 处理脚注：提取脚注定义、替换行内引用 [^id] 为上标链接
    text = _processFootnotes(text, state);

    var lines = text.split('\n');
    var n = lines.length;

    // 2. 解析 callout 结构 → 分段
    var segments = [];
    var textBuffer = [];
    var i = 0;

    function flushText() {
        if (textBuffer.length > 0) {
            segments.push({ type: 'text', content: textBuffer.join('\n') });
            textBuffer = [];
        }
    }

    while (i < n) {
        var line = lines[i];
        var calloutStart = _matchCalloutStart(line);
        if (calloutStart) {
            flushText();
            var ctype = calloutStart.ctype;
            var fold = calloutStart.fold;
            var title = calloutStart.title;

            // 收集 callout 体行：连续 > 行（任意深度 >= 1）+ 缩进行 + 公式块内续行。
            // 多行公式 $$...$$ 中间的行可能不带 > 前缀也不缩进，需追踪 $$ 状态。
            // 注意：空行不当作公式续行（避免 $$ 计数被 $$...\Box$ 等混合用法干扰）。
            var rawBodyLines = [];
            var j = i + 1;
            var inMathBlock = false;
            while (j < n) {
                var bl = lines[j];
                if (/^\s*>/.test(bl)) {
                    rawBodyLines.push(_stripGtPrefix(bl, 1));
                    var stripped = _stripGtPrefix(bl, 1).trim();
                    if ((stripped.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else if (bl.startsWith(' ') || bl.startsWith('\t')) {
                    rawBodyLines.push(bl);
                    var stripped2 = bl.trim();
                    if ((stripped2.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else if (inMathBlock && bl.trim()) {
                    // 公式块内的非空续行（不带 > 也不缩进）
                    rawBodyLines.push(bl);
                    var stripped3 = bl.trim();
                    if ((stripped3.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else if (bl.trim() && (bl.trim().match(/\$\$/g) || []).length > 0) {
                    // 单行 $$...$$ 公式（开始和结束在同一行，$$ 计数为偶数）
                    rawBodyLines.push(bl);
                    var stripped4 = bl.trim();
                    if ((stripped4.match(/\$\$/g) || []).length % 2 === 1) inMathBlock = !inMathBlock;
                    j++;
                } else {
                    break;
                }
            }

            // 在体行中查找并剥离 ^blockid
            var blockid = null;
            var cleanedBodyLines = [];
            for (var bi = 0; bi < rawBodyLines.length; bi++) {
                var bl2 = rawBodyLines[bi];
                var trimmed = bl2.trim();
                var bm = trimmed.match(/^(\^[A-Za-z0-9_-]+)$/);
                if (bm) {
                    if (!blockid) blockid = bm[1].slice(1);
                    continue;
                }
                var inlineBm = bl2.match(/\s+(\^[A-Za-z0-9_-]+)\s*$/);
                if (inlineBm) {
                    if (!blockid) blockid = inlineBm[1].slice(1);
                    cleanedBodyLines.push(bl2.replace(/\s+\^[A-Za-z0-9_-]+\s*$/, ''));
                } else {
                    cleanedBodyLines.push(bl2);
                }
            }

            // callout 体后查找 ^blockid（跳过空行）
            if (!blockid) {
                var k = j;
                while (k < n) {
                    var cur = lines[k].trim();
                    if (!cur) { k++; continue; }
                    var bm2 = cur.match(/^(\^[A-Za-z0-9_-]+)$/);
                    if (bm2) {
                        blockid = bm2[1].slice(1);
                        j = k + 1;
                        break;
                    }
                    break;
                }
            }

            var typeLabel = getCalloutLabel(ctype);
            // 编号延迟到渲染阶段（确保嵌套 callout 按文档顺序编号）
            if (blockid) {
                // 先注册到 calloutMap（编号稍后在渲染时填充）
                state.calloutMap[blockid] = { type: ctype, type_label: typeLabel, number: null, title: title };
            }

            segments.push({
                type: 'callout',
                ctype: ctype,
                fold: fold,
                title: title,
                blockid: blockid,
                number: null,  // 渲染时分配
                typeLabel: typeLabel,
                bodyText: cleanedBodyLines.join('\n')
            });
            i = j;
            continue;
        }
        textBuffer.push(line);
        i++;
    }
    flushText();

    // 注意：不在此处剥离 ^blockid 行，因为 _extractSectionBlockids 需要先检测它们。
    // _extractSectionBlockids 会自行剥离标题后的 blockid，其余独立 blockid 行
    // 会在各段的 _renderTextPipeline 中被 marked 忽略（空行）。

    // 3 & 4 & 5 & 6. 渲染各段（公式编号 + 引用解析 + callout 体递归 + 文本管线）
    var htmlParts = [];
    for (var si2 = 0; si2 < segments.length; si2++) {
        var seg = segments[si2];
        if (seg.type === 'callout') {
            // 编号：在渲染 callout 体之前分配（确保嵌套 callout 按文档深度优先顺序编号）
            if (seg.typeLabel && isNumberedCallout(seg.ctype)) {
                state.counters[seg.ctype] = (state.counters[seg.ctype] || 0) + 1;
                seg.number = state.counters[seg.ctype];
                if (seg.blockid && state.calloutMap[seg.blockid]) {
                    state.calloutMap[seg.blockid].number = seg.number;
                }
            }
            // 小节编号 + 公式编号
            var secResult = _extractSectionBlockids(seg.bodyText, state);
            seg.bodyText = secResult.text;
            seg._sections = secResult.sections;
            seg.bodyText = _processFormulas(seg.bodyText, state);

            // callout 体渲染：若有嵌套 callout，先递归渲染（编号嵌套 callout），再解析引用
            // 否则直接解析引用后渲染
            var bodyHtml;
            if (_hasNestedCallout(seg.bodyText)) {
                // 递归渲染：内部会编号嵌套 callout + 解析引用 + 生成 HTML
                bodyHtml = renderArticleMarkdown(seg.bodyText, state).html;
            } else {
                // 无嵌套：先解析引用（calloutMap 中本 callout 编号已就绪），再渲染
                seg.bodyText = _resolveRefs(seg.bodyText, state);
                bodyHtml = _renderTextPipeline(seg.bodyText, state, seg._sections);
            }

            // 构建标题头（无图标）
            var typeLabel2 = seg.typeLabel;
            var headerLabel;
            if (typeLabel2) {
                headerLabel = typeLabel2 + (seg.number !== null ? ' ' + seg.number : '');
            } else {
                headerLabel = seg.ctype.charAt(0).toUpperCase() + seg.ctype.slice(1);
            }
            var headerHtml = '<div class="article-callout-header">'
                + '<span class="article-callout-label">' + escapeArticleHtml(headerLabel) + '</span>'
                + (seg.title ? '<span class="article-callout-title">' + escapeArticleHtml(seg.title) + '</span>' : '')
                + '</div>';

            var foldable = seg.fold === '+' || seg.fold === '-';
            var openAttr = seg.fold === '-' ? '' : 'open';
            var idAttr = seg.blockid ? ' id="callout-' + seg.blockid + '"' : '';

            if (foldable) {
                htmlParts.push('<details class="article-callout callout-' + seg.ctype + '"' + idAttr + ' ' + openAttr + '>'
                    + '<summary class="article-callout-summary">' + headerHtml + '</summary>'
                    + '<div class="article-callout-body">' + bodyHtml + '</div>'
                    + '</details>');
            } else {
                htmlParts.push('<div class="article-callout callout-' + seg.ctype + '"' + idAttr + '>'
                    + headerHtml
                    + '<div class="article-callout-body">' + bodyHtml + '</div>'
                    + '</div>');
            }
        } else {
            // 文本段：小节编号 + 公式编号 + 引用解析 + 文本管线
            var secResult2 = _extractSectionBlockids(seg.content, state);
            seg.content = secResult2.text;
            seg.content = _processFormulas(seg.content, state);
            seg.content = _resolveRefs(seg.content, state);
            htmlParts.push(_renderTextPipeline(seg.content, state, secResult2.sections));
        }
    }

    // 7. 附加脚注区域（仅顶层调用，非递归）
    var finalHtml = htmlParts.join('\n');
    if (!_state && state.footnoteOrder && state.footnoteOrder.length > 0) {
        var fnHtml = '<div class="article-footnotes"><hr class="article-footnotes-divider">';
        state.footnoteOrder.forEach(function (fid) {
            var fn = state.footnotes[fid];
            // 脚注内容走文本管线渲染（支持数学公式、加粗等）
            var fnContent = _renderTextPipeline(fn.text, state);
            fnHtml += '<div class="article-footnote-item" id="article-footnote-' + fid + '">'
                + '<span class="article-footnote-num">' + fn.number + '.</span> '
                + fnContent
                + ' <a href="#article-footnote-ref-' + fid + '" class="article-footnote-back" title="返回正文">↩</a>'
                + '</div>';
        });
        fnHtml += '</div>';
        finalHtml += fnHtml;
    }

    return { html: finalHtml, calloutMap: state.calloutMap, labelMap: state.labelMap };
}

// ==================== 渲染到容器 ====================
// 微博/短文渲染用：把「软换行」转成 Markdown 硬换行（行尾两空格），
// 使输入框里的分行在渲染后仍分行（不合并成一段）。
// 跳过：代码围栏内、空行（段落分隔）、块级元素行（标题/列表/引用/表格）、行间公式块。
function MDPreserveLineBreaks(text) {
    var s = String(text == null ? '' : text);
    if (!s) return s;
    var lines = s.split('\n');
    var out = [];
    var inFence = false;
    var mathOpen = 0;   // $$ 累计出现次数（奇偶判断是否在块公式内）
    for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        var isFence = /^\s*(```|~~~)/.test(line);
        if (isFence) inFence = !inFence;
        var isBlank = !line.trim();
        var isBlockStart = /^\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\|)/.test(line);
        var isMathLine = /^\s*(\$\$|\\\[)/.test(line);
        var nextBlank = (i + 1 >= lines.length) || !lines[i + 1].trim();
        var prevBlank = (i > 0) && !lines[i - 1].trim();   // 文件首行不算空行分隔
        var inMath = (mathOpen % 2 === 1) || isMathLine;
        var needBreak = !inFence && !isFence && !isBlank && !nextBlank && !prevBlank
            && !isBlockStart && !inMath;
        out.push(needBreak ? line.replace(/\s+$/, '') + '  ' : line);
        if ((line.match(/\$\$/g) || []).length % 2 === 1) mathOpen++;
    }
    return out.join('\n');
}
window.MDPreserveLineBreaks = MDPreserveLineBreaks;

function renderArticleToContainer(text, container) {
    if (!container) return;
    var result = renderArticleMarkdown(text);
    container.innerHTML = result.html;
    // KaTeX 排版
    if (typeof renderMathInElement === 'function') {
        try {
            renderMathInElement(container, {
                delimiters: [
                    { left: '$$', right: '$$', display: true },
                    { left: '\\[', right: '\\]', display: true },
                    { left: '$', right: '$', display: false },
                    { left: '\\(', right: '\\)', display: false }
                ],
                throwOnError: false
            });
        } catch (e) { /* ignore */ }
    }
    // 代码块增强（复制按钮 + 折叠 + 语言标签）
    if (typeof enhanceCodeBlocks === 'function') {
        enhanceCodeBlocks(container);
    }
    // 绑定本地引用点击：平滑滚动 + 展开折叠的 callout
    _bindLocalRefClicks(container);
    // 异步解析跨文引用
    resolveCrossArticleRefs(container);
}

// 点击本文引用 [[#^bid]] 时：展开目标 callout（若折叠）+ 平滑滚动
function _bindLocalRefClicks(container) {
    // 同时匹配 data-blockid 属性和 href="#callout-xxx" 模式（双重保险）
    var refs = container.querySelectorAll('a.article-ref');
    refs.forEach(function (el) {
        el.addEventListener('click', function (e) {
            e.preventDefault();
            // 优先从 data-blockid 获取，其次从 href 解析
            var bid = el.getAttribute('data-blockid');
            if (!bid) {
                var href = el.getAttribute('href') || '';
                var hm = href.match(/#callout-(.+)$/);
                if (hm) bid = hm[1];
            }
            if (!bid) return;
            var target = document.getElementById('callout-' + bid);
            if (!target) return;
            // 若是折叠的 <details>，展开它（含所有祖先 details）
            var parent = target;
            while (parent) {
                if (parent.tagName === 'DETAILS') {
                    parent.setAttribute('open', 'open');
                }
                parent = parent.parentElement;
                if (parent === container) break;
            }
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.classList.add('callout-highlight');
            setTimeout(function () { target.classList.remove('callout-highlight'); }, 2000);
        });
    });
    // 公式引用 \eqref{key} → 点击跳转到对应公式锚点 #eq-<key>
    var eqrefs = container.querySelectorAll('a.article-eqref');
    eqrefs.forEach(function (el) {
        el.addEventListener('click', function (e) {
            e.preventDefault();
            var key = el.getAttribute('data-eqlabel');
            if (!key) return;
            var target = document.getElementById('eq-' + key);
            if (!target) return;
            // 展开祖先折叠的 <details>
            var parent = target;
            while (parent) {
                if (parent.tagName === 'DETAILS') parent.setAttribute('open', 'open');
                parent = parent.parentElement;
                if (parent === container) break;
            }
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            // 高亮公式容器（KaTeX 渲染的 .katex-display）
            var highlightTarget = target.nextElementSibling && target.nextElementSibling.classList.contains('katex-display')
                ? target.nextElementSibling : target;
            highlightTarget.classList.add('eq-highlight');
            setTimeout(function () { highlightTarget.classList.remove('eq-highlight'); }, 2000);
        });
    });
}

// ==================== 跨文引用异步解析 ====================
function resolveCrossArticleRefs(container) {
    if (!container) return;

    var pending = container.querySelectorAll('.article-ref-pending');
    pending.forEach(function (el) {
        var title = el.getAttribute('data-title');
        var bid = el.getAttribute('data-block');
        var alias = el.getAttribute('data-alias');
        if (!title || !bid) return;
        fetch('/api/articles/resolve-title?title=' + encodeURIComponent(title))
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (!data) { el.classList.add('article-ref-broken'); return null; }
                return fetch('/api/articles/' + data.id + '/resolve-block/' + encodeURIComponent(bid))
                    .then(function (r) { return r.ok ? r.json() : null; });
            })
            .then(function (binfo) {
                if (binfo) {
                    // 显示格式：文章标题 › 模块标签（如「指数 › 定理 4」）
                    var displayText = alias || (binfo.article_title + ' › ' + binfo.ref_text);
                    el.textContent = displayText;
                    el.title = displayText;
                    el.classList.remove('article-ref-pending');
                    el.classList.add('article-ref');
                    el.style.cursor = 'pointer';
                    el.onclick = function (e) {
                        e.preventDefault();
                        _navigateToArticleBlock(binfo.article_id, bid);
                    };
                } else {
                    el.classList.add('article-ref-broken');
                }
            })
            .catch(function () { el.classList.add('article-ref-broken'); });
    });

    var linkPending = container.querySelectorAll('.article-link-pending');
    linkPending.forEach(function (el) {
        var title = el.getAttribute('data-title');
        if (!title) return;
        fetch('/api/articles/resolve-title?title=' + encodeURIComponent(title))
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
                if (data) {
                    el.classList.remove('article-link-pending');
                    el.classList.add('article-ref');
                    el.style.cursor = 'pointer';
                    el.onclick = function (e) {
                        e.preventDefault();
                        _navigateToArticleBlock(data.id, null);
                    };
                } else {
                    el.classList.add('article-ref-broken');
                }
            })
            .catch(function () { el.classList.add('article-ref-broken'); });
    });
}

// 导航到文章的某个 block
function _navigateToArticleBlock(articleId, blockId) {
    // 始终在新标签页打开文章分享页 /a/{id}#callout-{bid}
    var url = '/a/' + articleId;
    if (blockId) url += '#callout-' + blockId;
    window.open(url, '_blank', 'noopener,noreferrer');
}

// ==========================================================================
// 代码块增强：为 markdown 渲染出的 <pre><code> 添加「语言标签 + 复制按钮 + 折叠」
// 在所有渲染管线（editor.js 预览/卡片、question.js 单页、article_render.js 文章/批注/翻译）
// 的 renderMathInElement 之后调用 enhanceCodeBlocks(container)。
// 用 addEventListener 绑定（DOMPurify 会剥离内联 onclick），保持 <pre><code> 结构
// 以便 KaTeX auto-render 默认跳过代码块内的 $。
// ==========================================================================
window.enhanceCodeBlocks = function (container) {
    if (!container) return;
    var pres = container.querySelectorAll('pre');
    pres.forEach(function (pre) {
        if (pre.closest('.code-block')) return;  // 已增强
        if (pre.parentElement && pre.parentElement.classList.contains('code-block')) return;
        var code = pre.querySelector('code');
        if (!code) return;
        // 提取语言标签（marked 输出 <code class="language-xxx">）
        var lang = '';
        var codeClass = (code.getAttribute('class') || '');
        var lm = codeClass.match(/language-([\w+-]+)/);
        if (lm) lang = lm[1];
        var codeText = code.textContent || '';

        // 构造包裹结构
        var wrapper = document.createElement('div');
        wrapper.className = 'code-block';
        var header = document.createElement('div');
        header.className = 'code-block-header';
        var langLabel = document.createElement('span');
        langLabel.className = 'code-lang';
        langLabel.textContent = lang || '代码';
        var copyBtn = document.createElement('button');
        copyBtn.className = 'code-copy-btn';
        copyBtn.type = 'button';
        copyBtn.title = '复制代码';
        copyBtn.innerHTML = '复制';
        var collapseBtn = document.createElement('button');
        collapseBtn.className = 'code-collapse-btn';
        collapseBtn.type = 'button';
        collapseBtn.title = '折叠/展开';
        collapseBtn.innerHTML = '−';
        header.appendChild(langLabel);
        header.appendChild(copyBtn);
        header.appendChild(collapseBtn);

        pre.parentNode.insertBefore(wrapper, pre);
        wrapper.appendChild(header);
        wrapper.appendChild(pre);

        // 语法高亮（highlight.js）
        if (typeof hljs !== 'undefined' && hljs) {
            try {
                // 移除 marked 加的 language-xxx class（hljs 会自己加 hljs class）
                hljs.highlightElement(code);
            } catch (e) { /* 高亮失败则保留纯文本 */ }
        }

        // 复制
        copyBtn.addEventListener('click', function () {
            var txt = codeText;
            function done(ok) {
                copyBtn.innerHTML = ok
                    ? '已复制'
                    : '失败';
                copyBtn.classList.add(ok ? 'copied' : 'copy-fail');
                setTimeout(function () {
                    copyBtn.innerHTML = '复制';
                    copyBtn.classList.remove('copied', 'copy-fail');
                }, 1500);
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(function () { done(true); }).catch(function () { _fallbackCopy(txt, done); });
            } else {
                _fallbackCopy(txt, done);
            }
        });
        // 折叠
        collapseBtn.addEventListener('click', function () {
            wrapper.classList.toggle('collapsed');
            collapseBtn.innerHTML = wrapper.classList.contains('collapsed')
                ? '+'
                : '−';
        });
        // 双击 header 也可折叠
        langLabel.addEventListener('click', function () { collapseBtn.click(); });
    });
};

// 降级复制（无 clipboard API 时）
function _fallbackCopy(text, done) {
    try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        done(ok);
    } catch (e) { done(false); }
}

// ==========================================================================
// 插入代码块到 textarea 光标处（编辑器工具栏「插入代码」按钮用）
// 若有选中文本，包裹为 ```lang\n选中文本\n```；否则插入 ```\n\n``` 骨架。
// 仿 doInsertQuestionLink 的滚动保持 + dispatch input 模式（触发实时预览）。
// ==========================================================================
window.insertCodeBlock = function (targetTextareaId) {
    var textarea = document.getElementById(targetTextareaId);
    if (!textarea) {
        if (typeof showToast === 'function') showToast('未找到目标编辑框', 'error');
        return;
    }
    var lang = window.prompt('请输入代码语言（可留空，如 python / javascript / latex）', '') || '';
    lang = lang.trim();
    var startPos = textarea.selectionStart;
    var endPos = textarea.selectionEnd;
    var originalVal = textarea.value;
    var savedScrollTop = textarea.scrollTop;
    var selected = originalVal.substring(startPos, endPos);
    var fence = '```' + (lang || '');
    var insertText;
    if (selected) {
        insertText = '\n' + fence + '\n' + selected + '\n```\n';
    } else {
        insertText = '\n' + fence + '\n\n```\n';
    }
    var prefix = (startPos > 0 && !/\s$/.test(originalVal.slice(0, startPos))) ? '' : '';
    textarea.value = originalVal.substring(0, startPos) + prefix + insertText + originalVal.substring(endPos);
    // 光标定位到代码块内部空行
    var codeStart = startPos + prefix + fence.length + 1;
    var newCursorPos = selected ? (codeStart + selected.length) : codeStart;
    textarea.scrollTop = savedScrollTop;
    textarea.setSelectionRange(newCursorPos, newCursorPos);
    textarea.scrollTop = savedScrollTop;
    requestAnimationFrame(function () {
        textarea.scrollTop = savedScrollTop;
        requestAnimationFrame(function () { textarea.scrollTop = savedScrollTop; });
    });
    textarea.dispatchEvent(new Event('input'));
    if (typeof showToast === 'function') showToast('已插入代码块');
    textarea.focus();
};
