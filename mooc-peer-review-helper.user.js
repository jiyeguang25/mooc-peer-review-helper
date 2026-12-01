// ==UserScript==
// @name         慕课互评批量助手
// @namespace    https://dsh.local/muhu
// @version      3.1.0
// @description  中国大学MOOC(icourse163) 作业互评批量批阅：自动满分 + 评语 + 提交 + 自动切下一份（按真实页面结构重写）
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
    const state = { running: false, count: CONFIG.defaultCount, done: 0, noProgress: 0 };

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
                <label>批阅份数
                    <input id="muhu-count" type="number" min="1" max="999" value="${CONFIG.defaultCount}"
                        style="width:100%;box-sizing:border-box;margin:2px 0 8px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;"/>
                </label>
                <label>评语
                    <input id="muhu-comment" type="text" value="${CONFIG.defaultComment}"
                        style="width:100%;box-sizing:border-box;margin:2px 0 8px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;"/>
                </label>
                <label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                    <input id="muhu-fillonly" type="checkbox"/> 仅填充不提交（先测试用）
                </label>
                <div style="display:flex;gap:8px;margin-bottom:8px;">
                    <button id="muhu-start" style="flex:1;padding:6px 0;border:0;border-radius:4px;background:#1677ff;color:#fff;cursor:pointer;">开始</button>
                    <button id="muhu-stop" style="flex:1;padding:6px 0;border:0;border-radius:4px;background:#d9d9d9;cursor:pointer;">停止</button>
                </div>
                <div id="muhu-log" style="max-height:170px;overflow:auto;background:#f6f7f9;border-radius:4px;padding:6px;font-size:12px;white-space:pre-wrap;"></div>
            </div>
        `;

        document.body.appendChild(wrap);
        wrap.querySelector("#muhu-start").addEventListener("click", start);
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

    // ============ 打分：优先按真实结构 div.detail > div.s 里的 radio ============
    function selectMaxScoreViaRadio() {
        // 每个评分项面板
        const panels = Array.from(document.querySelectorAll("div.detail div.s")).filter((el) => !isPanelEl(el));
        // 兜底：没有 .s 时，用 .score / [class*=score]
        const fallbackPanels = panels.length
            ? panels
            : Array.from(document.querySelectorAll("[class*='score']")).filter((el) => !isPanelEl(el));

        let clicked = 0;
        const groups = new Map();

        fallbackPanels.forEach((panel) => {
            // 收集该面板内所有 radio，按 name 分组（同一评分维度是一组）
            panel.querySelectorAll("input[type='radio']").forEach((radio) => {
                const name = radio.name || "__score__" + Math.random();
                if (!groups.has(name)) groups.set(name, []);
                groups.get(name).push(radio);
            });
        });

        groups.forEach((radios) => {
            if (!radios.length) return;
            // 取 value 最大的那个
            const best = radios.reduce((a, b) => {
                const av = parseFloat(a.value);
                const bv = parseFloat(b.value);
                return bv > av ? b : a;
            });
            if (best && best.value !== "" && !isNaN(parseFloat(best.value))) {
                best.checked = true;
                best.click();
                clicked++;
            }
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

    // ============ 下一份 ============
    function findNextControl() {
        const bySel = document.querySelector("a.j-gotonext") || document.querySelector(".j-gotonext");
        if (bySel && !isPanelEl(bySel)) return bySel;
        return Array.from(document.querySelectorAll("a,button")).find((el) => {
            if (isPanelEl(el)) return false;
            return /下一份|下一条|下一页|继续批阅|继续评分|下一个/.test((el.textContent || "").trim());
        }) || null;
    }

    // 生成当前待批作业的"指纹"，用于判断提交后内容是否真的换了一份。
    // 取评语输入框当前值 + 提交按钮是否还存在 + 各评分项选中值，拼成一串。
    function snapshotFingerprint() {
        const parts = [];
        document.querySelectorAll("textarea.j-textarea.inputtxt, textarea.inputtxt, textarea, [contenteditable='true']")
            .forEach((el) => { if (!isPanelEl(el)) parts.push(el.value != null ? el.value : el.textContent || ""); });
        const checked = [];
        document.querySelectorAll("div.detail div.s input[type='radio']:checked").forEach((r) => checked.push(r.value));
        parts.push("scores=" + checked.join(","));
        const sub = findSubmitBtn();
        parts.push("submit=" + (sub ? "1" : "0"));
        return parts.join("|");
    }

    // ============ 主流程 ============
    async function reviewOne(fillOnly) {
        const scored = selectMaxScore();
        const filled = fillComments(document.querySelector("#muhu-comment").value || CONFIG.defaultComment);

        if (fillOnly) {
            log(`已填充：${scored} 组分数、${filled} 处评语（未提交）`);
            return true;
        }

        // 提交前先拍"指纹"，并记录"下一份"按钮提交前是否已存在。
        // 若提交前就已有"下一份"，它的存在不能作为提交成功的证据。
        const before = snapshotFingerprint();
        const nextExistedBefore = !!findNextControl();

        // 有的题目提交前要先点一次"确认"，这里兼容一层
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

        // 关键：等页面出现"提交后"的明确信号才算成功。
        // 判定优先级：
        //   1) 指纹变化（新一份作业的内容/评分/提交按钮状态变了）——最可靠
        //   2) 出现提交前不存在的"下一份"按钮——说明刚交完这份
        //   3) 出现明确的"全部完成"提示
        // 注意：提交前就已存在的"下一份"按钮不算证据（避免误判）。
        const advanced = await waitFor(() => {
            const after = snapshotFingerprint();
            if (after !== before) return "changed";
            const nextNow = findNextControl();
            if (nextNow && !nextExistedBefore) return "next";
            if (isReviewFinished()) return "finished";
            return null;
        }, CONFIG.submitWait);

        if (!advanced) {
            log("提交后未见页面推进（提交可能失败），本份不计入成功。");
            return false;
        }

        // 推进确认后，点"下一份"（若存在）继续
        const next = findNextControl();
        if (next) next.click();
        return true;
    }

    // 判断是否"已经批完了/没有待批作业"（避免把失败误判成完成）
    function isReviewFinished() {
        const bodyText = document.body ? document.body.innerText : "";
        // 页面上出现明确的完成类提示才算结束
        return /批阅完成|已全部批阅|没有更多|暂无待批|全部完成/.test(bodyText);
    }

    async function start() {
        if (state.running) return;
        const fillOnly = document.querySelector("#muhu-fillonly").checked;
        state.count = Math.max(1, parseInt(document.querySelector("#muhu-count").value, 10) || CONFIG.defaultCount);
        state.done = 0;
        state.noProgress = 0;
        state.running = true;
        log(`开始批阅，目标 ${state.count} 份（${fillOnly ? "仅填充模式" : "自动提交模式"}）`);

        for (let i = 0; i < state.count && state.running; i++) {
            if (i >= CONFIG.maxLoop) { log("达到最大循环次数，停止"); break; }

            let ok = false;
            try { ok = await reviewOne(fillOnly); } catch (e) { log("执行异常：" + e.message); }

            if (!ok) {
                state.noProgress++;
                log("本份未成功，连续无进展 " + state.noProgress + " 次");
                if (state.noProgress >= 3) {
                    log("连续 3 次无进展，已停止。请确认是否还在互评页。");
                    break;
                }
                await sleep(1500);
                continue;
            }

            state.noProgress = 0;
            state.done++;
            log(`已完成 ${state.done}/${state.count}`);

            if (i < state.count - 1 && state.running) {
                await sleep(CONFIG.minDelay + Math.random() * (CONFIG.maxDelay - CONFIG.minDelay));
            }
        }

        state.running = false;
        log(fillOnly ? "填充模式结束。" : `全部结束，共完成 ${state.done} 份。`);
    }

    function boot() {
        if (!document.body) { setTimeout(boot, 200); return; }
        buildPanel();
    }
    boot();
})();
