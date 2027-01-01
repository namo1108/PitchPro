import { fetchJSON } from "../api.js";
import { onTabChange, pushSubView } from "../router.js";
import { emblemImg, crestImg, transferAvatarImg, fadeIn, skeletonList, KST_TIME_ZONE, playerHintFromElement } from "../format.js";
import { goToPlayer } from "./playerDetail.js";
import { isFavorite } from "../favorites.js";

// 겨울 이적시장 트래커 허브(2027-01 지시서) - 필터는 "현재 보고 있는 화면"(리그 목록 또는 리그 상세)을
// 항상 state.filter 기준으로 다시 그리는 방식으로 구현한다 - 따로 필터링된 사본을 들고 다니지 않고
// state.leagues(원본)에서 매번 다시 계산해서, 필터 조합이 늘어나도 꼬일 여지가 없게 한다.
const state = { leagues: [], loaded: false, currentLeagueCode: null, filter: { type: "all", favoritesOnly: false } };

const el = {
  list: document.getElementById("transfers-list"),
  detailWrap: document.getElementById("transfers-detail-wrap"),
  detailHeader: document.getElementById("transfers-detail-header"),
  teamsWrap: document.getElementById("transfers-teams-wrap"),
  backBtn: document.getElementById("transfers-back-btn"),
  filterBar: document.getElementById("transfers-filter-bar"),
  recentWrap: document.getElementById("transfers-recent-wrap"),
  recentScroll: document.getElementById("transfers-recent-scroll"),
};

function formatTransferDate(dateStr) {
  if (!dateStr) return "";
  return new Date(dateStr).toLocaleDateString("ko-KR", { timeZone: KST_TIME_ZONE, month: "long", day: "numeric" });
}

// "€ 55M"처럼 실제 이적료 문구가 오면 그대로 보여준다(API-Football이 드물게 제공). "Return from
// loan"(임대 복귀)이 /loan/i에 걸려 새 임대처럼 보이던 것과, 금액 없는 "Transfer"가 의미있는 이적료인
// 것처럼 그대로 노출되던 걸 고쳤다(src/scheduled/refreshTransferMarket.js formatMoveType와 동일 로직).
function feeLabel(moveType) {
  if (!moveType) return "";
  if (/return/i.test(moveType) && /loan/i.test(moveType)) return "임대 복귀";
  if (/free/i.test(moveType)) return "자유계약";
  if (/loan/i.test(moveType)) return "임대";
  if (/n\/?a/i.test(moveType)) return "";
  if (/^transfer$/i.test(moveType.trim())) return "";
  return moveType;
}

