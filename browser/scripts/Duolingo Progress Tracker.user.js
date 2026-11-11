// ==UserScript==
// @name         Duolingo Progress Tracker
// @namespace    http://tampermonkey.net/
// @version      2.3
// @description  Đánh dấu và theo dõi tiến độ học tập trên Duolingo (Phần, Cửa, Bài) hỗ trợ kéo thả, tự động nhận diện hoàn thành thông minh (nhận diện nhảy cấp level) và giao diện tối giản
// @author       vund9x, Antigravity & Codex
// @match        https://www.duolingo.com/*
// @match        https://preview.duolingo.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/vund9x/My-Scripts/main/browser/scripts/Duolingo%20Progress%20Tracker.user.js
// @updateURL    https://raw.githubusercontent.com/vund9x/My-Scripts/main/browser/scripts/Duolingo%20Progress%20Tracker.user.js
// ==/UserScript==

(function () {
    'use strict';

    // 0. Hằng số — tránh magic strings phân tán trong code
    const GM_KEYS = Object.freeze({
        section: 'duo_section',
        unit: 'duo_unit',
        lesson: 'duo_lesson',
        autoTrack: 'duo_auto_track',
        layoutMode: 'duo_layout_mode',
        prevLayout: 'duo_prev_layout_mode',
        position: 'widget_position',
        lastSession: 'last_processed_session',
        collapsed: 'duo_collapsed', // legacy — chỉ đọc, không ghi (backward compat)
    });

    /** Các path API Duolingo cần intercept để theo dõi hoàn thành bài học */
    const API_INTERCEPT_PATHS = ['/sessions', '/session', '/challenge_response'];

    // 1. Quản lý Trạng thái (State)
    const savedLayout = GM_getValue(GM_KEYS.layoutMode, null);
    const initialLayout = savedLayout || (GM_getValue(GM_KEYS.collapsed, false) ? 'collapsed' : 'full');

    let state = {
        section: GM_getValue(GM_KEYS.section, 1),
        unit: GM_getValue(GM_KEYS.unit, 1),
        lesson: GM_getValue(GM_KEYS.lesson, 1),
        autoTrack: GM_getValue(GM_KEYS.autoTrack, true),
        layoutMode: initialLayout // 'full', 'collapsed'
    };

    let detectedSection = null;
    let detectedUnit = null;
    let detectedLesson = null;
    let justDragged = false;
    let lastIncrementTime = 0;
    let isAtEndScreen = false;
    let pendingCompletedLevel = null;
    let activeLessonUrl = '';
    let activeLessonStartedAt = 0;
    let toastTimeoutId = null;
    let syncBtnController = null; // AbortController cho listener của nút đồng bộ
    let dragCleanup = null; // Hàm gỡ bỏ event listeners kéo thả

    // Lưu trữ và đồng bộ UI
    function saveState() {
        GM_setValue(GM_KEYS.section, state.section);
        GM_setValue(GM_KEYS.unit, state.unit);
        GM_setValue(GM_KEYS.lesson, state.lesson);
        GM_setValue(GM_KEYS.autoTrack, state.autoTrack);
        GM_setValue(GM_KEYS.layoutMode, state.layoutMode);
        updateUI();
    }

    /**
     * Kiểm tra xem tiến độ mới có cần phải xác nhận (click đồng bộ) hay không.
     * Cần click đồng bộ nếu:
     * - Khác Cửa (Section) >= 2
     * - Khác Cửa (Section) == 1 và Bài (Lesson) mới > 2
     * - Cùng Cửa (Section) và Bài (Lesson) tăng > 3 (>= 4)
     * - Tiến độ đi lùi (Section lùi hoặc Lesson lùi trong cùng Section)
     * @param {number} targetSection - Cửa mới phát hiện
     * @param {number} targetLesson - Bài mới phát hiện
     * @returns {boolean}
     */
    function checkNeedsConfirmation(targetSection, targetLesson) {
        const currentSection = state.section;
        const currentLesson = state.lesson;

        const secDiff = targetSection - currentSection;

        // Nếu đi lùi Section hoặc đi lùi Lesson (trong cùng Section)
        if (secDiff < 0 || (secDiff === 0 && targetLesson < currentLesson)) {
            return true;
        }

        if (secDiff >= 2) {
            return true;
        }
        if (secDiff === 1) {
            return targetLesson > 2;
        }
        if (secDiff === 0) {
            return (targetLesson - currentLesson) > 3;
        }
        return false;
    }

    /**
     * Trích xuất số hiệu Unit từ URL Duolingo (ví dụ: /unit/5/level/3)
     * @param {string} urlStr - URL hoặc path cần phân tích
     * @returns {number|null} Unit number hoặc null nếu không tìm thấy
     */
    function getUnitFromURL(urlStr) {
        if (!urlStr) return null;
        const match = decodeURIComponent(urlStr).match(/\/unit\/(\d+)/i);
        return match ? parseInt(match[1], 10) : null;
    }

    /**
     * Trích xuất số hiệu Level từ URL Duolingo (ví dụ: /unit/5/level/3)
     * @param {string} urlStr - URL hoặc path cần phân tích
     * @returns {number|null} Level number hoặc null nếu không tìm thấy
     */
    function getLevelFromURL(urlStr) {
        if (!urlStr) return null;
        const match = decodeURIComponent(urlStr).match(/\/level\/(\d+)/i);
        return match ? parseInt(match[1], 10) : null;
    }

    function isLessonPath(path) {
        return path.startsWith('/lesson') ||
            path.startsWith('/practice') ||
            path.startsWith('/stories') ||
            path.startsWith('/alphabets') ||
            path.startsWith('/challenges');
    }

    /**
     * Kiểm tra xem response payload có chứa dấu hiệu hoàn thành bài học không.
     * Giới hạn độ sâu đệ quy (MAX_DEPTH) để tránh bắt nhầm dữ liệu không liên quan
     * trong các nested object sâu (ví dụ: leaderboard, profile data kèm theo).
     * @param {object} data - Response JSON từ API Duolingo
     * @returns {boolean}
     */
    function hasCompletedLessonPayload(data) {
        if (!data || typeof data !== 'object') return false;

        const MAX_DEPTH = 4;
        const stack = [{ obj: data, depth: 0 }];
        const seen = new Set();

        while (stack.length) {
            const { obj: current, depth } = stack.pop();
            if (!current || typeof current !== 'object' || depth > MAX_DEPTH || seen.has(current)) continue;
            seen.add(current);

            const hasStatusCompleted = current.status === 'COMPLETED' || current.status === 'completed';
            const hasIsCompleted = current.isCompleted === true || current.is_completed === true || current.completed === true;
            const hasXpGained = (current.xpGained !== undefined && current.xpGained > 0) || (current.xp !== undefined && current.xp > 0);

            if (hasStatusCompleted || hasIsCompleted || hasXpGained) return true;

            for (const value of Object.values(current)) {
                if (value && typeof value === 'object') stack.push({ obj: value, depth: depth + 1 });
            }
        }

        return false;
    }

    /**
     * Lấy session ID từ response payload để dedup tránh xử lý 2 lần (fetch + XHR cùng lúc).
     * @param {object} data - Response JSON từ API Duolingo
     * @returns {string} Session ID hoặc chuỗi rỗng
     */
    function getSessionIdFromPayload(data) {
        if (!data || typeof data !== 'object') return '';
        return data.id || data.session_id || data.sessionId || data.uuid || data.session?.id || data.session?.uuid || '';
    }

    /**
     * Escape HTML entities để chống XSS khi chèn giá trị vào innerHTML.
     * @param {*} val - Giá trị cần escape
     * @returns {string}
     */
    function esc(val) {
        return String(val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // 2. Chèn CSS cho Widget
    function injectStyles() {
        if (document.getElementById('duo-tracker-styles')) return;

        const css = `
            #duo-tracker {
                position: fixed;
                z-index: 999999;
                font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                color: #ffffff;
                user-select: none;
                transition: opacity 0.2s ease;
                touch-action: none;
            }

            /* Hộp điều khiển kính mờ (Glassmorphism) - Bản đầy đủ */
            .duo-tracker-card {
                background: rgba(20, 30, 40, 0.85);
                backdrop-filter: blur(12px) saturate(180%);
                -webkit-backdrop-filter: blur(12px) saturate(180%);
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 16px;
                box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
                width: 270px;
                padding: 16px;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
                gap: 12px;
                animation: duoFadeIn 0.3s ease;
            }

            /* Badge thu gọn */
            .duo-tracker-badge {
                background: rgba(20, 30, 40, 0.9);
                backdrop-filter: blur(10px) saturate(180%);
                -webkit-backdrop-filter: blur(10px) saturate(180%);
                border: 1px solid rgba(88, 204, 2, 0.4);
                border-radius: 20px;
                box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
                padding: 10px 16px;
                display: flex;
                align-items: center;
                gap: 8px;
                cursor: pointer;
                font-size: 14px;
                font-weight: 700;
                transition: transform 0.2s, border-color 0.2s, background 0.2s;
                white-space: nowrap;
                color: #ffffff;
            }

            .duo-tracker-badge:hover {
                transform: scale(1.05);
                background: rgba(30, 45, 60, 0.95);
                border-color: rgba(88, 204, 2, 0.8);
            }

            .duo-tracker-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                cursor: move;
                border-bottom: 1px solid rgba(255, 255, 255, 0.1);
                padding-bottom: 8px;
            }

            .duo-tracker-title {
                font-size: 14px;
                font-weight: 800;
                letter-spacing: 0.5px;
                color: #58cc02; /* Duolingo Green */
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .duo-tracker-close {
                background: none;
                border: none;
                color: rgba(255, 255, 255, 0.5);
                font-size: 20px;
                cursor: pointer;
                padding: 0 4px;
                transition: color 0.2s;
                line-height: 1;
            }

            .duo-tracker-close:hover {
                color: #ff4b4b;
            }

            .duo-tracker-icon-btn {
                background: none;
                border: none;
                color: rgba(255, 255, 255, 0.5);
                font-size: 16px;
                cursor: pointer;
                padding: 0 4px;
                transition: color 0.2s;
                line-height: 1;
                display: flex;
                align-items: center;
                justify-content: center;
            }

            .duo-tracker-icon-btn:hover {
                color: #58cc02;
            }

            /* Các dòng chỉnh sửa số học */
            .duo-tracker-row {
                display: flex;
                justify-content: space-between;
                align-items: center;
                background: rgba(255, 255, 255, 0.04);
                padding: 8px 12px;
                border-radius: 12px;
                border: 1px solid rgba(255, 255, 255, 0.05);
            }

            .duo-tracker-label {
                font-size: 13px;
                color: rgba(255, 255, 255, 0.8);
                font-weight: 600;
            }

            .duo-tracker-controls {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .duo-btn-ctrl {
                width: 26px;
                height: 26px;
                border-radius: 50%;
                background: rgba(255, 255, 255, 0.08);
                border: 1px solid rgba(255, 255, 255, 0.15);
                color: #ffffff;
                font-size: 15px;
                font-weight: bold;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: background 0.2s, transform 0.1s, border-color 0.2s;
                line-height: 1;
            }

            .duo-btn-ctrl:hover {
                background: rgba(255, 255, 255, 0.2);
                border-color: rgba(255, 255, 255, 0.3);
            }

            .duo-btn-ctrl:active {
                transform: scale(0.9);
            }

            .duo-val-input {
                width: 50px;
                background: transparent;
                border: none;
                color: #ffffff;
                font-size: 15px;
                font-weight: 800;
                text-align: center;
                outline: none;
                font-family: inherit;
            }

            /* Ẩn nút tăng giảm mặc định của trình duyệt (Chrome, Safari, Edge, Firefox) */
            .duo-val-input::-webkit-outer-spin-button,
            .duo-val-input::-webkit-inner-spin-button,
            .duo-compact-val::-webkit-outer-spin-button,
            .duo-compact-val::-webkit-inner-spin-button {
                -webkit-appearance: none;
                margin: 0;
            }

            .duo-val-input[type=number],
            .duo-compact-val[type=number] {
                -moz-appearance: textfield;
            }

            /* Toggle Switch */
            .duo-tracker-toggle-row {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 4px 4px 0 4px;
                border-top: 1px solid rgba(255, 255, 255, 0.06);
            }

            .duo-tracker-switch {
                position: relative;
                display: inline-block;
                width: 40px;
                height: 22px;
            }

            .duo-tracker-switch input {
                opacity: 0;
                width: 0;
                height: 0;
            }

            .duo-slider {
                position: absolute;
                cursor: pointer;
                top: 0;
                left: 0;
                right: 0;
                bottom: 0;
                background-color: rgba(255, 255, 255, 0.15);
                transition: 0.3s;
                border-radius: 22px;
            }

            .duo-slider:before {
                position: absolute;
                content: "";
                height: 16px;
                width: 16px;
                left: 3px;
                bottom: 3px;
                background-color: #ffffff;
                transition: 0.3s;
                border-radius: 50%;
            }

            input:checked + .duo-slider {
                background-color: #58cc02;
            }

            input:checked + .duo-slider:before {
                transform: translateX(18px);
            }

            /* Thông báo đồng bộ từ trang learn */
            .duo-tracker-sync {
                background: rgba(24, 153, 214, 0.15);
                border: 1px solid rgba(24, 153, 214, 0.4);
                border-radius: 10px;
                padding: 8px 10px;
                font-size: 12px;
                color: #84d8ff;
                cursor: pointer;
                text-align: center;
                transition: background 0.2s, border-color 0.2s, transform 0.1s;
                display: none;
                animation: duoPulse 2s infinite;
                font-weight: 500;
            }

            .duo-tracker-sync:hover {
                background: rgba(24, 153, 214, 0.25);
                border-color: rgba(24, 153, 214, 0.6);
            }

            .duo-tracker-sync:active {
                transform: scale(0.98);
            }

            /* Toast thông báo bài học hoàn thành */
            .duo-tracker-toast {
                background: rgba(88, 204, 2, 0.2);
                border: 1px solid rgba(88, 204, 2, 0.5);
                border-radius: 10px;
                padding: 8px 10px;
                font-size: 12px;
                color: #a9ff68;
                text-align: center;
                display: none;
                font-weight: 600;
                animation: duoFadeIn 0.2s ease;
            }

            @keyframes duoFadeIn {
                from { opacity: 0; transform: translateY(5px); }
                to { opacity: 1; transform: translateY(0); }
            }

            @keyframes duoPulse {
                0% { box-shadow: 0 0 0 0 rgba(24, 153, 214, 0.4); }
                70% { box-shadow: 0 0 0 6px rgba(24, 153, 214, 0); }
                100% { box-shadow: 0 0 0 0 rgba(24, 153, 214, 0); }
            }
        `;
        const style = document.createElement('style');
        style.id = 'duo-tracker-styles';
        style.appendChild(document.createTextNode(css));
        document.head.appendChild(style);
    }

    // 3. Tạo cấu trúc DOM cho Widget
    let widgetContainer = null;
    let lastRenderedLayoutMode = null;
    let lastRenderedHasDiff = null;
    let lastRenderedDetectedSec = null;
    let lastRenderedDetectedUnit = null;
    let lastRenderedDetectedLesson = null;

    function createWidget() {
        if (document.getElementById('duo-tracker')) return;

        widgetContainer = document.createElement('div');
        widgetContainer.id = 'duo-tracker';

        // Load vị trí đã lưu
        const savedPos = GM_getValue(GM_KEYS.position, null);
        if (savedPos && savedPos.top && savedPos.left) {
            widgetContainer.style.top = savedPos.top;
            widgetContainer.style.left = savedPos.left;
        } else {
            // Mặc định ở góc dưới bên phải
            widgetContainer.style.bottom = '20px';
            widgetContainer.style.right = '20px';
        }

        document.body.appendChild(widgetContainer);
        updateUI();
        initDrag(widgetContainer);
    }

    // Cập nhật nhanh chỉ giá trị input/badge mà không rebuild toàn bộ DOM
    function _syncInputValues() {
        const badge = document.querySelector('#duo-badge span');
        if (badge) badge.textContent = `🦉 P${state.unit} • C${state.section} • B${state.lesson}`;

        const unitInput = document.getElementById('unit-input');
        const secInput = document.getElementById('sec-input');
        const lesInput = document.getElementById('les-input');
        if (unitInput) unitInput.value = state.unit;
        if (secInput) secInput.value = state.section;
        if (lesInput) lesInput.value = state.lesson;

        // Cập nhật nút đồng bộ khi giá trị phát hiện thay đổi
        const syncBtn = document.getElementById('duo-sync-btn');
        if (syncBtn) {
            const hasDiff = detectedSection && detectedUnit && (detectedSection !== state.section || detectedUnit !== state.unit || (detectedLesson !== null && detectedLesson !== state.lesson));
            const detectedChanged = detectedSection !== lastRenderedDetectedSec || detectedUnit !== lastRenderedDetectedUnit || detectedLesson !== lastRenderedDetectedLesson;
            if (hasDiff) {
                if (detectedChanged || syncBtn.style.display === 'none') {
                    showSyncUI(detectedSection, detectedUnit, detectedLesson);
                }
            } else {
                syncBtn.style.display = 'none';
            }
            lastRenderedDetectedSec = detectedSection;
            lastRenderedDetectedUnit = detectedUnit;
            lastRenderedDetectedLesson = detectedLesson;
        }
    }

    // Cập nhật giao diện dựa theo state
    function updateUI() {
        if (!widgetContainer) return;

        const hasDiff = detectedSection && detectedUnit && (detectedSection !== state.section || detectedUnit !== state.unit || (detectedLesson !== null && detectedLesson !== state.lesson));

        // Chỉ rebuild DOM khi layout hoặc trạng thái diff thực sự thay đổi — tránh re-render không cần thiết
        if (state.layoutMode === lastRenderedLayoutMode && hasDiff === lastRenderedHasDiff) {
            _syncInputValues();
            return;
        }
        lastRenderedLayoutMode = state.layoutMode;
        lastRenderedHasDiff = hasDiff;
        lastRenderedDetectedSec = detectedSection;
        lastRenderedDetectedUnit = detectedUnit;
        lastRenderedDetectedLesson = detectedLesson;

        if (state.layoutMode === 'collapsed') {
            // Hiển thị badge thu gọn
            widgetContainer.innerHTML = `
                <div class="duo-tracker-badge" id="duo-badge">
                    <span>🦉 P${esc(state.unit)} • C${esc(state.section)} • B${esc(state.lesson)}</span>
                </div>
            `;

            const badge = document.getElementById('duo-badge');
            if (badge) {
                badge.addEventListener('click', () => {
                    if (justDragged) return;
                    state.layoutMode = 'full';
                    saveState();
                });
            }
        } else {
            // Hiển thị card mở rộng đầy đủ (Full)
            widgetContainer.innerHTML = `
                <div class="duo-tracker-card">
                    <div class="duo-tracker-header" id="duo-drag-handle">
                        <div class="duo-tracker-title">
                            <span>🦉 DUOLINGO TRACKER</span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 4px;">
                            <button class="duo-tracker-icon-btn" id="duo-btn-reload" title="Tải lại phát hiện">🔄</button>
                            <button class="duo-tracker-close" id="duo-btn-collapse" title="Thu nhỏ ẩn đi">×</button>
                        </div>
                    </div>
                    
                    <div class="duo-tracker-row">
                        <span class="duo-tracker-label">Phần (Unit)</span>
                        <div class="duo-tracker-controls">
                            <button class="duo-btn-ctrl" id="unit-dec">-</button>
                            <input type="number" class="duo-val-input" id="unit-input" value="${esc(state.unit)}" min="1">
                            <button class="duo-btn-ctrl" id="unit-inc">+</button>
                        </div>
                    </div>

                    <div class="duo-tracker-row">
                        <span class="duo-tracker-label">Cửa (Section)</span>
                        <div class="duo-tracker-controls">
                            <button class="duo-btn-ctrl" id="sec-dec">-</button>
                            <input type="number" class="duo-val-input" id="sec-input" value="${esc(state.section)}" min="1">
                            <button class="duo-btn-ctrl" id="sec-inc">+</button>
                        </div>
                    </div>

                    <div class="duo-tracker-row">
                        <span class="duo-tracker-label">Bài (Lesson)</span>
                        <div class="duo-tracker-controls">
                            <button class="duo-btn-ctrl" id="les-dec">-</button>
                            <input type="number" class="duo-val-input" id="les-input" value="${esc(state.lesson)}" min="0">
                            <button class="duo-btn-ctrl" id="les-inc">+</button>
                        </div>
                    </div>

                    <div class="duo-tracker-sync" id="duo-sync-btn"></div>
                    <div class="duo-tracker-toast" id="duo-toast"></div>

                    <div class="duo-tracker-toggle-row">
                        <span class="duo-tracker-label" style="font-size: 12px; color: rgba(255,255,255,0.6)">Tự động tăng khi học xong</span>
                        <label class="duo-tracker-switch">
                            <input type="checkbox" id="auto-track-toggle" ${state.autoTrack ? 'checked' : ''}>
                            <span class="duo-slider"></span>
                        </label>
                    </div>
                </div>
            `;

            // Nút thu nhỏ ẩn đi
            document.getElementById('duo-btn-collapse').addEventListener('click', () => {
                state.layoutMode = 'collapsed';
                saveState();
            });

            // Nút tải lại phát hiện thủ công
            document.getElementById('duo-btn-reload').addEventListener('click', () => {
                // Buộc quét lại DOM và cập nhật giao diện đầy đủ
                lastRenderedLayoutMode = null;
                lastRenderedHasDiff = null;
                detectPageSectionUnit();
                updateUI();
                showNotification("Đã tải lại phát hiện!");
            });

            // Sự kiện thay đổi giá trị thủ công
            const setupInputEvents = (inputId, key) => {
                const input = document.getElementById(inputId);

                input.addEventListener('change', () => {
                    let val = parseInt(input.value, 10);
                    if (isNaN(val) || val < 0) val = 1;
                    state[key] = val;
                    saveState();
                });

                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        input.blur();
                    }
                });
            };

            setupInputEvents('sec-input', 'section');
            setupInputEvents('unit-input', 'unit');
            setupInputEvents('les-input', 'lesson');

            // Sự kiện nút tăng giảm
            document.getElementById('sec-dec').addEventListener('click', () => { if (state.section > 1) { state.section--; saveState(); } });
            document.getElementById('sec-inc').addEventListener('click', () => { state.section++; saveState(); });

            document.getElementById('unit-dec').addEventListener('click', () => { if (state.unit > 1) { state.unit--; saveState(); } });
            document.getElementById('unit-inc').addEventListener('click', () => { state.unit++; saveState(); });

            document.getElementById('les-dec').addEventListener('click', () => { if (state.lesson > 0) { state.lesson--; saveState(); } });
            document.getElementById('les-inc').addEventListener('click', () => { state.lesson++; saveState(); });

            // Toggle Tự động tăng
            document.getElementById('auto-track-toggle').addEventListener('change', (e) => {
                state.autoTrack = e.target.checked;
                saveState();
            });

            // Nếu đang có thông tin đồng bộ chờ xử lý
            if (hasDiff) {
                showSyncUI(detectedSection, detectedUnit, detectedLesson);
            }
        }
    }

    // 4. Logic Kéo Thả (Draggable)
    function initDrag(container) {
        // Gỡ bỏ listeners kéo thả cũ nếu có (tránh duplicate)
        if (dragCleanup) dragCleanup();

        let active = false;
        let currentX;
        let currentY;
        let initialX;
        let initialY;
        let startX = 0;
        let startY = 0;
        let dragDistance = 0;

        function dragStart(e) {
            // Chặn kéo thả nếu click vào nút bấm hoặc input số để tương tác bình thường
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON' || e.target.closest('input') || e.target.closest('button')) {
                return;
            }

            // Ở chế độ full, chỉ cho kéo bằng vùng header
            if (state.layoutMode === 'full') {
                const handle = document.getElementById('duo-drag-handle');
                if (e.target !== handle && !handle.contains(e.target)) {
                    return;
                }
            }

            let clientX, clientY;
            if (e.type === 'touchstart') {
                clientX = e.touches[0].clientX;
                clientY = e.touches[0].clientY;
            } else {
                clientX = e.clientX;
                clientY = e.clientY;
            }

            const rect = container.getBoundingClientRect();
            initialX = clientX - rect.left;
            initialY = clientY - rect.top;

            startX = clientX;
            startY = clientY;
            dragDistance = 0;

            active = true;
        }

        function drag(e) {
            if (!active) return;

            let clientX, clientY;
            if (e.type === 'touchmove') {
                clientX = e.touches[0].clientX;
                clientY = e.touches[0].clientY;
                e.preventDefault(); // Chặn scroll trang trên mobile
            } else {
                clientX = e.clientX;
                clientY = e.clientY;
            }

            // Tính toán quãng đường di chuyển thực tế để phân biệt kéo thả và click chuột
            const dx = clientX - startX;
            const dy = clientY - startY;
            dragDistance = Math.sqrt(dx * dx + dy * dy);

            currentX = clientX - initialX;
            currentY = clientY - initialY;

            // Giới hạn trong khung nhìn màn hình
            const minX = 0;
            const maxX = window.innerWidth - container.offsetWidth;
            const minY = 0;
            const maxY = window.innerHeight - container.offsetHeight;

            currentX = Math.max(minX, Math.min(currentX, maxX));
            currentY = Math.max(minY, Math.min(currentY, maxY));

            container.style.left = currentX + 'px';
            container.style.top = currentY + 'px';
            container.style.bottom = 'auto';
            container.style.right = 'auto';
        }

        function dragEnd() {
            if (!active) return;
            active = false;

            // Nếu di chuyển quá 5px, đánh dấu là vừa thực hiện kéo thả để chặn sự kiện click mở rộng
            if (dragDistance > 5) {
                justDragged = true;
                setTimeout(() => {
                    justDragged = false;
                }, 80);
            }

            // Lưu vị trí mới vào GM
            GM_setValue(GM_KEYS.position, {
                top: container.style.top,
                left: container.style.left
            });
        }

        // Đăng ký listeners
        container.addEventListener('mousedown', dragStart, false);
        document.addEventListener('mousemove', drag, false);
        document.addEventListener('mouseup', dragEnd, false);
        container.addEventListener('touchstart', dragStart, { passive: true });
        document.addEventListener('touchmove', drag, { passive: false });
        document.addEventListener('touchend', dragEnd, false);

        // Trả về hàm cleanup để gỡ bỏ listeners khi cần
        dragCleanup = () => {
            container.removeEventListener('mousedown', dragStart, false);
            document.removeEventListener('mousemove', drag, false);
            document.removeEventListener('mouseup', dragEnd, false);
            container.removeEventListener('touchstart', dragStart);
            document.removeEventListener('touchmove', drag);
            document.removeEventListener('touchend', dragEnd);
            dragCleanup = null;
        };
    }

    // 5. Hiển thị / Ẩn Nút Đồng bộ thông minh (chỉ dành cho Full UI)
    function showSyncUI(sec, uni, les) {
        const syncBtn = document.getElementById('duo-sync-btn');
        if (!syncBtn) return;

        let label = `🔄 Phát hiện Phần ${uni} - Cửa ${sec}`;
        if (les !== undefined && les !== null) {
            label += ` - Bài ${les}`;
        }
        syncBtn.innerHTML = `${label}<br><span style="font-size:10px; opacity:0.8">(Nhấp để đồng bộ)</span>`;
        syncBtn.style.display = 'block';

        // Hủy listener cũ bằng AbortController — tránh cloneNode hack
        if (syncBtnController) syncBtnController.abort();
        syncBtnController = new AbortController();

        syncBtn.addEventListener('click', () => {
            const sectionChanged = state.section !== sec;
            state.section = sec;
            state.unit = uni;
            if (les !== undefined && les !== null) {
                state.lesson = les;
            } else if (sectionChanged) {
                state.lesson = 0; // Tự động reset bài học về 0 khi đồng bộ đổi Cửa
            }

            // Reset các biến phát hiện
            detectedSection = null;
            detectedUnit = null;
            detectedLesson = null;

            saveState();
            hideSyncUI();
            showNotification("Đã đồng bộ Phần " + uni + ", Cửa " + sec + (les !== undefined && les !== null ? ", Bài " + les : "") + "!" + (sectionChanged && (les === undefined || les === null) ? " Bài học đã đặt lại về 0." : ""));
        }, { signal: syncBtnController.signal });
    }

    function hideSyncUI() {
        const syncBtn = document.getElementById('duo-sync-btn');
        if (syncBtn) {
            syncBtn.style.display = 'none';
        }
    }

    // 6. Hiển thị Toast thông báo nội bộ
    function showNotification(msg) {
        const toast = document.getElementById('duo-toast');
        if (toast) {
            toast.innerText = msg;
            toast.style.display = 'block';

            if (toastTimeoutId) clearTimeout(toastTimeoutId);
            toastTimeoutId = setTimeout(() => {
                toast.style.display = 'none';
            }, 4000);
        } else {
            console.log("[Duolingo Tracker] " + msg);
        }
    }

    /**
     * Áp tiến độ trực tiếp từ URL bài học Duolingo.
     * Với URL dạng /lesson/unit/9/level/2: unit trong URL chính là Cửa, level là Bài.
     * @param {string} lessonUrl - URL bài học vừa học
     * @param {string} source - Nguồn phát hiện để log/debug
     * @returns {boolean} true nếu đã cập nhật hoặc URL đã khớp trạng thái hiện tại
     */
    function applyProgressFromLessonUrl(lessonUrl, source) {
        if (!state.autoTrack) return false;

        const urlSection = getUnitFromURL(lessonUrl);
        const urlLesson = getLevelFromURL(lessonUrl);
        if (urlSection === null || urlLesson === null) return false;

        const hasChanged = state.section !== urlSection || state.lesson !== urlLesson;
        if (!hasChanged) return true;

        if (checkNeedsConfirmation(urlSection, urlLesson)) {
            detectedSection = urlSection;
            detectedUnit = state.unit;
            detectedLesson = urlLesson;
            pendingCompletedLevel = null;
            state.layoutMode = 'full';
            saveState();
            showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
            return false;
        }

        state.section = urlSection;
        state.lesson = urlLesson;

        detectedSection = null;
        detectedUnit = null;
        detectedLesson = null;
        pendingCompletedLevel = null;

        saveState();

        console.log("[Duolingo Tracker] Cập nhật trực tiếp từ URL bài học.", {
            source,
            lessonUrl,
            section: state.section,
            unit: state.unit,
            lesson: state.lesson
        });

        showNotification("Tự động: Cửa " + state.section + ", Bài " + state.lesson + " (theo URL bài học)!");

        return true;
    }

    // 7. Đồng bộ tự động từ trang chủ (/learn)
    function detectPageSectionUnit() {
        let foundSec = null;
        let foundUnit = null;

        // Loại bỏ 'span' (quá rộng, hàng nghìn phần tử) — chỉ quét heading và container có label
        const elements = document.querySelectorAll('h1, h2, h3, [class*="title"], [class*="header"]');

        for (const el of elements) {
            const text = el.innerText || el.textContent;
            if (!text) continue;

            if (!foundSec) {
                const secMatch = text.match(/^(?:Cửa|Section)\s+(\d+)/i);
                if (secMatch) foundSec = parseInt(secMatch[1], 10);
            }

            if (!foundUnit) {
                const unitMatch = text.match(/^(?:Phần|Unit)\s+(\d+)/i);
                if (unitMatch) foundUnit = parseInt(unitMatch[1], 10);
            }

            if (foundSec && foundUnit) break;
        }

        if (!foundSec || !foundUnit) {
            for (const el of elements) {
                const text = el.innerText || el.textContent;
                if (!text) continue;

                if (!foundSec) {
                    const secMatch = text.match(/(?:Cửa|Section)\s+(\d+)/i);
                    if (secMatch) foundSec = parseInt(secMatch[1], 10);
                }
                if (!foundUnit) {
                    const unitMatch = text.match(/(?:Phần|Unit)\s+(\d+)/i);
                    if (unitMatch) foundUnit = parseInt(unitMatch[1], 10);
                }
                if (foundSec && foundUnit) break;
            }
        }

        // Cập nhật trạng thái phát hiện
        if (foundSec || foundUnit) {
            const newSec = foundSec || state.section;
            const newUni = foundUnit || state.unit;

            if (newSec !== state.section || newUni !== state.unit) {
                if (newSec === state.section) {
                    // Cùng Cửa (Section), chỉ khác Phần (Unit) -> Tự động đồng bộ Phần không reset bài học
                    state.unit = newUni;
                    saveState();
                    console.log("[Duolingo Tracker] Tự động cập nhật Phần (Unit) trùng khớp:", newUni);
                } else {
                    const hasChanged = detectedSection !== newSec || detectedUnit !== newUni || detectedLesson !== null;
                    detectedSection = newSec;
                    detectedUnit = newUni;
                    detectedLesson = null;

                    if (pendingCompletedLevel !== null) {
                        if (checkNeedsConfirmation(newSec, pendingCompletedLevel)) {
                            detectedSection = newSec;
                            detectedUnit = newUni;
                            detectedLesson = pendingCompletedLevel;
                            pendingCompletedLevel = null;
                            state.layoutMode = 'full';
                            saveState();
                            showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                            return;
                        }

                        state.section = newSec;
                        state.unit = newUni;
                        state.lesson = pendingCompletedLevel;
                        pendingCompletedLevel = null;
                        detectedSection = null;
                        detectedUnit = null;
                        detectedLesson = null;
                        saveState();
                        showNotification("Tự động: Chuyển sang Cửa " + state.section + ", Bài " + state.lesson + "!");
                        return;
                    }

                    if (hasChanged) {
                        updateUI();
                    }
                }
            } else {
                if (detectedSection !== null || detectedUnit !== null || detectedLesson !== null) {
                    if (detectedSection === state.section && detectedUnit === state.unit && (detectedLesson === null || detectedLesson === state.lesson)) {
                        detectedSection = null;
                        detectedUnit = null;
                        detectedLesson = null;
                        updateUI();
                    }
                }
            }
        } else {
            if (detectedSection !== null || detectedUnit !== null || detectedLesson !== null) {
                if (detectedSection === state.section && detectedUnit === state.unit && (detectedLesson === null || detectedLesson === state.lesson)) {
                    detectedSection = null;
                    detectedUnit = null;
                    detectedLesson = null;
                    updateUI();
                }
            }
        }
    }

    /**
     * Kích hoạt cập nhật tiến độ sau khi hoàn thành bài học.
     * Có cooldown 5s để chặn tín hiệu trùng từ cả Fetch lẫn XHR cùng lúc.
     * @param {string} sessionId - ID session để dedup (có thể là 'dom_detected_<timestamp>')
     * @param {number|null} lessonUnit - Unit number từ URL bài học
     * @param {number|null} lessonLevel - Level number từ URL bài học
     */
    function triggerLessonComplete(sessionId, lessonUnit, lessonLevel) {
        const now = Date.now();
        const lastSession = GM_getValue(GM_KEYS.lastSession, '');

        // 1. Kiểm tra Trùng lặp & Cooldown
        if (sessionId && sessionId === lastSession) {
            console.log("[Duolingo Tracker] Bỏ qua: Session ID đã được xử lý.", sessionId);
            return;
        }
        if (now - lastIncrementTime < 8000) {
            console.log("[Duolingo Tracker] Bỏ qua: Đang trong thời gian cooldown 8s.");
            return;
        }

        // Cập nhật session đã xử lý và timestamp
        lastIncrementTime = now;
        if (sessionId) {
            GM_setValue(GM_KEYS.lastSession, sessionId);
        }

        console.log("[Duolingo Tracker] Đang xử lý cập nhật bài học...", {
            lessonUnit,
            lessonLevel,
            currentState: { section: state.section, unit: state.unit, lesson: state.lesson }
        });

        // 2. Xác định Section (Cửa) và Lesson (Bài) cần cập nhật
        const targetSection = lessonUnit !== null ? lessonUnit : getUnitFromURL(activeLessonUrl);
        const targetLevel = lessonLevel !== null ? lessonLevel : getLevelFromURL(activeLessonUrl);

        if (targetSection !== null) {
            if (targetSection === state.section) {
                // Cùng Cửa (Section)
                if (targetLevel !== null) {
                    // Đồng bộ theo link bài học: đặt tiến trình bằng bài học vừa hoàn thành (luôn tiến, không lùi)
                    const newLesson = Math.max(state.lesson, targetLevel);
                    if (newLesson !== state.lesson) {
                        if (checkNeedsConfirmation(targetSection, newLesson)) {
                            detectedSection = targetSection;
                            detectedUnit = state.unit;
                            detectedLesson = newLesson;
                            state.layoutMode = 'full';
                            saveState();
                            showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                        } else {
                            state.lesson = newLesson;
                            saveState();
                            showNotification("Tự động: Bài " + state.lesson + " (cập nhật theo link)");
                        }
                    } else {
                        console.log("[Duolingo Tracker] Giữ nguyên tiến trình (targetLevel=" + targetLevel + " ≤ state.lesson=" + state.lesson + ")");
                    }
                } else {
                    // Không có level trong URL → tăng +1 mặc định
                    const newLesson = state.lesson + 1;
                    if (checkNeedsConfirmation(targetSection, newLesson)) {
                        detectedSection = targetSection;
                        detectedUnit = state.unit;
                        detectedLesson = newLesson;
                        state.layoutMode = 'full';
                        saveState();
                        showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                    } else {
                        state.lesson = newLesson;
                        saveState();
                        showNotification("Tự động: +1 Bài học vừa học xong!");
                    }
                }
            } else {
                // Khác Cửa (Section) → Tự động cập nhật sang Cửa mới và đặt bài học
                const targetL = targetLevel !== null ? targetLevel : 0;
                if (checkNeedsConfirmation(targetSection, targetL)) {
                    detectedSection = targetSection;
                    detectedUnit = state.unit;
                    detectedLesson = targetL;
                    state.layoutMode = 'full';
                    saveState();
                    showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                } else {
                    const prevSection = state.section;
                    state.section = targetSection;
                    state.lesson = targetL;

                    // Reset detected values để tránh hiện nút sync không cần thiết
                    detectedSection = null;
                    detectedUnit = null;
                    detectedLesson = null;

                    saveState();
                    console.log("[Duolingo Tracker] Tự động chuyển Cửa " + prevSection + " → " + targetSection + ", lesson=" + state.lesson);
                    showNotification("Tự động: Chuyển sang Cửa " + targetSection + (targetLevel !== null ? ", Bài " + state.lesson : "") + "!");
                }
            }
        } else {
            // Không xác định được Section từ URL bài học (Ví dụ: stories hoặc practice chung không chứa /unit/N)
            if (targetLevel !== null) {
                if (targetLevel < state.lesson) {
                    pendingCompletedLevel = targetLevel;
                    showNotification("Đã xong Bài " + targetLevel + ", đang đợi phát hiện Cửa mới...");
                    console.log("[Duolingo Tracker] Chỉ xác định được level thấp hơn hiện tại; đợi /learn phát hiện Cửa mới.", {
                        targetLevel,
                        currentLesson: state.lesson
                    });
                    return;
                }

                const newLesson = Math.max(state.lesson, targetLevel);
                if (newLesson !== state.lesson) {
                    if (checkNeedsConfirmation(state.section, newLesson)) {
                        detectedSection = state.section;
                        detectedUnit = state.unit;
                        detectedLesson = newLesson;
                        state.layoutMode = 'full';
                        saveState();
                        showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                    } else {
                        state.lesson = newLesson;
                        saveState();
                        showNotification("Tự động: Bài " + state.lesson + " (cập nhật theo link)");
                    }
                } else {
                    console.log("[Duolingo Tracker] Không xác định được Cửa, giữ nguyên bài học.");
                }
            } else {
                // Fallback +1 bài học hiện tại của tracker
                if (detectedSection !== null || detectedLesson !== null) {
                    console.log("[Duolingo Tracker] Bỏ qua fallback +1 vì đang có tiến độ chờ đồng bộ.");
                    return;
                }
                const newLesson = state.lesson + 1;
                if (checkNeedsConfirmation(state.section, newLesson)) {
                    detectedSection = state.section;
                    detectedUnit = state.unit;
                    detectedLesson = newLesson;
                    state.layoutMode = 'full';
                    saveState();
                    showNotification("Tiến độ vượt giới hạn tự động. Vui lòng nhấp Đồng bộ!");
                } else {
                    state.lesson = newLesson;
                    saveState();
                    showNotification("Tự động: +1 Bài học vừa học xong!");
                    console.log("[Duolingo Tracker] Không xác định được Cửa/Bài từ URL/API, tăng +1 bài học.");
                }
            }
        }
    }

    // 8. Chặn (Intercept) API Fetch để tự động tăng Bài
    // Dùng unsafeWindow.fetch để tưᤁƳng minh hook vào fetch của trang, không nhầm với sandbox scope
    function hookFetch() {
        const originalFetch = unsafeWindow.fetch;
        unsafeWindow.fetch = async function (...args) {
            const response = await originalFetch(...args);
            try {
                let url = args[0];
                const options = args[1] || {};
                const method = options.method || (url && typeof url === 'object' && url.method) || 'GET';

                let requestUrl = '';
                if (typeof url === 'string') {
                    requestUrl = url;
                } else if (url && typeof url === 'object') {
                    requestUrl = url.url || url.href || '';
                }

                const isSessions = API_INTERCEPT_PATHS.some(p => requestUrl.includes(p));
                const isWrite = ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase());

                if (isSessions && isWrite && response.ok) {
                    const ct = response.headers.get('Content-Type') || '';
                    if (!ct.includes('application/json')) return response;

                    // Capture các URL đồng thì trước khi tiến hành parse json bất đồng bộ
                    const currentActiveUrl = activeLessonUrl;
                    const currentHref = location.href;

                    const clone = response.clone();
                    clone.json().then(data => {
                        if (!data) return;

                        const sessionId = getSessionIdFromPayload(data);

                        if (state.autoTrack && hasCompletedLessonPayload(data)) {
                            const requestUnit = getUnitFromURL(requestUrl) || getUnitFromURL(currentActiveUrl) || getUnitFromURL(currentHref);
                            const requestLevel = getLevelFromURL(requestUrl) || getLevelFromURL(currentActiveUrl) || getLevelFromURL(currentHref);
                            triggerLessonComplete(sessionId, requestUnit, requestLevel);
                        }
                    }).catch(() => {
                        // Bỏ qua lỗi
                    });
                }
            } catch (e) {
                console.error("[Duolingo Tracker] Lỗi trong hook fetch:", e);
            }
            return response;
        };
    }

    // 9. Chặn XHR để bổ sung khả năng phát hiện API
    // Dùng unsafeWindow.XMLHttpRequest để tưᤁƳng minh hook vào XHR của trang
    function hookXHR() {
        const XHR = unsafeWindow.XMLHttpRequest;
        const originalOpen = XHR.prototype.open;
        const originalSend = XHR.prototype.send;

        XHR.prototype.open = function (method, url, ...args) {
            this._url = url && typeof url === 'object' && url.href ? url.href : String(url || '');
            this._method = method;
            return originalOpen.apply(this, [method, url, ...args]);
        };

        XHR.prototype.send = function (body) {
            this.addEventListener('load', () => {
                try {
                    const url = this._url;
                    const method = this._method;
                    if (!url) return;

                    const isSessions = API_INTERCEPT_PATHS.some(p => url.includes(p));
                    const isWrite = ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase());

                    if (isSessions && isWrite && this.status >= 200 && this.status < 300) {
                        // Kiểm tra Content-Type trước khi parse (như đã làm với fetch)
                        const ct = this.getResponseHeader('Content-Type') || '';
                        if (!ct.includes('application/json')) return;

                        // Capture các URL đồng thì trước khi tiến hành parse json bất đồng bộ
                        const currentActiveUrl = activeLessonUrl;
                        const currentHref = location.href;

                        let data;
                        try {
                            data = JSON.parse(this.responseText);
                        } catch (parseErr) {
                            console.warn('[Duolingo Tracker] XHR: Không parse được JSON response.', parseErr);
                            return;
                        }
                        if (!data) return;

                        const sessionId = getSessionIdFromPayload(data);

                        if (state.autoTrack && hasCompletedLessonPayload(data)) {
                            const requestUnit = getUnitFromURL(url) || getUnitFromURL(currentActiveUrl) || getUnitFromURL(currentHref);
                            const requestLevel = getLevelFromURL(url) || getLevelFromURL(currentActiveUrl) || getLevelFromURL(currentHref);
                            triggerLessonComplete(sessionId, requestUnit, requestLevel);
                        }
                    }
                } catch (e) {
                    console.error('[Duolingo Tracker] Lỗi trong hook XHR:', e);
                }
            });
            return originalSend.apply(this, [body]);
        };
    }

    // 10. Giám sát giao diện DOM (dành cho trường hợp API thay đổi cấu trúc hoàn toàn)
    function checkDOMCompletion() {
        const path = location.pathname;
        const isLessonPage = isLessonPath(path);

        if (isLessonPage) {
            // Lưu giữ lại URL bài học hiện tại để dùng phân tích khi cần thiết
            activeLessonUrl = location.href;
            if (!activeLessonStartedAt) {
                activeLessonStartedAt = Date.now();
            }

            // Dấu hiệu màn hình tổng kết: Duolingo hay đổi data-test, nên dùng nhiều tín hiệu nhẹ.
            const progress = document.querySelector('[data-test="player-header-progress-bar"]');
            const hasNextButton = !!document.querySelector('[data-test="player-next"], [data-test="player-continue"], button[type="submit"]');
            const pageText = document.body ? document.body.textContent : '';
            const hasSummaryText = /(xp|point|điểm|hoàn thành|complete|continue|tiếp tục|great|xuất sắc|chúc mừng|congrats|perfect|hoàn hảo|review|luyện tập)/i.test(pageText);

            if ((hasNextButton && !progress) || (hasNextButton && hasSummaryText)) {
                if (!isAtEndScreen) {
                    console.log("[Duolingo Tracker] DOM: Phát hiện màn hình tổng kết bài học.");
                    isAtEndScreen = true;
                }
            }
        }
    }

    /**
     * Xử lý chuyển hướng URL trang (SPA navigation).
     * Kích hoạt cập nhật bài học nếu user chuyển từ trang bài học về /learn sau khi hoàn thành.
     * @param {string} oldPath - Pathname trước khi điều hướng
     * @param {string} newPath - Pathname mới sau khi điều hướng
     */
    function handlePathChange(oldPath, newPath) {
        const wasLessonPage = isLessonPath(oldPath);
        const isNewLessonPage = isLessonPath(newPath);

        const isLearnPage = newPath.startsWith('/learn') || newPath === '/' || newPath === '';

        if (isNewLessonPage) {
            activeLessonUrl = location.href;
            if (!activeLessonStartedAt) {
                activeLessonStartedAt = Date.now();
            }
        }

        // Khi rời /lesson/unit/N/level/M về /learn, URL đã có đủ Cửa/Bài nên cập nhật trực tiếp.
        // Điều này tránh phụ thuộc vào DOM tổng kết vì Duolingo thay đổi màn hình này khá thường xuyên.
        if (wasLessonPage && isLearnPage) {
            const didApplyUrlProgress = applyProgressFromLessonUrl(activeLessonUrl, 'path_change_to_learn');

            if (!didApplyUrlProgress && isAtEndScreen) {
                console.log("[Duolingo Tracker] DOM: Hoàn thành bài và chuyển về trang học. Đang xử lý cập nhật bài học...");
                const targetUnit = getUnitFromURL(activeLessonUrl);
                const targetLevel = getLevelFromURL(activeLessonUrl);
                triggerLessonComplete("dom_detected_" + Date.now(), targetUnit, targetLevel);
            }

            activeLessonUrl = ''; // Reset để tránh trigger sai ở lần sau
        }

        isAtEndScreen = false;
        if (!isNewLessonPage) {
            activeLessonStartedAt = 0;
        }

        if (!wasLessonPage) {
            detectedSection = null;
            detectedUnit = null;
            detectedLesson = null;
        }
        updateUI();
    }

    // 11. Khởi chạy
    function init() {
        if (window.self !== window.top) return;

        // Chặn cả Fetch và XHR ngay lập tức
        hookFetch();
        hookXHR();

        // Đăng ký menu lệnh trong Tampermonkey
        GM_registerMenuCommand("Hiện bảng điều khiển", () => {
            state.layoutMode = 'full';
            saveState();
        });

        // Chờ DOM sẵn sàng để tạo Widget và Style
        const setupUIInterval = setInterval(() => {
            if (document.body && document.head) {
                clearInterval(setupUIInterval);
                injectStyles();
                createWidget();
            }
        }, 100);

        // Hook History API để phát hiện điều hướng SPA ngay lập tức (thay thế polling URL)
        {
            let lastPath = location.pathname;

            function onPathChange() {
                const newPath = location.pathname;
                if (newPath !== lastPath) {
                    const oldPath = lastPath;
                    lastPath = newPath;
                    handlePathChange(oldPath, newPath);
                }
            }

            const origPushState = history.pushState.bind(history);
            const origReplaceState = history.replaceState.bind(history);

            history.pushState = function (...args) {
                origPushState(...args);
                onPathChange();
            };
            history.replaceState = function (...args) {
                origReplaceState(...args);
                onPathChange();
            };

            window.addEventListener('popstate', onPathChange);
        }

        // MutationObserver thay thế polling DOM — chỉ chạy khi trang thực sự thay đổi
        {
            let domScanTimeout = null;

            function scheduleDOMScan() {
                if (domScanTimeout) return; // Throttle 400ms để tránh bão fire liên tục
                domScanTimeout = setTimeout(() => {
                    domScanTimeout = null;
                    checkDOMCompletion();
                    if (location.pathname.startsWith('/learn')) {
                        detectPageSectionUnit();
                    }
                }, 400);
            }

            const domObserver = new MutationObserver(scheduleDOMScan);

            function startObserving() {
                if (document.body) {
                    domObserver.observe(document.body, { childList: true, subtree: true });
                } else {
                    setTimeout(startObserving, 100);
                }
            }
            startObserving();
        }

        // Fallback: đảm bảo widget luôn tồn tại (thưa hơn setInterval cũ)
        const widgetGuardInterval = setInterval(() => {
            if (!widgetContainer && document.body) {
                createWidget();
                clearInterval(widgetGuardInterval);
            }
        }, 3000);

        // Đồng bộ realtime giữa các tab đang mở
        window.addEventListener('focus', () => {
            state.section = GM_getValue(GM_KEYS.section, state.section);
            state.unit = GM_getValue(GM_KEYS.unit, state.unit);
            state.lesson = GM_getValue(GM_KEYS.lesson, state.lesson);
            state.autoTrack = GM_getValue(GM_KEYS.autoTrack, state.autoTrack);
            state.layoutMode = GM_getValue(GM_KEYS.layoutMode, state.layoutMode);
            updateUI();
        });
    }

    init();
})();
