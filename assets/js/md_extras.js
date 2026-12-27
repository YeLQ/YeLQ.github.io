/* ==========================================================================
 * md_extras.js — 题目/解析 Markdown 扩展：脚注（footnote）与 Obsidian callout
 * 供三处渲染管线复用（editor.js / question.js / cw_play.js 的 parseMarkdownWithMath）。
 *
 * 用法（在渲染函数开头与返回前各加一行）：
 *   var _x = (typeof window.MDExtras === 'function') ? window.MDExtras(text, renderSelf) : null;
 *   if (_x) text = _x.text;
 *   ... 原有管线（marked + sanitize + 数学还原）...
 *   if (_x) html = _x.finish(html);
 *
 * 支持语法（与文章一致）：
 *   · 脚注：正文 [^id]，定义 [^id]: 内容（可多行缩进续写）
 *   · callout：> [!theorem] 标题 / > 内容；[!type]- 折叠、[!type]+ 展开；>> [!x] 嵌套
 * 纯原生 JS、无编译。
 * ========================================================================== */

(function () {
    'use strict';

    // KaTeX：允许公式内 \href / \url（公式内脚注上标需要 \href 链接），其余命令仍按默认严格策略
    (function injectKatexTrust() {
        function withTrust(opts) {
            var o = opts || {};
            if (typeof o.trust === 'undefined') {
                o.trust = function (context) {
                    return context && (context.command === '\\href' || context.command === '\\url');
                };
            }
            return o;
        }
        try {
            if (typeof window.renderMathInElement === 'function' && !window.__mdExtrasTrustWrapped) {
                var orig = window.renderMathInElement;
                window.renderMathInElement = function (el, opts) { return orig(el, withTrust(opts)); };
                window.__mdExtrasTrustWrapped = true;
            }
            if (window.katex && typeof window.katex.render === 'function' && !window.katex.__mdExtrasTrustWrapped) {
                var origRender = window.katex.render;
                window.katex.render = function (expr, el, opts) { return origRender(expr, el, withTrust(opts)); };
                window.katex.__mdExtrasTrustWrapped = true;
            }
        } catch (e) { /* ignore */ }
    })();

    // 中文别名 → 标准英文类型 key（对齐常见数学/学术 callout 与 Obsidian 惯用法）
    var CHINESE_CALLOUT_MAP = {
        '定理': 'theorem',
        '定义': 'definition',
        '引理': 'lemma',
        '命题': 'proposition',
        '推论': 'corollary',
        '结论': 'corollary',
        '断言': 'claim',
        '例': 'example',
        '例题': 'example',
        '范例': 'example',
        '注': 'remark',
        '备注': 'remark',
        '说明': 'remark',
        '问题': 'problem',
        '习题': 'exercise',
        '思考': 'question',
        '证明': 'proof',
        '证': 'proof',
        '解': 'proof',
        '解答': 'proof',
        '解析': 'proof',
        '提示': 'tip',
        '注意': 'caution',
        '警告': 'warning',
        '危险': 'danger',
        '重要': 'important',
        '待办': 'todo',
        '摘要': 'abstract',
        '总结': 'summary',
        '引用': 'quote'
    };

    // 标准英文类型 → 中文显示名
    var CALLOUT_TYPES = {
        theorem: '定理', definition: '定义', lemma: '引理', proposition: '命题',
        corollary: '推论', claim: '断言', example: '例', remark: '注', note: '注',
        problem: '问题', exercise: '习题', question: '问题', proof: '证明',
        tip: '提示', hint: '提示', important: '重要',
        info: '信息', todo: '待办',
        success: '成功', check: '成功', done: '成功',
        warning: '警告', caution: '注意', attention: '注意',
        failure: '失败', fail: '失败', missing: '缺失',
        danger: '危险', error: '错误', bug: '缺陷',
        abstract: '摘要', summary: '总结', tldr: '摘要',
        quote: '引用', cite: '引用'
    };

    // 标准英文类型 → 英文显示名
    var CALLOUT_TYPES_EN = {
        theorem: 'Theorem', definition: 'Definition', lemma: 'Lemma', proposition: 'Proposition',
        corollary: 'Corollary', claim: 'Claim', example: 'Example', remark: 'Remark', note: 'Note',
        problem: 'Problem', exercise: 'Exercise', question: 'Question', proof: 'Proof',
        tip: 'Tip', hint: 'Hint', important: 'Important',
        info: 'Info', todo: 'Todo',
        success: 'Success', check: 'Check', done: 'Done',
        warning: 'Warning', caution: 'Caution', attention: 'Attention',
        failure: 'Failure', fail: 'Fail', missing: 'Missing',
        danger: 'Danger', error: 'Error', bug: 'Bug',
        abstract: 'Abstract', summary: 'Summary', tldr: 'TL;DR',
        quote: 'Quote', cite: 'Cite'
    };

    // 类型 → CSS 主题色（md-callout-<tone>）
    var TYPE_TONE = {
        theorem: 'blue', definition: 'violet', lemma: 'blue', proposition: 'blue',
        corollary: 'blue', claim: 'amber', example: 'green', remark: 'slate', note: 'slate',
        problem: 'orange', exercise: 'green', question: 'orange', proof: 'rose',
        tip: 'green', hint: 'green', important: 'amber',
        info: 'blue', todo: 'amber',
        success: 'green', check: 'green', done: 'green',
        warning: 'amber', caution: 'amber', attention: 'amber',
        failure: 'rose', fail: 'rose', missing: 'rose',
        danger: 'rose', error: 'rose', bug: 'rose',
        abstract: 'violet', summary: 'violet', tldr: 'violet',
        quote: 'slate', cite: 'slate'
    };

    var _uidSeq = 0;
    var _calloutSeq = 0;

    function isEn() {
        try { return !!(window.AppLang && typeof window.AppLang.isEn === 'function' && window.AppLang.isEn()); }
        catch (e) { return false; }
    }
    function calloutLabel(type, rawType) {
        var map = isEn() ? CALLOUT_TYPES_EN : CALLOUT_TYPES;
        // 中文输入的类型名直接作为标题（[!解] → 「解」、[!解答] → 「解答」），
        // 避免被归一化成同义类型后显示成别的名字（如 解/解答/解析 → 证明）。
        if (rawType && /[\u4e00-\u9fa5]/.test(rawType)) return rawType;
        if (map[type]) return map[type];
        if (rawType) return rawType.charAt(0).toUpperCase() + rawType.slice(1);
        return type || '';
    }
    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function escAttr(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // callout 起始行：> [!type] 标题（支持中文、[!type:]、[!type]+展开、[!type]-折叠、嵌套多层 >）
    function matchCalloutStart(line) {
        var m = String(line).match(/^\s{0,3}(>+)\s*\[!([^\]]+)\]([+-]?)\s*(.*)$/);
        if (!m) return null;

        var gtDepth = m[1].length;
        var rawInside = m[2].trim();
        var fold = m[3] || '';
        var extraTitle = (m[4] || '').trim();

        // 兼容中括号内携带冒号或管道符的情况，例如 [!证明:]、[!proof: 详细说明]、[!proof|详细说明]
        var rawType = rawInside;
        var inlineTitle = '';
        var seps = [];
        var colonIdx = rawInside.indexOf(':');
        var fullColonIdx = rawInside.indexOf('：');
        var pipeIdx = rawInside.indexOf('|');
        if (colonIdx !== -1) seps.push({ idx: colonIdx, len: 1 });
        if (fullColonIdx !== -1) seps.push({ idx: fullColonIdx, len: 1 });
        if (pipeIdx !== -1) seps.push({ idx: pipeIdx, len: 1 });
        if (seps.length > 0) {
            seps.sort(function (a, b) { return a.idx - b.idx; });
            rawType = rawInside.slice(0, seps[0].idx).trim();
            inlineTitle = rawInside.slice(seps[0].idx + seps[0].len).trim();
        }

        // 剥离末尾可能残留的冒号
        rawType = rawType.replace(/[:：]+$/, '').trim();
        if (!rawType) return null;

        var lower = rawType.toLowerCase();
        // 归一化类型：优先查中文映射，其次查小写，兜底为 lower
        var normType = CHINESE_CALLOUT_MAP[rawType] || CHINESE_CALLOUT_MAP[lower] || lower;

        var title = extraTitle || inlineTitle;
        var label = calloutLabel(normType, rawType);

        return {
            type: normType,
            rawType: rawType,
            label: label,
            fold: fold,
            title: title,
            gtDepth: gtDepth
        };
    }
    function stripQuotePrefix(line) {
        return String(line).replace(/^\s{0,3}>\s?/, '');
    }
    function isQuoteLine(line) {
        return /^\s{0,3}>/.test(String(line));
    }

    function calloutHtml(info, innerHtml) {
        var lab = info.label || calloutLabel(info.type, info.rawType);
        var tone = TYPE_TONE[info.type] || 'blue';
        var titleHtml = info.title
            ? '<span class="md-callout-title">' + esc(info.title) + '</span>'
            : '';
        var head = '<span class="md-callout-label">' + esc(lab || info.type) + '</span>' + titleHtml;
        var body = '<div class="md-callout-body">' + (innerHtml || '') + '</div>';

        // fold: '+' 表示可折叠且默认展开 (<details open>)；'-' 表示可折叠且默认折叠 (<details>)
        if (info.fold === '+' || info.fold === '-') {
            var openAttr = (info.fold === '-') ? '' : ' open';
            return '<details class="md-callout md-callout-' + tone + ' callout-' + escAttr(info.type) + '" data-callout="' + escAttr(info.type) + '"' + openAttr + '>'
                + '<summary class="md-callout-head">' + head + '</summary>'
                + body + '</details>';
        }

        return '<div class="md-callout md-callout-' + tone + ' callout-' + escAttr(info.type) + '" data-callout="' + escAttr(info.type) + '">'
            + '<div class="md-callout-head">' + head + '</div>'
            + body + '</div>';
    }

    // 提取 callout 块（顶层扫描；嵌套在递归渲染时自然处理）
    function extractCallouts(text) {
        var lines = String(text).split('\n');
        var out = [];
        var blocks = [];
        var i = 0;
        var changed = false;
        while (i < lines.length) {
            var info = matchCalloutStart(lines[i]);
            if (!info) { out.push(lines[i]); i++; continue; }
            changed = true;
            var bodyLines = [];
            var j = i + 1;
            var inMath = false;
            while (j < lines.length) {
                var bl = lines[j];
                if (isQuoteLine(bl)) {
                    var stripped = stripQuotePrefix(bl);
                    bodyLines.push(stripped);
                    if ((stripped.match(/\$\$/g) || []).length % 2 === 1) inMath = !inMath;
                    j++;
                    continue;
                }
                // 行间公式跨行时允许无 > 前缀的续行
                if (inMath && bl.trim()) {
                    bodyLines.push(bl);
                    if ((bl.match(/\$\$/g) || []).length % 2 === 1) inMath = !inMath;
                    j++;
                    continue;
                }
                break;
            }
            var ph = '@@MDCALLOUT_' + (++_calloutSeq) + '_' + Math.random().toString(36).slice(2, 6) + '@@';
            blocks.push({ ph: ph, info: info, body: bodyLines.join('\n') });
            // 占位符独占一行（前后保证有空行，避免被 marked 并入段落）
            out.push('');
            out.push(ph);
            out.push('');
            i = j;
        }
        return { text: out.join('\n'), blocks: blocks, changed: changed };
    }

    // 在脚注正文里为独立的 $$ / \[ 行补空行，使 marked 把「文字说明」与「行间公式」分成不同段落，
    // 避免公式与首行文字同处一个 <p>（否则段落变成块级后首行文字与脚注编号错位）。
    function padDisplayMathLines(text) {
        var lines = String(text || '').split('\n');
        var out = [];
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i];
            var isFence = /^\s*(\$\$|\\\[)\s*$/.test(ln);
            if (isFence && out.length && out[out.length - 1].trim() !== '') out.push('');
            out.push(ln);
            if (isFence && i + 1 < lines.length && lines[i + 1].trim() !== '') out.push('');
        }
        return out.join('\n');
    }

    // 统计一行的块级公式开合状态（$$ 出现次数 / \[ \] 配对），用于判断脚注续行是否仍在公式块内
    function mathOpenStateFor(line, state) {
        var st = { dollars: (state && state.dollars) || 0, bracket: (state && state.bracket) || 0 };
        var s = String(line || '');
        for (var i = 0; i < s.length; i++) {
            var c = s[i];
            if (c === '\\') {
                if (s[i + 1] === '$') { i++; continue; }
                if (s[i + 1] === '[') { st.bracket++; i++; continue; }
                if (s[i + 1] === ']') { st.bracket = Math.max(0, st.bracket - 1); i++; continue; }
                i++;
                continue;
            }
            if (c === '$' && s[i + 1] === '$') { st.dollars++; i++; }
        }
        return st;
    }

    // 提取脚注定义 [^id]: 内容（支持缩进续行），返回 {text, defs}
    function extractFootnotes(text) {
        var lines = String(text).split('\n');
        var out = [];
        var defs = [];
        var defIndex = {};
        var inFence = false;
        var i = 0;
        var changed = false;
        while (i < lines.length) {
            var line = lines[i];
            if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; out.push(line); i++; continue; }
            if (inFence) { out.push(line); i++; continue; }
            var m = line.match(/^\s{0,3}\[\^([^\]\s]+)\]:\s?(.*)$/);
            if (!m) { out.push(line); i++; continue; }
            var id = m[1];
            var body = [m[2]];
            var j = i + 1;
            // 脚注内容的延续规则（比标准 Markdown 宽松）：
            //   · 空行**不终止**脚注（空多少行都行，空行保留为脚注内分段）
            //   · 缩进续行（≥2 空格）去掉缩进后并入
            //   · 未缩进的普通文字也并入（避免脚注文字跑到正文）
            //   · 仅以下情况终止脚注：另一个脚注定义、标题行、分隔线
            var mathState = mathOpenStateFor(m[2], { dollars: 0, bracket: 0 });
            var inCodeFence = false;
            while (j < lines.length) {
                var nl = lines[j];
                // 代码围栏：整体并入脚注（脚注里允许代码块）
                if (/^\s*(```|~~~)/.test(nl)) {
                    inCodeFence = !inCodeFence;
                    body.push(nl);
                    j++;
                    continue;
                }
                if (inCodeFence) { body.push(nl); j++; continue; }
                // 终止条件（仅在公式块之外判断）
                var inBlockMath = (mathState.dollars % 2 === 1 || mathState.bracket > 0);
                if (!inBlockMath) {
                    if (/^\s{0,3}\[\^([^\]\s]+)\]:/.test(nl)) break;        // 下一个脚注定义
                    if (/^\s{0,3}#{1,6}\s/.test(nl)) break;                    // 标题
                    if (/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/.test(nl)) break;    // 分隔线
                }
                if (!nl.trim()) { body.push(''); j++; continue; }               // 空行：保留
                if (/^\s{2,}\S/.test(nl)) {
                    var dedented = nl.replace(/^\s{2,}/, '');
                    body.push(dedented);
                    mathState = mathOpenStateFor(dedented, mathState);
                    j++;
                    continue;
                }
                // 未缩进普通文字 / 公式行：继续归脚注
                body.push(nl);
                mathState = mathOpenStateFor(nl, mathState);
                j++;
            }
            if (!defIndex[id]) {
                defIndex[id] = defs.length + 1; // 编号按定义出现顺序
                var bodyText = body.join('\n').replace(/\s+$/, '');
                defs.push({ id: id, text: padDisplayMathLines(bodyText) });
            }
            changed = true;
            i = j;
        }
        return { text: out.join('\n'), defs: defs, changed: changed };
    }

    // 把文本按「公式 / 非公式」切段：识别 $$...$$、\[...\]、\(...\)、$...$
    // 用于脚注替换时区分：公式内必须用 LaTeX 上标（HTML 标签会破坏公式），公式外可用 HTML sup
    function splitMathSegments(text) {
        var s = String(text || '');
        var segs = [];
        var buf = '';
        var i = 0;
        var n = s.length;
        function flush() { if (buf) { segs.push({ type: 'text', text: buf }); buf = ''; } }
        while (i < n) {
            var c = s[i];
            if (c === '\\' && i + 1 < n) {
                var nx = s[i + 1];
                if (nx === '$') { buf += '$'; i += 2; continue; }
                if (nx === '[') {
                    var close1 = s.indexOf('\\]', i + 2);
                    if (close1 !== -1) { flush(); segs.push({ type: 'math', text: s.slice(i, close1 + 2) }); i = close1 + 2; continue; }
                }
                if (nx === '(') {
                    var close2 = s.indexOf('\\)', i + 2);
                    if (close2 !== -1) { flush(); segs.push({ type: 'math', text: s.slice(i, close2 + 2) }); i = close2 + 2; continue; }
                }
                buf += c + nx; i += 2; continue;
            }
            if (c === '$') {
                if (s[i + 1] === '$') {
                    var endBlock = s.indexOf('$$', i + 2);
                    if (endBlock !== -1) { flush(); segs.push({ type: 'math', text: s.slice(i, endBlock + 2) }); i = endBlock + 2; continue; }
                } else {
                    var k = i + 1;
                    var found = -1;
                    while (k < n) {
                        if (s[k] === '\\') { k += 2; continue; }
                        if (s[k] === '$') { found = k; break; }
                        k++;
                    }
                    if (found !== -1) { flush(); segs.push({ type: 'math', text: s.slice(i, found + 1) }); i = found + 1; continue; }
                }
            }
            buf += c; i++;
        }
        flush();
        return segs;
    }

    // 扫描文本中的脚注引用 [^id]，按出现顺序回调
    function scanFootnoteRefs(text, cb) {
        var re = /\[\^([^\]\s]+)\]/g;
        var m;
        while ((m = re.exec(text)) !== null) {
            cb(m[1]);
        }
    }

    // 构造脚注顺序：按「引用首次出现顺序」编号
    // 正文引用 → 被引用脚注正文中的引用（逐层）→ 未被引用的孤立定义（按定义顺序）。
    // visited 防环：A↔B 互相引用不会死循环。
    function buildFootnoteOrder(textWithoutDefs, defs) {
        var byId = {};
        defs.forEach(function (d) { byId[d.id] = d; });
        var order = [];
        var visited = {};
        var queue = [];

        function visit(id) {
            if (!byId[id] || visited[id]) return;
            visited[id] = true;
            order.push(byId[id]);
            queue.push(byId[id]);
        }
        // 1) 正文中的引用顺序
        scanFootnoteRefs(textWithoutDefs, visit);
        // 2) 脚注正文里的引用（队列动态增长，支持任意层嵌套）
        var qi = 0;
        while (qi < queue.length) {
            scanFootnoteRefs(queue[qi].text || '', visit);
            qi++;
        }
        // 3) 未被任何地方引用的定义：按定义顺序补在最后（其正文引用同样展开）
        defs.forEach(function (d) {
            if (visited[d.id]) return;
            visit(d.id);
            while (qi < queue.length) {
                scanFootnoteRefs(queue[qi].text || '', visit);
                qi++;
            }
        });
        return order;
    }

    /**
     * MDExtras(text, renderFn) → null（无扩展语法）或 { text, finish(html) }
     * renderFn(innerText) 用于递归渲染 callout 体（传顶层渲染函数自身）。
     */
    window.MDExtras = function (text, renderFn) {
        if (!text || typeof text !== 'string') return null;
        text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (text.indexOf('[^') === -1 && text.indexOf('[!') === -1) return null;
        var uid = 'md' + (++_uidSeq) + Math.random().toString(36).slice(2, 6);
        var fnRes = extractFootnotes(text);
        var coRes = extractCallouts(fnRes.text);
        if (!fnRes.changed && !coRes.changed) return null;

        var working = coRes.text;
        // 脚注编号：按引用首次出现顺序（正文 → 脚注正文 → 孤立定义），支持脚注内容再引脚注
        var fnOrder = buildFootnoteOrder(working, fnRes.defs);
        var fnNum = {};
        fnOrder.forEach(function (d, i) { fnNum[d.id] = i + 1; });

        // 同一脚注可能被多次引用：仅第一次写入 id（避免重复 id），其余只保留跳转链接
        var refSeen = {};
        function fnRefHtml(id) {
            var num = fnNum[id];
            if (!num) return null;
            var anchor = 'mdfn-' + uid + '-' + num;
            var first = !refSeen[id];
            refSeen[id] = (refSeen[id] || 0) + 1;
            return '<sup class="md-fn-ref"><a href="#' + anchor + '"' +
                (first ? ' id="' + anchor + '-ref"' : '') +
                ' data-footnote="' + escAttr(id) + '">' + num + '</a></sup>';
        }
        // 把文本中的 [^id] 替换为上标（未定义的引用原样保留）。
        // 公式区间内 → LaTeX 上标 + 链接（\href），避免 HTML 标签破坏公式渲染；
        // 公式区间外 → 普通 HTML <sup> 上标。
        function replaceFnRefs(text) {
            if (!text || !fnOrder.length) return text;
            var segs = splitMathSegments(text);
            var out = '';
            for (var si = 0; si < segs.length; si++) {
                var seg = segs[si];
                if (seg.type === 'math') {
                    out += seg.text.replace(/\[\^([^\]\s]+)\]/g, function (m, id) {
                        var num = fnNum[id];
                        if (!num) return m;
                        var anchor = 'mdfn-' + uid + '-' + num;
                        // \,^{n} 作为公式内上标；\href 使其可点击跳转到文末脚注
                        // 公式内的上标与「n 次方」形状一致，用红色区分脚注（KaTeX 支持 \textcolor）
                        return '\\href{#' + anchor + '}{\\textcolor{#dc2626}{^{' + num + '}}}';
                    });
                } else {
                    out += seg.text.replace(/\[\^([^\]\s]+)\]/g, function (m, id) {
                        var html = fnRefHtml(id);
                        return html === null ? m : html;
                    });
                }
            }
            return out;
        }
        working = replaceFnRefs(working);

        return {
            text: working,
            finish: function (html) {
                var out = html || '';
                // 1) 还原 callout 块（递归渲染其内部 markdown）
                coRes.blocks.forEach(function (b) {
                    var inner = '';
                    try {
                        inner = (typeof renderFn === 'function') ? renderFn(b.body || '') : esc(b.body || '');
                    } catch (e) {
                        inner = '<p>' + esc(b.body || '') + '</p>';
                    }
                    var blockHtml = calloutHtml(b.info, inner);
                    var phEsc = b.ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    var pRe = new RegExp('<p>\\s*' + phEsc + '\\s*</p>', 'g');
                    // 必须用函数作替换值：若直接用字符串，替换值里的 $$ / $& / $` / $' / $n
                    // 会被 String.replace 当成替换模式解释——$...$ 行间公式（$$...$$）会被
                    // 吃掉一层变成 $...$，callout 内的行间公式因此无法正常显示。
                    var replaced = out.replace(pRe, function () { return blockHtml; });
                    if (replaced !== out) {
                        out = replaced;
                    } else {
                        out = out.split(b.ph).join(blockHtml);
                    }
                });
                // 2) 附加脚注区（按引用顺序编号；脚注正文中的引用同样替换为上标）
                if (fnOrder.length) {
                    var items = fnOrder.map(function (d, idx) {
                        var num = idx + 1;
                        var anchor = 'mdfn-' + uid + '-' + num;
                        var bodyText = replaceFnRefs(d.text || '');
                        var bodyHtml = '';
                        try {
                            bodyHtml = (typeof renderFn === 'function') ? renderFn(bodyText) : esc(bodyText);
                        } catch (e) {
                            bodyHtml = esc(bodyText);
                        }
                        return '<div class="md-footnote-item" id="' + anchor + '">'
                            + '<span class="md-footnote-num">' + num + '.</span> '
                            + '<div class="md-footnote-text">' + bodyHtml + '</div> '
                            + '<a href="#' + anchor + '-ref" class="md-footnote-back" title="返回正文">↩</a>'
                            + '</div>';
                    }).join('');
                    out += '<div class="md-footnotes"><div class="md-footnotes-title">'
                        + (isEn() ? 'Footnotes' : '脚注') + '</div>' + items + '</div>';
                }
                return out;
            }
        };
    };
})();