// 이번 세션에 한 번 그려본 뒤로는(state.loaded) 탭을 다시 눌러도 스켈레톤으로 비우지 않고 화면에
// 남겨둔 채 조용히 새로 받아와서 갈아끼운다 - 매번 탭 전환마다 깜빡이며 로딩되는 느낌을 없앤다.
async function loadTransfers() {
  if (!state.loaded) el.list.innerHTML = skeletonList(8);
  try {
    const data = await fetchJSON("/transfers");
    state.leagues = data.leagues || [];
    renderRecentTransfers();
    renderLeagueList(!state.loaded);
    state.loaded = true;
  } catch (err) {
    if (!state.loaded) el.list.innerHTML = `<div class="error-state">이적 소식을 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

// [전체]/[이적료 있음]/[자유계약]/[임대]는 서로 배타적인 하나의 선택(type), [관심팀만 ★]은 독립적으로
// 더해지는 토글(favoritesOnly)이라 같이 켤 수 있다(예: "관심팀만" + "임대"만 동시에).
function itemMatchesType(t, type) {
  if (type === "fee") return !!t.feeAmount;
  if (type === "free") return feeLabel(t.moveType) === "자유계약";
  if (type === "loan") return /loan/i.test(t.moveType || "");
  return true;
}

// team.teamId는 /transfers 응답에 원본 API-Football 숫자 id 그대로 내려오는데(koreanTeamName 보정만
// 거침), favorites.js는 팀 id를 전부 문자열로 저장/비교한다(다른 화면들처럼 String()로 맞춰줘야
// isFavorite가 항상 false로 새지 않는다).
function teamIsFavorite(team) {
  return isFavorite(String(team.teamId));
}

// 칩 필터를 반영한 리그 목록을 state.leagues(원본)에서 매번 다시 계산한다 - 리그/팀 전체가 필터에
// 안 걸리면 통째로 빠진다(빈 리그/빈 팀 아코디언이 보이는 걸 막기 위함).
function computeFilteredLeagues() {
  return state.leagues
    .map((l) => {
      const teams = l.teams
        .filter((team) => !state.filter.favoritesOnly || teamIsFavorite(team))
        .map((team) => ({ ...team, items: team.items.filter((t) => itemMatchesType(t, state.filter.type)) }))
        .filter((team) => team.items.length > 0);
      const totalItems = teams.reduce((sum, t) => sum + t.items.length, 0);
      return { ...l, teams, totalItems };
    })
    .filter((l) => l.teams.length > 0);
}

// 리그를 통째로 하나의 긴 목록으로 다 그리면(수백 건) 렉이 걸려서, 리그 목록 -> 리그별 팀 아코디언
// 순으로 화면을 나눠 한 번에 그리는 양을 크게 줄인다(리그 화면(leagues.js)과 같은 구조).
function renderLeagueList(animate) {
  const leagues = computeFilteredLeagues();
  if (!leagues.length) {
    el.list.innerHTML = `<div class="empty-state">${state.leagues.length ? "이 필터에 맞는 이적 소식이 없습니다." : "최근 이적 소식이 아직 없습니다."}</div>`;
    return;
  }

  el.list.innerHTML = leagues
    .map(
      (l) => `
      <div class="league-row" data-code="${l.code}">
        ${emblemImg(l, "league-row-emblem")}
        <span class="league-row-name">${l.name}</span>
        <span class="transfer-count-badge">${l.totalItems}건</span>
        <span class="league-row-arrow">›</span>
      </div>
    `
    )
    .join("");

  if (animate) fadeIn(el.list);
  el.list.querySelectorAll("[data-code]").forEach((row) => {
    row.addEventListener("click", () => openLeague(row.dataset.code));
  });
}

// 목록으로 되돌리는 동작 - 뒤로가기 버튼과 하드웨어/제스처 뒤로가기 둘 다 결국 이 함수로 귀결된다.
function showTransfersList() {
  state.currentLeagueCode = null;
  el.detailWrap.style.display = "none";
  el.list.style.display = "flex";
}

function openLeague(code) {
  const league = computeFilteredLeagues().find((l) => l.code === code);
  if (!league) return;

  state.currentLeagueCode = code;
  el.detailHeader.innerHTML = `${emblemImg(league, "league-detail-emblem")}<span>${league.name}</span>`;
  el.list.style.display = "none";
  el.detailWrap.style.display = "block";
  pushSubView(showTransfersList);
  renderTeams(league.teams);
}

// 필터 칩이 바뀌면 지금 보고 있는 화면(목록 또는 리그 상세)만 다시 그린다 - 리그 상세를 보던 중
// 필터 때문에 그 리그 자체가 통째로 사라지면(예: "관심팀만"인데 이 리그엔 관심팀이 없음) 목록으로
// 돌려보낸다.
function refreshAfterFilterChange() {
  if (state.currentLeagueCode) {
    const league = computeFilteredLeagues().find((l) => l.code === state.currentLeagueCode);
    if (!league) {
      history.back();
      return;
    }
    el.detailHeader.innerHTML = `${emblemImg(league, "league-detail-emblem")}<span>${league.name}</span>`;
    renderTeams(league.teams);
  } else {
    renderLeagueList(false);
  }
}

function wireFilterBar() {
  el.filterBar.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.filter;
      if (key === "favorites") {
        state.filter.favoritesOnly = !state.filter.favoritesOnly;
        btn.classList.toggle("active", state.filter.favoritesOnly);
      } else {
        state.filter.type = key;
        el.filterBar.querySelectorAll("[data-filter]:not(.filter-chip-favorite)").forEach((b) => b.classList.toggle("active", b === btn));
      }
      refreshAfterFilterChange();
    });
  });
}
wireFilterBar();

// "최근 주요 이적" 가로 스크롤 요약 - 필터 칩과 무관하게 항상 같은 기준(실제 이적료가 확인된 건)으로
// 뽑아서, 필터를 바꿔도 위쪽 요약은 그대로 유지되는 "오늘의 하이라이트" 역할만 한다. direction==="in"
// 쪽만 쓰는 이유는 같은 이적이 방출팀/영입팀 양쪽 관점에서 한 번씩 중복으로 들어있기 때문(위
// handleTransfers 주석 참고) - "in"만 쓰면 한 번만 잡힌다.
function computeRecentMajorTransfers() {
  const all = state.leagues.flatMap((l) => l.teams.flatMap((team) => team.items.filter((t) => t.direction === "in" && t.feeAmount)));
  const seen = new Set();
  const unique = all.filter((t) => {
    const key = `${t.playerId}:${t.date}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 12);
}

