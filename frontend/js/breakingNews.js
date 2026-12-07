// 브레이킹뉴스/단독처럼 아주 중요한 소식은 경기 탭 하단 배너에 묻히지 않고 화면 맨 위에 바로
// 팝업으로 띄워달라는 요청(2026-12-07, 맨시티 판결문 공개 기사가 그날 시상식 뉴스에 묻혀 배너에
// 안 보였던 걸 계기로 나온 요청) - refreshNews.js가 이미 제목 맨 앞 "[속보]"/"[단독]" 태그를
// isBreakingNews로 표시해주니, 그걸 주기적으로 확인해서 아직 안 본 기사가 있으면 띄운다.
// "골 알림처럼(뉴스 아이콘+경광등 아이콘) 띄워줘" 요청(2026-12-07)으로, matches.js의 골 세리모니
// (.goal-banner-wrap/.goal-popup, 화면 상단 고정 오버레이로 슬라이드다운)와 같은 구조를 그대로
// 가져와 썼다 - 기존의 .app 맨 위에 끼워넣는 배너 형태보다 눈에 훨씬 잘 띈다. 눌러서 기사로
// 이동하거나, 옆으로 스와이프해서(또는 ✕ 버튼으로) 지울 수 있다.
import { fetchJSON } from "./api.js";
import { escapeHtml, emblemImg } from "./format.js";

const DISMISSED_KEY = "pitchpro.dismissedBreakingNews";
const MAX_DISMISSED = 100; // 끝없이 쌓이지 않게 최근 것만 기억
// /news 자체가 20분 간격으로만 갱신되니 그보다 훨씬 자주 확인할 필요는 없지만, 그 사이에 앱을
// 계속 켜두고 있는 사용자에게도 떠야 하니 2분 간격으로 가볍게 폴링한다.
const POLL_INTERVAL_MS = 2 * 60 * 1000;
const TAP_THRESHOLD_PX = 10;
const DISMISS_THRESHOLD_PX = 80;

function readDismissed() {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]");
  } catch {
    return [];
  }
}

function markDismissed(link) {
  const all = readDismissed();
  if (all.includes(link)) return;
  all.push(link);
  while (all.length > MAX_DISMISSED) all.shift();
  localStorage.setItem(DISMISSED_KEY, JSON.stringify(all));
}

let queue = [];
let activeLink = null;
let activeEl = null;

function showNext() {
  if (activeEl || !queue.length) return;
  const item = queue.shift();
  activeLink = item.link;
  activeEl = buildPopup(item);
  document.body.appendChild(activeEl);
  requestAnimationFrame(() => activeEl.classList.add("show"));
}

function closeActive(item) {
  markDismissed(item.link);
  const el = activeEl;
  activeEl = null;
  activeLink = null;
  if (el) {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 500);
  }
  showNext();
}

function breakingTag(title) {
  if (/^\[속보\]/.test(title)) return "속보";
  if (/^\[단독\]/.test(title)) return "단독";
  return "속보"; // 판결/징계급 무거운 [오피셜] 기반 속보도 배지는 "속보"로 통일
}

