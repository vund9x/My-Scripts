// ==UserScript==
// @name         Voz Super Script
// @namespace    VuND9x
// @version      2026.01.29.01
// @icon         https://www.google.com/s2/favicons?sz=64&domain=voz.vn
// @description  Tổng hợp các script voz: Hiện Join date, Hiện nick bị KIA, Oánh dấu chủ thớt, Hiện Reaction Score.
// @author       Vozers & Antigravity
// @match        https://voz.vn/t/*
// @match        https://voz.vn/direct-messages/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @run-at       document-start
// @noframes
// @downloadURL  https://raw.githubusercontent.com/vund9x/My-Scripts/main/browser/scripts/Voz%20Super%20Script.user.js
// @updateURL    https://raw.githubusercontent.com/vund9x/My-Scripts/main/browser/scripts/Voz%20Super%20Script.user.js
// ==/UserScript==

(function () {
  "use strict";

  // --- Configuration ---
  const CONFIG_KEYS = {
    JOIN_DATE: "showJoinDate",
    KIA_CHECK: "showKia",
    OP_HIGHLIGHT: "highlightOp",
    REACTION_SCORE: "showReactionScore",
  };

  const config = {
    joinDate: GM_getValue(CONFIG_KEYS.JOIN_DATE, true),
    kia: GM_getValue(CONFIG_KEYS.KIA_CHECK, true),
    op: GM_getValue(CONFIG_KEYS.OP_HIGHLIGHT, true),
    score: GM_getValue(CONFIG_KEYS.REACTION_SCORE, true),
  };

  // --- Menu Commands ---
  function toggleSetting(key) {
    const current = GM_getValue(key, true);
    GM_setValue(key, !current);
    location.reload();
  }

  function safeRegisterMenu(label, key) {
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand(label, () => toggleSetting(key));
    }
  }

  safeRegisterMenu(
    `Hiện Join Date: ${config.joinDate ? "ON" : "OFF"}`,
    CONFIG_KEYS.JOIN_DATE,
  );
  safeRegisterMenu(
    `Hiện Nick KIA: ${config.kia ? "ON" : "OFF"}`,
    CONFIG_KEYS.KIA_CHECK,
  );
  safeRegisterMenu(
    `Oánh dấu Chủ thớt: ${config.op ? "ON" : "OFF"}`,
    CONFIG_KEYS.OP_HIGHLIGHT,
  );
  safeRegisterMenu(
    `Hiện Reaction Score: ${config.score ? "ON" : "OFF"}`,
    CONFIG_KEYS.REACTION_SCORE,
  );

  // --- Data Cache ---
  // Structure: { userId: { joinDate: timestamp, score: string, kia: boolean } }
  const CACHE_KEY = "vozUserDataCache";
  let userDataCache = {};
  try {
    userDataCache = GM_getValue(CACHE_KEY, {});
  } catch (e) {
    console.error("Voz Super Script: Corrupt cache reset", e);
  }

  // Save cache on unload
  window.addEventListener("beforeunload", () => {
    if (userDataCache && typeof userDataCache === "object") {
      GM_setValue(CACHE_KEY, userDataCache);
    }
  });

  // --- Main Logic ---
  window.addEventListener("DOMContentLoaded", function () {
    // 1. Identify Thread Starter (OP)
    let starterId = null;
    if (config.op) {
      const starterEl = document.querySelector(".username.u-concealed");
      if (starterEl) {
        starterId = starterEl.getAttribute("data-user-id");
      }
      // Add OP CSS
      const style = document.createElement("style");
      style.innerHTML = `
                .userBanner.userBanner--starter {background: none; color: #23497c; border: 1px solid #23497c;}
            `;
      document.head.appendChild(style);
    }

    // 2. CSS for other features
    const style = document.createElement("style");
    style.innerHTML = `
            @media (max-width: 751px) { .message-userTitle.joindate:before {content: ". "} }
            @media (min-width: 752px) { .message-userTitle.joindate + br {display: none;} }
            .message-userTitle.joindate { font-size: 12px; margin-top: 2px; }
            .userBanner.user-score { margin-top: 4px; display: block; width: fit-content; margin-left: auto; margin-right: auto; }
        `;
    document.head.appendChild(style);

    const warningDate = new Date(new Date() - 3 * 30 * 86400 * 1000); // 3 months

    // 3. User Processor
    const processedUsers = new Set();

    function processUser(el) {
      const userId = el.getAttribute("data-user-id");
      if (!userId) return;

      // Avoid processing same element twice (though IO handles this, DOM changes might need care)
      // But here we want to modify the container of this username link.
      const userDetails = el.closest(".message-userDetails");
      if (!userDetails) return;

      // Unique key for element to avoid re-appending
      if (el.dataset.vozSuperProcessed) return;
      el.dataset.vozSuperProcessed = "true";

      // --- Feature: Highlight OP ---
      if (config.op && starterId && userId === starterId) {
        const existingBadge = userDetails.querySelector(".userBanner--starter");
        if (!existingBadge) {
          const badge = document.createElement("div");
          badge.className = "userBanner userBanner--starter message-userBanner";
          badge.innerHTML = "<strong>Chủ thớt</strong>";
          // append after userTitle or at end
          const userTitle = userDetails.querySelector(".userTitle");
          const joinDateEl = userDetails.querySelector(".joindate");

          if (joinDateEl) {
            joinDateEl.after(badge);
          } else if (userTitle && userTitle.parentElement === userDetails) {
            userTitle.after(badge);
          } else {
            userDetails.appendChild(badge);
          }
        }
      }

      // --- Feature: Join Date & Reaction Score ---
      // Render cached data immediately
      let cached = userDataCache[userId] || {};

      if (config.joinDate && cached.joinDate) {
        renderJoinDate(userDetails, cached.joinDate);
      }
      if (config.score && cached.score) {
        renderScore(userDetails, cached.score);
      }
      if (config.kia && cached.isKIA) {
        renderKia(userDetails);
      }

      // Decide if we need to fetch
      const needFetchInfo =
        (config.joinDate && !cached.joinDate) || config.score; // Always fetch score to update? Or rely on cache? Original updates.
      const needFetchKia = config.kia && cached.isKIA === undefined;

      if (needFetchInfo) {
        fetchUserInfo(userId, el.innerText, el.getAttribute("href"));
      }

      if (needFetchKia) {
        fetchKiaStatus(userId, el.innerText);
      }
    }

    // --- Rendering Helpers ---
    function renderJoinDate(container, timestamp) {
      if (container.querySelector(".joindate")) return;

      let jd = new Date(timestamp * 1000);
      let jdStr =
        jd.toLocaleDateString("vi-VN") + (jd < warningDate ? "" : " *");

      // Create Join Date Element
      const jdEl = document.createElement("h5");
      jdEl.className = "message-userTitle joindate";
      jdEl.setAttribute("dir", "auto");
      jdEl.setAttribute("itemprop", "joindate");
      jdEl.textContent = `Joined: ${jdStr}`;

      // Logic from original: Insert after userTitle, but before Badge if exists
      const userTitle = container.querySelector(".userTitle");
      const opBadge = container.querySelector(".userBanner--starter");

      if (opBadge) {
        opBadge.before(jdEl);
      } else if (userTitle) {
        userTitle.after(jdEl);
      }

      // Add <br> if needed (original logic)
      const userBanners = container.querySelectorAll(".userBanner");
      if (userBanners.length >= 2) {
        // original added <br> if 2+ banners.
        // We'll let CSS handle spacing or add if strictly needed.
        // The original added it to innerHTML.
        const br = document.createElement("br");
        jdEl.after(br);
      }
    }

    function renderScore(container, score) {
      let scoreEl = container.querySelector(".user-score");
      if (!scoreEl) {
        scoreEl = document.createElement("h5");
        scoreEl.className =
          "userBanner userBanner--primary message-userBanner user-score";
        scoreEl.style.backgroundColor = "#e2e3e5";
        container.appendChild(scoreEl);
      }

      const isNegative = /^-/.test(score);
      scoreEl.style.color = isNegative ? "#e91e63" : "#23497c";
      scoreEl.textContent = `Score: ${score}`;
    }

    function renderKia(container) {
      const userTitle = container.querySelector(".userTitle");
      if (userTitle) {
        userTitle.innerHTML = "Nơi đảo xa";
      }
    }

    // --- Fetching Logic ---

    function fetchUserInfo(id, username, profilePath) {
      // Combines Join Date and Score fetching
      const token = document.getElementsByName("_xfToken")[0]?.value || "";
      const requestUri = document.location.pathname;
      // The profilePath usually is /u/username.id/
      // Original used: `https://voz.vn/u/${encodeURIComponent(username)}.${id}/?tooltip=true...`
      // Reaction score used: `https://voz.vn${user.url}?tooltip=true...`
      // both result in same URL structure.

      // If we don't have profilePath, construct it
      let url = "";
      if (profilePath) {
        url = `https://voz.vn${profilePath}`;
      } else {
        url = `https://voz.vn/u/${encodeURIComponent(username)}.${id}/`;
      }

      const queryUrl = `${url}?tooltip=true&_xfRequestUri=${encodeURIComponent(requestUri)}&_xfWithData=1&_xfToken=${encodeURIComponent(token)}&_xfResponseType=json`;

      const xhr = new XMLHttpRequest();
      xhr.open("GET", queryUrl);
      xhr.onload = function () {
        if (xhr.status === 200) {
          try {
            const resp = JSON.parse(xhr.responseText);
            const htmlContent = resp.html?.content;
            if (!htmlContent) return;

            // Parse Join Date
            if (config.joinDate) {
              const match = htmlContent.match(/data-timestamp=\"(.*?)\"/);
              if (match && !isNaN(Number(match[1]))) {
                const timestamp = Number(match[1]);
                if (!userDataCache[id]) userDataCache[id] = {};
                userDataCache[id].joinDate = timestamp;

                // Update UI
                document
                  .querySelectorAll(
                    `.message-userDetails a.username[data-user-id="${id}"]`,
                  )
                  .forEach((el) => {
                    renderJoinDate(
                      el.closest(".message-userDetails"),
                      timestamp,
                    );
                  });
              }
            }

            // Parse Score
            if (config.score) {
              // Create dummy element to parse HTML
              const dummy = document.createElement("div");
              dummy.innerHTML = htmlContent;
              const scoreEl = dummy.querySelector(
                ".memberTooltip-stats > div > dl:nth-child(2) > dd",
              );
              if (scoreEl) {
                const score = scoreEl.textContent.trim();
                if (!userDataCache[id]) userDataCache[id] = {};
                userDataCache[id].score = score;

                // Update UI
                document
                  .querySelectorAll(
                    `.message-userDetails a.username[data-user-id="${id}"]`,
                  )
                  .forEach((el) => {
                    renderScore(el.closest(".message-userDetails"), score);
                  });
              }
            }
          } catch (e) {
            console.error("VozSuperScript: Error parsing tooltip", e);
          }
        }
      };
      xhr.send();
    }

    function fetchKiaStatus(id, username) {
      const token = document.getElementsByName("_xfToken")[0]?.value || "";
      const requestUri = document.location.pathname;
      const queryUrl = `https://voz.vn/index.php?members/find&q=${encodeURIComponent(username)}&_xfRequestUri=${encodeURIComponent(requestUri)}&_xfWithData=1&_xfToken=${encodeURIComponent(token)}&_xfResponseType=json`;

      const xhr = new XMLHttpRequest();
      xhr.open("GET", queryUrl);
      xhr.onload = function () {
        if (xhr.status === 200) {
          try {
            const resp = JSON.parse(xhr.responseText);
            // Original logic: if NOT in results, then KIA.
            const results = resp.results || [];
            // Check if exact match exists.
            // Original: !results.some(function (r) { return r.id === username; });
            const isKIA = !results.some((r) => r.id === username);

            if (!userDataCache[id]) userDataCache[id] = {};
            userDataCache[id].isKIA = isKIA;

            if (isKIA) {
              document
                .querySelectorAll(
                  `.message-userDetails a.username[data-user-id="${id}"]`,
                )
                .forEach((el) => {
                  renderKia(el.closest(".message-userDetails"));
                });
            }
          } catch (e) {
            console.error("VozSuperScript: Error parsing KIA check", e);
          }
        }
      };
      xhr.send();
    }

    // --- Intersection Observer ---
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          processUser(entry.target);
          // We can keep observing if we want updates, but usually one-off is enough per element instance.
          // However, original JoinDate unobserves.
          observer.unobserve(entry.target);

          // NOTE: If the same user appears multiple times, the other instances are separate DOM nodes.
          // The observer observes ALL of them.
        }
      });
    });

    // Initialize Observer
    const elements = document.querySelectorAll(
      ".message-userDetails a.username",
    );
    elements.forEach((el) => observer.observe(el));

    // Watch for new posts (Infinite scroll or Ajax pagination)
    // Ideally use a MutationObserver on the message container, but purely observing new .username elements might be tricky without it.
    // Original JoinDate used MutationObserver or just ran once?
    // Original JoinDate: just ran on existing elements? No.
    // Original: `let observer = new IntersectionObserver(inoHandler); let els = ...; els.forEach(el => observer.observe(el));`
    // It DOES NOT handle dynamic content loading in the provided code!

    // Wait, `Currently` Voz might use ajax pagination.
    // If the original script didn't handle dynamic content, I should improve it.
    // I will add a MutationObserver to watch for new nodes.

    const mainObserver = new MutationObserver((mutations) => {
      mutations.forEach((mu) => {
        mu.addedNodes.forEach((node) => {
          if (node.nodeType === 1) {
            // Element
            if (
              node.matches &&
              node.matches(".message-userDetails a.username")
            ) {
              observer.observe(node);
            } else {
              // Check children
              const users = node.querySelectorAll
                ? node.querySelectorAll(".message-userDetails a.username")
                : [];
              users.forEach((u) => observer.observe(u));
            }
          }
        });
      });
    });

    const contentBody = document.querySelector(".p-body-main") || document.body;
    mainObserver.observe(contentBody, { childList: true, subtree: true });
  });
})();
