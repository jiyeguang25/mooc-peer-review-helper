// ==UserScript==
// @name         慕课互评批量助手
// @namespace    https://dsh.local/muhu
// @version      3.5.2
// @description  中国大学MOOC(icourse163) 作业互评批量批阅：自动满分 + 评语 + 提交 + 自动切下一份，一键互评+自评、独立"仅自评"，评分项全动态自适应，兼容“开始评分”入口，自动处理并发限制弹窗、不再虚报份数
// @author       you
// @match        https://www.icourse163.org/*
// @grant        unsafeWindow
// @license      MIT
// ==/UserScript==

(function () {
    "use strict";

    // ============ 可调参数 ============
    const CONFIG = {
        defaultCount: 5,           // 默认批阅份数
        defaultComment: "优秀，完成度很高。",  // 默认评语
        minDelay: 1500,            // 每份之间的最小延时（毫秒）
        maxDelay: 3200,            // 每份之间的最大延时（毫秒）
        submitWait: 10000,         // 提交后等待"下一份"出现的最长时间
        maxLoop: 300,              // 最大循环次数，防止死循环
    };

    const PANEL_ATTR = "data-muhu-panel";
    const state = {
        running: false, count: CONFIG.defaultCount, done: 0, noProgress: 0,
        lastAnswerKey: "",      // 上一份作业的正文摘要，用于等待"下一份"真正加载
        awaitingNext: false,
    };

    // ============ 面板 ============
    const POS_KEY = "muhu-panel-pos";   // 面板位置记忆

    function loadPos() {
        try {
            const raw = localStorage.getItem(POS_KEY);
            if (!raw) return null;
            const p = JSON.parse(raw);
            if (typeof p.x === "number" && typeof p.y === "number") return p;
        } catch (e) { /* ignore */ }
        return null;
    }
    function savePos(x, y) {
        try { localStorage.setItem(POS_KEY, JSON.stringify({ x: x, y: y })); } catch (e) { /* ignore */ }
    }

    function buildPanel() {
        const old = document.querySelector("[" + PANEL_ATTR + "]");
        if (old) old.remove();

        const wrap = document.createElement("div");
        wrap.setAttribute(PANEL_ATTR, "1");
        wrap.style.cssText =
            "position:fixed;top:120px;right:24px;z-index:2147483647;width:300px;" +
            "background:#fff;border:1px solid #d9d9d9;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.15);" +
            "font:13px/1.6 -apple-system,'Segoe UI',Arial,sans-serif;color:#222;" +
            "transition:box-shadow .15s ease;";

        // 恢复上次位置
        const pos = loadPos();
        if (pos) { wrap.style.left = pos.x + "px"; wrap.style.top = pos.y + "px"; wrap.style.right = "auto"; }

        wrap.innerHTML = `
            <div id="muhu-head" style="display:flex;align-items:center;justify-content:space-between;"
                 "cursor:move;user-select:none;padding:8px 10px;border-bottom:1px solid #eee;border-radius:8px 8px 0 0;">
                <span style="font-weight:700;">慕课互评批量助手</span>
                <span id="muhu-toggle" style="cursor:pointer;font-weight:700;color:#1677ff;">收起 ▾</span>
            </div>
            <div id="muhu-body" style="padding:14px;">
                <label>互评份数
                    <input id="muhu-count" type="number" min="1" max="999" value="${CONFIG.defaultCount}"
                        style="width:100%;box-sizing:border-box;margin:2px 0 8px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;"/>
                </label>
                <label>自评份数（一般 1 份，0=跳过）
                    <input id="muhu-selfcount" type="number" min="0" max="99" value="1"
                        style="width:100%;box-sizing:border-box;margin:2px 0 8px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;"/>
                </label>
                <label>评语
                    <input id="muhu-comment" type="text" value="${CONFIG.defaultComment}"
                        style="width:100%;box-sizing:border-box;margin:2px 0 8px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;"/>
                </label>
                <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <input id="muhu-fillonly" type="checkbox"/> 仅填充不提交（先测试用）
                </label>
                <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <input id="muhu-goback" type="checkbox" checked/> 结束后返回互评列表
                </label>
                <button id="muhu-all" style="width:100%;padding:7px 0;border:0;border-radius:4px;background:#52c41a;color:#fff;cursor:pointer;font-weight:700;">一键：互评 + 自评</button>
                <div style="display:flex;gap:6px;margin-top:8px;margin-bottom:8px;">
                    <button id="muhu-start" style="flex:1;padding:6px 0;border:0;border-radius:4px;background:#1677ff;color:#fff;cursor:pointer;">仅互评</button>
                    <button id="muhu-selfonly" style="flex:1;padding:6px 0;border:0;border-radius:4px;background:#fa8c16;color:#fff;cursor:pointer;">仅自评</button>
                    <button id="muhu-stop" style="flex:1;padding:6px 0;border:0;border-radius:4px;background:#d9d9d9;cursor:pointer;">停止</button>
                </div>
                <div style="font-size:11px;color:#888;margin:4px 0 8px;">互评份数填 0 时"一键"也会跳过互评。</div>
                <div style="font-size:11px;color:#888;margin:4px 0 8px;">一键流程：先互评 N 份 → 返回列表 → 自评 1 份 → 返回列表</div>
                <div id="muhu-log" style="max-height:170px;overflow:auto;background:#f6f7f9;border-radius:4px;padding:6px;font-size:12px;white-space:pre-wrap;"></div>
            </div>
        `;

        document.body.appendChild(wrap);
        wrap.querySelector("#muhu-start").addEventListener("click", start);
        wrap.querySelector("#muhu-all").addEventListener("click", startAll);
        wrap.querySelector("#muhu-selfonly").addEventListener("click", startSelfOnly);
        wrap.querySelector("#muhu-stop").addEventListener("click", () => {
            state.running = false;
            log("已请求停止，等待当前份结束…");
        });

        // ============ 折叠 / 展开 ============
        let collapsed = false;
        const head = wrap.querySelector("#muhu-head");
        const body = wrap.querySelector("#muhu-body");
        const toggle = wrap.querySelector("#muhu-toggle");
        function setCollapsed(c) {
            collapsed = c;
            body.style.display = c ? "none" : "";
            toggle.textContent = c ? "展开 ▴" : "收起 ▾";
            head.style.borderRadius = c ? "8px" : "8px 8px 0 0";
            wrap.style.borderRadius = "8px";
        }
        toggle.addEventListener("click", (e) => { e.stopPropagation(); setCollapsed(!collapsed); });

        // ============ 拖动（从标题栏拖动，不干扰输入框） ============
        let drag = null;
        head.addEventListener("mousedown", (e) => {
            if (e.target === toggle) return;             // 点的是收起按钮，不拖
            if (e.button !== 0) return;
            const rect = wrap.getBoundingClientRect();
            drag = {
                startX: e.clientX, startY: e.clientY,
                left: rect.left, top: rect.top, moved: false,
            };
            e.preventDefault();
        });
        document.addEventListener("mousemove", (e) => {
            if (!drag) return;
            const nx = drag.left + (e.clientX - drag.startX);
            const ny = drag.top + (e.clientY - drag.startY);
            // 限制在视口内
            const maxX = window.innerWidth - 40;
            const maxY = window.innerHeight - 40;
            const cx = Math.max(0, Math.min(nx, maxX));
            const cy = Math.max(0, Math.min(ny, maxY));
            wrap.style.left = cx + "px";
            wrap.style.top = cy + "px";
            wrap.style.right = "auto";
            drag.moved = true;
        });
        document.addEventListener("mouseup", () => {
            if (!drag) return;
            if (drag.moved) {
                const rect = wrap.getBoundingClientRect();
                savePos(rect.left, rect.top);
            }
            drag = null;
        });
    }

    function log(msg) {
        const el = document.querySelector("#muhu-log");
        if (!el) return;
        const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
        el.textContent = `[${time}] ${msg}\n` + el.textContent;
    }

    // ============ DOM 工具 ============
    function isPanelEl(el) {
        return el && (el.hasAttribute(PANEL_ATTR) || el.closest("[" + PANEL_ATTR + "]"));
    }
    function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

    // 提交过快时 icourse163 会弹 .ux-modal_dialog「提示 / 并发限制，请稍后再试 / 确认」。
    // 这个弹窗出现 = 本次提交【失败】（服务端拒绝了），但页面同时会显示"已提交评分"提示，
    // 若不处理就会误判成功 → 虚报份数。返回 {clicked, limited}。
    function dismissDialogs() {
        const dialogs = Array.from(document.querySelectorAll(".ux-modal_dialog, [class*=ux-modal_dialog]"))
            .filter((el) => isVisible(el));
        let clicked = 0, limited = false;
        dialogs.forEach((dlg) => {
            const text = (dlg.textContent || "");
            if (/并发限制|频繁|稍后再试|操作太快|重试/.test(text)) limited = true;
            // 优先点 .ux-modal-btn「确认」，其次点 .ux-modal_close
            const btn = dlg.querySelector(".ux-modal-btn") ||
                Array.from(dlg.querySelectorAll("a,button,span")).find((el) =>
                    isVisible(el) && /^确[认定]$|^知道了$|^好的$/.test((el.textContent || "").trim())) ||
                dlg.querySelector(".ux-modal_close");
            if (btn) {
                try { btn.click(); clicked++; } catch (e) { /* ignore */ }
            }
        });
        return { clicked, limited };
    }

    function waitFor(fn, timeout) {
        const t0 = Date.now();
        return new Promise((resolve) => {
            (function tick() {
                let v;
                try { v = fn(); } catch (e) { v = null; }
                if (v) return resolve(v);
                if (Date.now() - t0 > timeout) return resolve(null);
                setTimeout(tick, 250);
            })();
        });
    }

    // ============ 打分 ============
    // 评分项的本质：一组互斥的单选（radio），每组选一个。
    // 不同课程/作业只是【组数】和【每组分值/选项数】不同——全部按当前页面动态识别，
    // 不写死任何固定组数，也不依赖某个特定 CSS 结构（不再绑定 div.detail div.s）。
    function selectMaxScoreViaRadio() {
        // 扫描全文档 radio，只保留分值型（评分项 value 都是数字）：
        // 既覆盖所有评分维度，又不会误点页面上其它无关的单选控件。
        const radios = Array.from(document.querySelectorAll("input[type='radio']"))
            .filter((el) => !isPanelEl(el) && !el.disabled &&
                el.value !== "" && !isNaN(parseFloat(el.value)));
        if (!radios.length) return 0;

        // 同名 radio 天然互斥、属于同一评分维度；
        // 无 name 时按所在容器分组（用元素引用做 key，天然区分不同容器）。
        const groups = new Map();
        radios.forEach((radio) => {
            const host = radio.closest("div,li,tr,section") || radio.parentElement;
            const key = radio.name ? "name:" + radio.name : host;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(radio);
        });

        let clicked = 0;
        groups.forEach((list) => {
            if (!list.length) return;
            // 每组取分值最大的选项；分数值来自页面本身，随作业而变。
            const best = list.reduce((a, b) =>
                parseFloat(b.value) > parseFloat(a.value) ? b : a);
            if (!best.checked) { best.checked = true; best.click(); }
            clicked++;
        });
        return clicked;
    }

    // 兜底：纯数字可点击选项（老结构 / 其它布局）
    function selectMaxScoreViaNumeric() {
        const out = [];
        document.querySelectorAll("li, span, a, button, div, label, td").forEach((el) => {
            if (isPanelEl(el) || el.childElementCount > 0) return;
            const t = (el.textContent || "").trim();
            if (!/^\d{1,3}(\.\d+)?$/.test(t)) return;
            const v = parseFloat(t);
            if (v < 0 || v > 100) return;
            const cs = getComputedStyle(el);
            if (el.tagName !== "A" && el.tagName !== "BUTTON" && el.tagName !== "LI" && el.tagName !== "LABEL" &&
                cs.cursor !== "pointer" && !el.hasAttribute("onclick")) return;
            out.push({ el, v });
        });

        const groups = new Map();
        out.forEach((o) => {
            const p = o.el.parentElement;
            if (!groups.has(p)) groups.set(p, []);
            groups.get(p).push(o);
        });
        let clicked = 0;
        groups.forEach((list) => {
            const max = list.reduce((a, b) => (b.v > a.v ? b : a));
            try { max.el.click(); clicked++; } catch (e) { /* ignore */ }
        });
        return clicked;
    }

    function selectMaxScore() {
        const viaRadio = selectMaxScoreViaRadio();
        if (viaRadio) return viaRadio;
        return selectMaxScoreViaNumeric();
    }

    // ============ 评语：真实结构 textarea.j-textarea.inputtxt ============
    function fillComments(text) {
        const els = Array.from(
            document.querySelectorAll("textarea.j-textarea.inputtxt, textarea.inputtxt, textarea, [contenteditable='true']")
        ).filter((el) => !isPanelEl(el));
        let n = 0;
        els.forEach((el) => {
            if (el.tagName === "TEXTAREA") {
                el.value = text;
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.dispatchEvent(new Event("change", { bubbles: true }));
            } else {
                el.textContent = text;
                el.dispatchEvent(new Event("input", { bubbles: true }));
            }
            n++;
        });
        return n;
    }

    // ============ 提交 ============
    // 注意：返回 true 只代表"找到了提交按钮并点了它"，不代表服务端已接受。
    // 真正的成功要靠 submitReviewOne() 里的"提交后页面是否真实推进"来判定。
    function findSubmitBtn() {
        return document.querySelector("a.j-submitbtn") ||
            document.querySelector(".j-submitbtn") ||
            Array.from(document.querySelectorAll("a,button")).find((el) => {
                if (isPanelEl(el)) return false;
                const t = (el.textContent || "").trim();
                // 只认明确的"提交"类文案，去掉过宽的"批阅"，避免误点其它按钮
                return /^提交批阅$|^提交评分$|^提交$|^确认提交$|^提交作业$/.test(t);
            }) || null;
    }
    function clickSubmit() {
        const btn = findSubmitBtn();
        if (!btn) return false;
        try { btn.click(); return true; } catch (e) { return false; }
    }

    // ============ 可见性 ============
    // 这个页面"继续评估下一份"按钮提交前就在 DOM 里，只是被父容器 display:none 藏起来。
    // 判成功必须看它"是否可见"，不能看"是否存在"。
    function isVisible(el) {
        if (!el) return false;
        let p = el;
        while (p && p !== document.body) {
            const cs = getComputedStyle(p);
            if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
            p = p.parentElement;
        }
        return el.offsetWidth > 0 && el.offsetHeight > 0;
    }

    // ============ 下一份 ============
    function findNextControl() {
        const bySel = Array.from(document.querySelectorAll("a.j-gotonext, .j-gotonext"))
            .find((el) => !isPanelEl(el) && isVisible(el));
        if (bySel) return bySel;
        return Array.from(document.querySelectorAll("a,button")).find((el) => {
            if (isPanelEl(el) || !isVisible(el)) return false;
            return /下一份|下一条|下一页|继续批阅|继续评分|继续评估|下一个/.test((el.textContent || "").trim());
        }) || null;
    }

    // 当前作业正文的"摘要键"：不同学员的答案正文不同，用它判断"下一份"是否加载完成。
    function answerKey() {
        let s = "";
        document.querySelectorAll(".j-answer").forEach((el) => {
            s += (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160) + "|";
        });
        return s.slice(0, 600);
    }

    // 提交成功的"正证据"：
    //   互评 —— "恭喜你，已经提交…评分" / "还剩余X个学员"
    //   自评 —— "恭喜你完成自评"
    // 当前可见的成功提示文案（取指纹用）。提交后文案会变（如"再来一份"/"还剩余N个学员"），
    // 用"文案是否与提交前不同"判定本次提交是否真的成功，避免残留提示导致虚报。
    function successTipText() {
        const tips = Array.from(document.querySelectorAll(".j-tip"));
        for (const el of tips) {
            if (!isVisible(el)) continue;
            const t = (el.textContent || "").trim();
            if (/恭喜你[^。]{0,20}(提交|评分)|已经提交了?.{0,6}(评分|作业)|还剩余\d+个学员|再来一?份/.test(t)) {
                return t;
            }
        }
        return "";
    }
    function successTipVisible() { return successTipText().length > 0; }

    function submittedSuccessfully(mode, tipBefore) {
        if (mode === "self") {
            // 自评提交后：出现成功提示 / 表单消失 / 回到列表都算成功
            const text = document.body.innerText || "";
            const selfOk = /恭喜你完成自评|完成自评|自评.{0,6}(成功|完成)/.test(text);
            const formGone = !findSubmitBtn() || document.querySelectorAll(".j-answer").length === 0;
            return { ok: selfOk || formGone, next: false, finished: selfOk || formGone };
        }
        // 互评可靠判据：提交后成功提示"新出现"或"文案发生变化"（相对提交前基线）。
        // 单纯"可见"不够——上一份的提示可能残留可见，导致虚报份数。
        const tipNow = successTipText();
        const nextNow = !!findNextControl();
        const tipChanged = !!tipNow && tipNow !== tipBefore.tipText;
        const appeared = !!tipNow && !tipBefore.tipVisible;
        const nextAppeared = nextNow && !tipBefore.next;
        const finished = isReviewFinished();
        return {
            ok: tipChanged || appeared || nextAppeared || finished,
            next: nextNow,
            finished,
        };
    }

    function snapshotFingerprint() {
        const parts = [];
        document.querySelectorAll("textarea.j-textarea.inputtxt, textarea.inputtxt, textarea, [contenteditable='true']")
            .forEach((el) => { if (!isPanelEl(el)) parts.push(el.value != null ? el.value : el.textContent || ""); });
        const checked = [];
        document.querySelectorAll("input[type='radio']:checked").forEach((r) => {
            if (!isPanelEl(r) && !isNaN(parseFloat(r.value))) checked.push(r.value);
        });
        parts.push("scores=" + checked.join(","));
        const sub = findSubmitBtn();
        parts.push("submit=" + (sub ? "1" : "0"));
        parts.push("ans=" + answerKey().slice(0, 100));
        return parts.join("|");
    }

    // ============ 主流程 ============
    // mode: "peer"=互评（提交后点"继续评估下一份"）；"self"=自评（提交后不切下一份）
    async function reviewOne(fillOnly, mode) {
        mode = mode || "peer";
        const scored = selectMaxScore();
        const filled = fillComments(document.querySelector("#muhu-comment").value || CONFIG.defaultComment);

        if (fillOnly) {
            log(`已填充：${scored} 组分数、${filled} 处评语（未提交）`);
            return true;
        }

        // 提交前必须等"成功提示"完全隐藏——上一份提交后它会残留可见一小段时间，
        // 若此时把可见状态记成基线(true)，本份提交后就无法区分新旧，导致虚报。
        await waitFor(() => successTipVisible() ? null : true, 5000);
        const keyBefore = answerKey();
        const tipBefore = {
            tipText: successTipText(),
            tipVisible: successTipVisible(),
            next: !!findNextControl(),
        };

        let ok = clickSubmit();
        if (!ok) {
            log("未找到提交按钮，暂停 2 秒重试…");
            await sleep(2000);
            ok = clickSubmit();
        }
        if (!ok) {
            log("未找到可点击的提交按钮，本份不计入成功。");
            return false;
        }

        // 提交后监视并发限制弹窗：一旦出现即【本次提交失败】，点掉确认，并记录标志。
        // 这是虚报份数的真正根源：服务端拒绝时前端仍显示"已提交评分"提示。
        let hitLimit = false;
        const dialogWatch = setInterval(() => {
            const r = dismissDialogs();
            if (r.limited) {
                hitLimit = true;
                if (r.clicked > 0) log("检测到“并发限制，请稍后再试”，已关闭弹窗；本次提交失败。");
            }
        }, 300);
        setTimeout(() => clearInterval(dialogWatch), CONFIG.submitWait);

        // 判定成功前先给并发弹窗留出出现时间：服务端拒绝时前端同样会显示"已提交评分"，
        // 若不等弹窗就判成功，就会虚报。这里先主动查一次弹窗，再进入等待。
        const firstCheck = dismissDialogs();
        if (firstCheck.limited) hitLimit = true;

        const confirmation = await waitFor(() => {
            // 每次轮询都先查弹窗，弹窗优先级最高
            const d = dismissDialogs();
            if (d.limited) hitLimit = true;
            if (hitLimit) return { limited: true };
            // 成功提示要连续稳定若干轮才认（防止弹窗稍后才冒出来）
            const s = submittedSuccessfully(mode, tipBefore);
            return s.ok ? s : null;
        }, CONFIG.submitWait);
        clearInterval(dialogWatch);

        // 判定成功后保持观察 1.2 秒，若这期间又弹并发框则推翻成功
        // （并发弹窗可能比成功提示晚出现，必须再确认一次）
        await sleep(1200);
        const afterCheck = dismissDialogs();
        if (afterCheck.limited) hitLimit = true;

        if (hitLimit || !confirmation || confirmation.limited) {
            log("遇到并发限制，本次提交失败（不计份）；冷却 15 秒后重试。");
            state.limitedWait = true;
            await sleep(15000);
            return false;
        }
        if (!confirmation) {
            log("提交后未见成功信号，本份不计入成功。");
            return false;
        }
        if (confirmation.finished) {
            log("已全部批阅完成，无更多待评作业。");
            state.running = false;
            return true;
        }

        // 自评只有一份，提交成功后不需要切下一份
        if (mode === "self") {
            log("自评提交成功。");
            return true;
        }

        // 互评：提交已被服务端接受（上面 s.ok 确认），本份计成功。
        // "下一份"按钮只是导航手段：有就点它切下一份；没有（最后一份/已解锁到列表）就回列表。
        // 绝不能再拿"下一份按钮是否出现/正文是否变化"当成功判据——那会漏计真实成功的提交。
        // 等"继续评估下一份"按钮变可见（提交成功后异步出现，最多等 6 秒）
        await waitFor(() => findNextControl() ? true : null, 6000);
        const next = findNextControl();
        if (next) {
            try { next.click(); } catch (e) { log("点下一份异常：" + e.message); }
            const loaded = await waitFor(() => {
                const k = answerKey();
                return k && k !== keyBefore ? k : null;
            }, 6000);
            log(loaded ? "已加载下一份作业。" : "点了下一份但未确认正文变化，继续尝试。");
        } else {
            // 没有下一份入口：提交后可能停在成功提示页，返回列表让下一轮从列表重新进入
            log("无下一份入口，返回互评列表。");
            goBackToList();
            await sleep(1200);
        }
        return true;
    }

    // 判断是否"已经批完了/没有待批作业"（避免把失败误判成完成）
    function isReviewFinished() {
        const bodyText = document.body ? document.body.innerText : "";
        // 页面上出现明确的完成类提示才算结束
        return /批阅完成|已全部批阅|没有更多|暂无待批|把机会留给其他小伙伴/.test(bodyText);
    }

    // 返回互评列表：避免在"一张未提交的空白待批作业"上停下，防止误以为没做完/手滑提交。
    // 已确认 a.j-backbtn（"返回互评列表"）点击后作业正文清空、回到列表视图。
    function goBackToList() {
        // 注意：页面上有两个 .j-backbtn —— 顶部是 DIV“返回”（回课程页，排在文档前面），
        // 底部才是 A“返回互评列表”。必须按"列表"字样精确匹配，不能只按 class 取第一个。
        const candidates = Array.from(document.querySelectorAll("a,button,div"));
        const target = candidates.find((el) =>
            !isPanelEl(el) && isVisible(el) && el.childElementCount === 0 &&
            /返回.*互评列表|返回.*列表/.test((el.textContent || "").trim()));
        if (target) {
            try { target.click(); log("已返回互评列表。"); return true; }
            catch (e) { log("返回互评列表失败：" + e.message); return false; }
        }
        log("未找到“返回互评列表”按钮，请手动返回。");
        return false;
    }

    // 是否在作业列表页（有"继续进行互评/你的评分"且无作业正文）
    function onListPage() {
        const t = document.body.innerText || "";
        return /继续进行互评|你的评分|作业 列表/.test(t) &&
            document.querySelectorAll(".j-answer").length === 0;
    }

    async function ensureOnList() {
        if (onListPage()) {
            // 即便已在列表页，也可能刚经历跳转，稍等稳定
            await sleep(800);
            return true;
        }
        goBackToList();
        const back = await waitFor(() => onListPage() ? true : null, 8000);
        if (!back) return false;
        // 关键：返回列表是异步跳转，须等列表彻底稳定后再点其它入口，
        // 否则新点的"自评"会被尚未完成的返回跳转覆盖，弹回列表。
        await sleep(2500);
        return true;
    }

    // 进入批阅页的通用逻辑：找到入口 → 点击 → 等作业正文出现；
    // 列表页是 SPA 切换，刚返回时点击易被重绘吞掉，故带"重找按钮 + 重试点击"。
    async function enterEval(selector, matchText, label, retries) {
        retries = retries || 3;
        // 先让列表页稳定，避免在 SPA 重绘过程中点击
        await sleep(600);
        for (let attempt = 0; attempt < retries; attempt++) {
            const btns = Array.from(document.querySelectorAll(selector))
                .filter((el) => isVisible(el) && !isPanelEl(el));
            let btn = btns[0];
            if (matchText) {
                btn = btns.find((el) => matchText.test((el.textContent || "").trim())) || btn;
            }
            if (!btn) {
                // 按钮可能还没渲染出来，等它出现再重试本轮
                await waitFor(() => Array.from(document.querySelectorAll(selector))
                    .some((el) => isVisible(el) && !isPanelEl(el)) ? true : null, 1500);
                const appeared = Array.from(document.querySelectorAll(selector))
                    .find((el) => isVisible(el) && !isPanelEl(el));
                if (!appeared) continue;
                btn = appeared;
            }
            try { btn.click(); } catch (e) { log(`${label}点击异常：${e.message}`); }
            // 进入成功的判据放宽：作业正文(.j-answer) 或评分面板(radio)任一出现即可；
            // 页面切到批阅页后作业内容可能异步加载较慢，给足等待时间。
            const entered = await waitFor(() => {
                const ans = document.querySelectorAll(".j-answer").length > 0;
                const radios = Array.from(document.querySelectorAll("input[type=radio]"))
                    .some((r) => !isPanelEl(r) && !isNaN(parseFloat(r.value)));
                return (ans || radios) ? true : null;
            }, 12000);
            if (entered) { log(`已进入${label}页。`); return true; }
            log(`进入${label}页未成功，重试（${attempt + 1}/${retries}）…`);
            await sleep(800);
        }
        log(`无法进入${label}页。`);
        return false;
    }

    // 进入互评：两种页面结构
    //   ① 已评过至少一份：a.j-evabtn「继续进行互评」/ 分数
    //   ② 还没评第一份：a.j-getnextbtn「开始评分」（列表里显示"尚未参与互评"）
    // 用同一个选择器覆盖两者，文案匹配放宽到"开始评分"，找不到匹配时回退到任一可见按钮。
    function enterPeerEval() {
        return enterEval(
            "a.j-evabtn, .j-evabtn, a.j-getnextbtn, .j-getnextbtn",
            /继续互评|开始互评|开始评分|评分/, "互评", 3);
    }

    // 进入自评：点"点击自评"
    function enterSelfEval() {
        return enterEval("a.j-selfevabtn, .j-selfevabtn", /点击自评|自评/, "自评", 3);
    }

    // 通用批阅循环
    async function runBatch(count, mode, fillOnly, goBack) {
        const label = mode === "self" ? "自评" : "互评";
        state.done = 0;
        state.noProgress = 0;
        state.running = true;
        log(`开始${label}，目标 ${count} 份（${fillOnly ? "仅填充" : "自动提交"}）`);

        for (let i = 0; i < count && state.running; i++) {
            if (i >= CONFIG.maxLoop) { log("达到最大循环次数，停止"); break; }

            // 若上一份提交后回到了列表页，本轮先重新进入互评页再打分
            if (mode === "peer" && document.querySelectorAll(".j-answer").length === 0) {
                await ensureOnList();
                const inPeer = await enterPeerEval();
                if (!inPeer) { log("无法重新进入互评页，停止。"); break; }
            }

            let ok = false;
            try { ok = await reviewOne(fillOnly, mode); } catch (e) { log("执行异常：" + e.message); }

            if (!ok) {
                // 并发限制属于服务端限流，不是"无进展"，不累加计数（脚本内已冷却 15 秒）
                if (state.limitedWait) {
                    state.limitedWait = false;
                    log("本轮因并发限制重试，不计入连续无进展。");
                    continue;
                }
                state.noProgress++;
                log(`本份未成功，连续无进展 ${state.noProgress} 次`);
                if (state.noProgress >= 3) { log("连续 3 次无进展，已停止。"); break; }
                await sleep(1500);
                continue;
            }

            state.noProgress = 0;
            state.done++;
            log(`${label}已完成 ${state.done}/${count}`);

            if (i < count - 1 && state.running) {
                await sleep(CONFIG.minDelay + Math.random() * (CONFIG.maxDelay - CONFIG.minDelay));
            }
        }

        const finishedCount = state.done;
        state.running = false;
        log(`${label}结束，共完成 ${finishedCount} 份。`);
        if (goBack) goBackToList();
        return finishedCount;
    }

    // 手动开始：只跑互评（沿用当前页面）
    async function start() {
        if (state.running) return;
        const fillOnly = document.querySelector("#muhu-fillonly").checked;
        const goBack = document.querySelector("#muhu-goback").checked;
        const count = Math.max(1, parseInt(document.querySelector("#muhu-count").value, 10) || CONFIG.defaultCount);
        await runBatch(count, "peer", fillOnly, goBack);
    }

    // 仅自评：不碰互评，只完成自评（适合互评已做完、只差自评的情况）
    async function startSelfOnly() {
        if (state.running) return;
        const fillOnly = document.querySelector("#muhu-fillonly").checked;
        const goBack = document.querySelector("#muhu-goback").checked;
        const selfCount = Math.max(1, parseInt(document.querySelector("#muhu-selfcount").value, 10) || 1);
        log(`仅自评开始：目标 ${selfCount} 份（${fillOnly ? "仅填充" : "自动提交"}）`);

        await ensureOnList();
        const inSelf = await enterSelfEval();
        if (!inSelf) { log("未能进入自评页，终止。"); state.running = false; return; }

        const selfDone = await runBatch(selfCount, "self", fillOnly, false);
        state.running = false;
        if (goBack) await ensureOnList();
        log(`仅自评完成：${selfDone} 份。`);
    }

    // 一键：互评 N 份 + 自评 M 份，全程自动进出入口，最后回到列表
    async function startAll() {
        if (state.running) return;
        const fillOnly = document.querySelector("#muhu-fillonly").checked;
        const goBack = document.querySelector("#muhu-goback").checked;
        const peerRaw = Math.max(0, parseInt(document.querySelector("#muhu-count").value, 10) || 0);
        const peerCount = peerRaw === 0 ? 0 : Math.max(1, peerRaw);
        const selfCount = Math.max(0, parseInt(document.querySelector("#muhu-selfcount").value, 10) || 0);
        log(`一键开始：互评 ${peerCount} 份 + 自评 ${selfCount} 份`);

        let peerDone = 0;
        if (peerCount > 0) {
            // 1) 确保在列表页，然后进入互评
            await ensureOnList();
            const inPeer = await enterPeerEval();
            if (!inPeer) { log("无法进入互评页，跳过互评。"); }
            else {
                // 2) 互评（不在此处返回，下面统一处理）
                peerDone = await runBatch(peerCount, "peer", fillOnly, false);
            }
        } else {
            log("互评份数为 0，跳过互评。");
        }

        // 3) 返回列表，进入自评
        await ensureOnList();
        let selfDone = 0;
        if (selfCount > 0) {
            const inSelf = await enterSelfEval();
            if (inSelf) {
                selfDone = await runBatch(selfCount, "self", fillOnly, false);
            } else {
                log("未能进入自评页，跳过自评。");
            }
        } else {
            log("自评份数为 0，跳过自评。");
        }

        state.running = false;
        if (goBack) await ensureOnList();
        log(`一键完成：互评 ${peerDone} 份 + 自评 ${selfDone} 份。`);
    }

    function boot() {
        if (!document.body) { setTimeout(boot, 200); return; }
        buildPanel();
    }
    boot();
})();