function recentTransferCardHtml(t) {
  return `
    <div class="transfer-recent-card" data-player-id="${t.playerId}">
      ${transferAvatarImg({ id: t.playerId, name: t.playerName, photo: t.playerPhoto }, "transfer-player-photo transfer-recent-photo")}
      <div class="transfer-recent-name">${t.playerName}</div>
      <div class="transfer-recent-move">
        ${crestImg({ crest: t.fromCrest, name: t.fromTeam }, "transfer-recent-crest")}
        <span class="transfer-recent-arrow">→</span>
        ${crestImg({ crest: t.toCrest, name: t.toTeam }, "transfer-recent-crest")}
      </div>
      <div class="transfer-recent-fee">${t.feeAmount}</div>
    </div>
  `;
}

function renderRecentTransfers() {
  const items = computeRecentMajorTransfers();
  if (!items.length) {
    el.recentWrap.style.display = "none";
    return;
  }
  el.recentWrap.style.display = "block";
  el.recentScroll.innerHTML = items.map(recentTransferCardHtml).join("");
  el.recentScroll.querySelectorAll("[data-player-id]").forEach((card) => {
    card.addEventListener("click", () => goToPlayer(card.dataset.playerId, playerHintFromElement(card)));
  });
  loadPhotosFor(items, el.recentScroll);
}

// 실제 되돌리기는 pushSubView가 등록해둔 콜백(showTransfersList)이 popstate 시점에 처리한다.
el.backBtn.addEventListener("click", () => history.back());

// 팀 목록만 먼저 그리고, 각 팀의 실제 이적 내역은 눌러서 펼칠 때 그때 그려서(+사진도 그때 불러옴)
// 리그 하나에 팀이 많아도(K리그 제외 대부분 15~20개) 초기 렌더링 부담이 없게 한다.
function renderTeams(teams) {
  el.teamsWrap.innerHTML = teams
    .map(
      (team, i) => `
      <div class="transfer-team-group">
        <button class="transfer-team-toggle" data-team-idx="${i}">
          <span class="transfer-team-toggle-name">${team.teamName}</span>
          <span class="transfer-count-badge">${team.items.length}건</span>
          <span class="transfer-team-toggle-arrow">▾</span>
        </button>
        <div class="transfer-team-body" data-team-body="${i}" style="display: none;"></div>
      </div>
    `
    )
    .join("");

  fadeIn(el.teamsWrap);
  el.teamsWrap.querySelectorAll("[data-team-idx]").forEach((btn) => {
    btn.addEventListener("click", () => toggleTeam(teams, Number(btn.dataset.teamIdx), btn));
  });
}

