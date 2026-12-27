import { fetchJSON } from "../api.js";
import { escapeHtml, playerAvatarImg, crestImg } from "../format.js";
import { goToTeam } from "./teamDetail.js";
import { goToPlayer } from "./playerDetail.js";

// 경기 탭 통합검색(선수/감독/팀, 2026-12-27 요청 - "경기 탭에서 선수검색, 감독검색, 팀검색").
// 별도 모달이 아니라 기존 앱 전반에서 쓰는 "team-search-wrap 토글형 패널" 패턴을 그대로 따른다
// (리그 탭/나의 팀 탭 등 이미 여러 군데서 같은 톤으로 쓰고 있음 - myTeam.js 참고).
const el = {
  btn: document.getElementById("global-search-btn"),
  panel: document.getElementById("global-search-panel"),
  input: document.getElementById("global-search-input"),
  closeBtn: document.getElementById("global-search-close"),
  results: document.getElementById("global-search-results"),
};

el.btn?.addEventListener("click", () => {
  const opening = el.panel.style.display === "none";
  el.panel.style.display = opening ? "block" : "none";
  if (opening) el.input.focus();
});

el.closeBtn?.addEventListener("click", () => {
  el.panel.style.display = "none";
  el.input.value = "";
  el.results.innerHTML = "";
});

let searchTimer = null;
let requestId = 0;

el.input?.addEventListener("input", () => {
  const q = el.input.value.trim();
  clearTimeout(searchTimer);
  if (q.length < 1) {
    requestId++;
    el.results.innerHTML = "";
    return;
  }
  const id = ++requestId;
  searchTimer = setTimeout(async () => {
    try {
      const data = await fetchJSON(`/search?q=${encodeURIComponent(q)}`);
      if (id !== requestId) return;
      renderResults(data);
    } catch {
      if (id === requestId) el.results.innerHTML = "";
    }
  }, 300);
});

function renderResults(data) {
  const players = data.players || [];
  const coaches = data.coaches || [];
  const teams = data.teams || [];

  if (!players.length && !coaches.length && !teams.length) {
    el.results.innerHTML = '<div class="team-search-empty">검색 결과가 없습니다.</div>';
    return;
  }

  el.results.innerHTML = `
    ${players.length ? section("선수", players.map(playerRow).join("")) : ""}
    ${coaches.length ? section("감독", coaches.map(coachRow).join("")) : ""}
    ${teams.length ? section("팀", teams.map(teamRow).join("")) : ""}
  `;

  el.results.querySelectorAll("[data-player-id]").forEach((rowEl) => {
    rowEl.addEventListener("click", () => {
      goToPlayer(rowEl.dataset.playerId, { name: rowEl.dataset.name, photo: rowEl.dataset.photo || null });
      closePanel();
    });
  });
  el.results.querySelectorAll("[data-coach-team-id]").forEach((rowEl) => {
    rowEl.addEventListener("click", () => {
      const teamId = rowEl.dataset.coachTeamId;
      if (!teamId) {
        alert("소속팀 정보가 없습니다.");
        return;
      }
      goToTeam(teamId, { name: rowEl.dataset.teamName, crest: null });
      closePanel();
      highlightCoachCard();
    });
  });
  el.results.querySelectorAll("[data-team-id]").forEach((rowEl) => {
    rowEl.addEventListener("click", () => {
      goToTeam(rowEl.dataset.teamId, { name: rowEl.dataset.name, crest: rowEl.dataset.crest || null });
      closePanel();
    });
  });
}

function closePanel() {
  el.panel.style.display = "none";
  el.input.value = "";
  el.results.innerHTML = "";
}

function section(title, rowsHtml) {
  return `<div class="global-search-section"><div class="global-search-section-title">${title}</div>${rowsHtml}</div>`;
}

function playerRow(p) {
  const img = playerAvatarImg(p, p.id, "global-search-photo");
  return `
    <div class="global-search-row" data-player-id="${p.id}" data-name="${escapeHtml(p.name || "")}" data-photo="${escapeHtml(p.photo || "")}">
      ${img}
      <div class="global-search-row-info">
        <div class="global-search-row-name">${escapeHtml(p.name || "")}</div>
        <div class="global-search-row-sub">${escapeHtml(p.teamName || p.nationality || "")}</div>
      </div>
    </div>
  `;
}

function coachRow(c) {
  const img = playerAvatarImg(c, c.id, "global-search-photo");
  return `
    <div class="global-search-row" data-coach-team-id="${c.teamId || ""}" data-team-name="${escapeHtml(c.teamName || "")}">
      ${img}
      <div class="global-search-row-info">
        <div class="global-search-row-name">${escapeHtml(c.name || "")}</div>
        <div class="global-search-row-sub">${escapeHtml(c.teamName || "감독")}</div>
      </div>
    </div>
  `;
}

function teamRow(t) {
  return `
    <div class="global-search-row" data-team-id="${t.id}" data-name="${escapeHtml(t.name || "")}" data-crest="${escapeHtml(t.crest || "")}">
      ${crestImg(t, "global-search-crest")}
      <div class="global-search-row-info">
        <div class="global-search-row-name">${escapeHtml(t.name || "")}</div>
        <div class="global-search-row-sub">${escapeHtml(t.competitionName || "")}</div>
      </div>
    </div>
  `;
}

// 감독 검색 결과는 독립된 상세 페이지가 없어 소속팀 페이지의 "스쿼드" 탭 안 감독 카드로 보내야 한다.
// goToTeam이 비동기로 렌더링하므로, 렌더가 끝날 때까지 짧게 폴링한 뒤 스쿼드 탭을 열고 스크롤+강조한다.
function highlightCoachCard() {
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    const squadTabBtn = document.querySelector('.team-tab-btn[data-tab="squad"]');
    const coachCard = document.querySelector(".coach-card");
    if (squadTabBtn && coachCard) {
      clearInterval(timer);
      squadTabBtn.click();
      coachCard.scrollIntoView({ behavior: "smooth", block: "center" });
      coachCard.classList.add("search-highlight");
      setTimeout(() => coachCard.classList.remove("search-highlight"), 1800);
      return;
    }
    if (tries > 30) clearInterval(timer); // 3초 넘게 못 찾으면 포기(팀 로딩 실패 등)
  }, 100);
}