// 영어 원문(BBC 등)이거나 건조한 제목이라도 바로 읽히게, 서버(refreshNews.js)가 미리 붙여둔
// 한국어 2~3문장 요약(번역 겸)이 있으면 그걸 메인으로 보여주고, 원제목은 참고용으로 작게 덧붙인다
// ("판결문내용 영문 같은거는 한글로 번역해서... 보기 편하게" 요청, 2026-12-07). 요약이 없으면
// (LLM 실패/비용 절약 등) 예전처럼 원제목만 보여준다.
function buildPopup(item) {
  const wrap = document.createElement("div");
  wrap.className = "breaking-news-wrap";
  const tag = breakingTag(item.title);
  const emblem = item.leagueEmblem
    ? emblemImg({ emblem: item.leagueEmblem, name: item.leagueLabel }, "breaking-news-emblem")
    : "";
  const bodyHtml = item.breakingSummary
    ? `<span class="breaking-news-title">${escapeHtml(item.breakingSummary)}</span><span class="breaking-news-original">${escapeHtml(
        item.title
      )}</span>`
    : `<span class="breaking-news-title">${escapeHtml(item.title)}</span>`;
  wrap.innerHTML = `
    <div class="breaking-news-popup">
      <div class="breaking-news-icon-col">
        <span class="breaking-news-icon-news">📰</span>
        <span class="breaking-news-icon-siren">🚨</span>
      </div>
      <div class="breaking-news-main-col">
        <div class="breaking-news-header">
          <span class="breaking-news-tag">${tag}</span>
          ${emblem}
        </div>
        <div class="breaking-news-body">${bodyHtml}</div>
      </div>
      <button type="button" class="breaking-news-close" aria-label="닫기">✕</button>
    </div>
  `;

  const popup = wrap.querySelector(".breaking-news-popup");
  popup.querySelector(".breaking-news-close").addEventListener("click", (e) => {
    e.stopPropagation();
    closeActive(item);
  });

  attachSwipeToDismiss(popup, {
    onDismiss: () => closeActive(item),
    onTap: () => window.open(item.link, "_blank", "noopener"),
  });

  return wrap;
}

// 옆으로 쓸어서 지울 수 있게(요청 핵심 기능) - 포인터 이벤트 하나로 터치/마우스 드래그를 함께
// 처리한다. 가로로 일정 거리 이상 끌면 그대로 화면 밖으로 날아가며 닫히고, 살짝만 움직였다 떼면
// 탭으로 보고 기사를 열며, 그 사이(끌다가 덜 끈 경우)는 원래 자리로 돌아온다. 세로 움직임이 더
// 크면(스크롤 의도) 드래그를 무시한다.
function attachSwipeToDismiss(el, { onDismiss, onTap }) {
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dragging = false;

  el.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".breaking-news-close")) return;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    dragging = true;
    el.style.transition = "none";
    el.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const nextDx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > Math.abs(nextDx)) return;
    dx = nextDx;
    el.style.transform = `translateX(${dx}px)`;
    el.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 200));
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    el.style.transition = "transform 0.2s ease, opacity 0.2s ease";
    if (Math.abs(dx) > DISMISS_THRESHOLD_PX) {
      el.style.transform = `translateX(${dx > 0 ? "120%" : "-120%"})`;
      el.style.opacity = "0";
      setTimeout(onDismiss, 200);
    } else {
      el.style.transform = "translateX(0)";
      el.style.opacity = "1";
      if (Math.abs(dx) < TAP_THRESHOLD_PX) onTap();
    }
  };

  el.addEventListener("pointerup", endDrag);
  el.addEventListener("pointercancel", endDrag);
}

async function checkBreakingNews() {
  let items;
  try {
    const data = await fetchJSON("/news");
    // "최근 40개" 뉴스 풀(data.items)이 아니라 서버가 24시간 따로 누적 보관하는 breakingItems을
    // 본다 - 한 이벤트가 몇 시간째 뉴스를 쏟아내도 더 전에 뜬 속보가 40개 밖으로 밀려나 안 보이는
    // 일이 없게 하려는 것(refreshNews.js 참고, 2026-12-07 "팝업 작동을 안하는거 같은데" 제보로 발견).
    items = data.breakingItems || [];
  } catch {
    return;
  }
  const dismissed = new Set(readDismissed());
  const known = new Set([...queue.map((n) => n.link), activeLink]);
  for (const n of items) {
    if (n.link && !dismissed.has(n.link) && !known.has(n.link)) {
      queue.push(n);
      known.add(n.link);
    }
  }
  showNext();
}

export function initBreakingNews() {
  checkBreakingNews();
  setInterval(checkBreakingNews, POLL_INTERVAL_MS);
}