// 이적료/자유계약/임대 배지 컬러 정리(2027-01 지시서) - feeAmount(Transfermarkt 실제 이적료)가
// 있으면 "이적료 있음" 노란 배지, 없으면 moveType 문구(feeLabel)로 자유계약/임대를 초록/시안 배지로
// 구분한다. 어느 쪽에도 안 걸리는 moveType(예: 그 외 잡다한 문구)은 무채색 배지로 둔다.
function feeBadgeInfo(t) {
  if (t.feeAmount) return { cls: "fee", label: t.feeAmount };
  const label = feeLabel(t.moveType);
  if (!label) return null;
  if (label === "자유계약") return { cls: "free", label };
  if (label.startsWith("임대")) return { cls: "loan", label };
  return { cls: "other", label };
}

function transferRowHtml(t) {
  const feeBadge = feeBadgeInfo(t);
  const directionBadge = t.direction === "in" ? '<span class="transfer-direction in">영입</span>' : '<span class="transfer-direction out">방출</span>';

  return `
    <div class="transfer-row" data-player-id="${t.playerId}">
      ${transferAvatarImg({ id: t.playerId, name: t.playerName, photo: t.playerPhoto }, "transfer-player-photo")}
      <div class="transfer-info">
        <div class="transfer-player-name">${t.playerName} ${directionBadge}</div>
        <div class="transfer-move">
          <span class="transfer-team">${crestImg({ crest: t.fromCrest, name: t.fromTeam }, "transfer-team-crest")}${t.fromTeam}</span>
          <span class="transfer-arrow">→</span>
          <span class="transfer-team">${crestImg({ crest: t.toCrest, name: t.toTeam }, "transfer-team-crest")}${t.toTeam}</span>
        </div>
        <div class="transfer-meta">
          ${formatTransferDate(t.date)}
          ${feeBadge ? `<span class="transfer-fee-badge ${feeBadge.cls}">${feeBadge.label}</span>` : ""}
        </div>
      </div>
    </div>
  `;
}

function toggleTeam(teams, idx, btn) {
  const body = el.teamsWrap.querySelector(`[data-team-body="${idx}"]`);
  const isOpen = body.style.display !== "none";
  if (isOpen) {
    body.style.display = "none";
    btn.classList.remove("open");
    return;
  }

  btn.classList.add("open");
  body.style.display = "block";
  if (body.dataset.rendered) return;

  const team = teams[idx];
  body.innerHTML = team.items.map(transferRowHtml).join("");
  body.dataset.rendered = "1";
  body.querySelectorAll("[data-player-id]").forEach((row) => {
    row.style.cursor = "pointer";
    row.addEventListener("click", () => goToPlayer(row.dataset.playerId, playerHintFromElement(row)));
  });
  loadPhotosFor(team.items, body);
}

// API-Football의 이적 목록 응답 자체엔 선수 사진이 없어서, 실제로 펼쳐본 팀의 선수들만
// 별도 엔드포인트로 필요한 만큼만 가져와 채워 넣는다(실패해도 레고 아바타 폴백으로 보이니 조용히 무시).
async function loadPhotosFor(items, container) {
  const ids = [...new Set(items.map((t) => t.playerId).filter(Boolean))];
  if (!ids.length) return;
  try {
    const data = await fetchJSON(`/players/photos?ids=${ids.join(",")}`);
    const photos = data.photos || {};
    container.querySelectorAll("[data-player-id]").forEach((row) => {
      const url = photos[row.dataset.playerId];
      if (!url) return;
      const img = row.querySelector(".transfer-player-photo");
      if (img) img.src = url;
    });
  } catch {
    // 무시
  }
}

// leagues.js와 같은 이유로(탭을 벗어나면 router.js의 backStack은 비워지는데 상세 화면 DOM은
// 그대로 남아있음) 탭 재진입 시 항상 목록부터 보여준다.
onTabChange("transfers", () => {
  showTransfersList();
  if (!state.loaded) loadTransfers();
});
