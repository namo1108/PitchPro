import { fetchJSON } from "../api.js";
import { onTabChange, pushSubView } from "../router.js";
import { emblemImg, crestImg, transferAvatarImg, fadeIn, skeletonList, escapeHtml, KST_TIME_ZONE, playerHintFromElement } from "../format.js";
import { goToPlayer } from "./playerDetail.js";
import { isFavorite, listFavorites } from "../favorites.js";

// 겨울 이적시장 트래커 허브(2027-01 지시서) - 필터는 "현재 보고 있는 화면"(리그 목록 또는 리그 상세)을
// 항상 state.filter 기준으로 다시 그리는 방식으로 구현한다 - 따로 필터링된 사본을 들고 다니지 않고
// state.leagues(원본)에서 매번 다시 계산해서, 필터 조합이 늘어나도 꼬일 여지가 없게 한다.
const state = {
  leagues: [],
  loaded: false,
  currentLeagueCode: null,
  filter: { type: "all", favoritesOnly: false },
  // 이적 루머 카드 그리드(2027-01-02 지시서) - 위 state.leagues(확정 이적, API-Football)와 별개로
  // /news 풀에서 뽑는다.
  rumors: { items: [], loaded: false, filter: "all", favoritesOnly: false },
};

const el = {
  list: document.getElementById("transfers-list"),
  detailWrap: document.getElementById("transfers-detail-wrap"),
  detailHeader: document.getElementById("transfers-detail-header"),
  teamsWrap: document.getElementById("transfers-teams-wrap"),
  backBtn: document.getElementById("transfers-back-btn"),
  filterBar: document.getElementById("transfers-filter-bar"),
  recentWrap: document.getElementById("transfers-recent-wrap"),
  recentScroll: document.getElementById("transfers-recent-scroll"),
  rumorsWrap: document.getElementById("transfers-rumors-wrap"),
  rumorsFilterBar: document.getElementById("transfers-rumors-filter-bar"),
  rumorsGrid: document.getElementById("transfers-rumors-grid"),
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

// ---------- 이적 루머 카드 그리드(2027-01-02 지시서) ----------
// 실제 "오피셜/유력/루머" 신뢰도로 분류된 이적 루머 전용 데이터 소스가 앱에 없어서(API-Football
// /transfers는 이미 성사된 이적만 줌, 신뢰도 개념 자체가 없음), 사용자 확인을 거쳐 연중 계속 들어오는
// /news 피드를 재활용한다 - refreshNews.js가 이미 제목/본문 키워드로 판별해둔 isTransferNews=true
// 항목만 모아서, 그 중 "[오피셜]" 태그가 붙었으면 오피셜, "임박/유력/단독/합의/근접" 같은 문구가
// 있으면 유력, 나머지는 전부 루머로 분류한다. "유력"은 refreshNews.js TRANSFER_NEWS_TITLE 정규식엔
// 일부러 안 들어가 있지만(우승 유력 등 오탐 방지) 여기선 이미 이적 기사로 한 번 걸러진 뒤라 안전하다.
const RUMOR_OFFICIAL_TAG = /^\[오피셜\]/;
const RUMOR_LIKELY_HINT = /임박|유력|단독|합의|근접/;
const RUMOR_TIER_META = {
  official: { label: "오피셜", cls: "official", confidence: 100 },
  likely: { label: "유력", cls: "likely", confidence: 80 },
  rumor: { label: "루머", cls: "rumor", confidence: 50 },
};

function classifyRumorTier(n) {
  if (RUMOR_OFFICIAL_TAG.test(n.title)) return "official";
  if (RUMOR_LIKELY_HINT.test(`${n.title} ${n.description || ""}`)) return "likely";
  return "rumor";
}

// 뉴스 기사엔 "선수명"/"이전 구단"/"이적 구단"이 구조화된 필드로 없어서(제목 문장 형태가 매체마다
// 제각각이라 정확한 선수명만 따로 뽑아내긴 어려움), 국내 스포츠 매체가 흔히 쓰는 "<주체>, <나머지>"
// 제목 관행을 이용해 쉼표 앞부분만 굵게 보여주는 선에서 best-effort로 처리한다(쉼표가 없거나 너무
// 뒤에 있으면 제목 전체를 그대로 보여줌) - 포지션/나이/정확한 이적료처럼 원천적으로 알 수 없는 값은
// 절대 지어내지 않는다.
// "[오피셜]"/"[속보]"/"[단독]" 같은 태그는 위에서 이미 상태 배지(오피셜/유력/루머)로 따로 보여주니
// 제목 텍스트에서는 중복으로 안 보이게 먼저 떼어낸다.
const LEADING_BRACKET_TAG = /^\[[^\]]+\]\s*/;
function rumorHeadlineParts(rawTitle) {
  const title = rawTitle.replace(LEADING_BRACKET_TAG, "");
  const commaIdx = title.indexOf(",");
  if (commaIdx > 0 && commaIdx < 20) {
    return { lead: title.slice(0, commaIdx).trim(), rest: title.slice(commaIdx + 1).trim() };
  }
  return { lead: title, rest: "" };
}

function timeAgo(iso) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "방금 전";
  if (min < 60) return `${min}분 전`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}시간 전`;
  const day = Math.floor(hour / 24);
  if (day < 7) return `${day}일 전`;
  return new Date(iso).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
}

// "관심팀만 ★" 필터(팀 검색 결과 즐겨찾기와 동일한 favorites.js 저장소)용 - 뉴스 기사엔 팀 id가 없어서
// teamIsFavorite(팀 id 비교)과 달리 여기선 즐겨찾기한 팀 이름이 제목/본문에 등장하는지로 판단한다.
// "토트넘 홋스퍼"처럼 공식 풀네임은 기사 제목에 거의 안 쓰이니, 전체 이름 포함 여부 외에 첫 단어("토트넘")
// 포함 여부도 같이 본다 - 팀 이름이 아주 짧은 경우(1글자 등) 엉뚱하게 걸리는 걸 막으려 2글자 이상만 허용.
function rumorMatchesFavorite(n) {
  const favs = listFavorites();
  if (!favs.length) return false;
  const haystack = `${n.title} ${n.description || ""}`;
  return favs.some((f) => {
    if (!f.name) return false;
    if (haystack.includes(f.name)) return true;
    const firstToken = f.name.split(" ")[0];
    return firstToken.length >= 2 && haystack.includes(firstToken);
  });
}

async function loadRumors() {
  try {
    const data = await fetchJSON("/news");
    const items = (data.items || [])
      .filter((n) => n.isTransferNews)
      .map((n) => ({ ...n, tier: classifyRumorTier(n) }))
      .sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
    state.rumors.items = items;
    state.rumors.loaded = true;
    renderRumors();
  } catch {
    // 루머 섹션만 조용히 빈 상태로 두고(렌더 자체를 스킵), 이적시장 트래커 본체 동작엔 영향 없게 한다.
  }
}

function computeFilteredRumors() {
  return state.rumors.items.filter((n) => {
    if (state.rumors.filter !== "all" && n.tier !== state.rumors.filter) return false;
    if (state.rumors.favoritesOnly && !rumorMatchesFavorite(n)) return false;
    return true;
  });
}

function rumorCardHtml(n) {
  const meta = RUMOR_TIER_META[n.tier];
  const { lead, rest } = rumorHeadlineParts(n.title);
  const isFav = rumorMatchesFavorite(n);
  const descLine = rest || n.description || "";
  return `
    <a class="rumor-card" href="${escapeHtml(n.link)}" target="_blank" rel="noopener">
      <div class="rumor-card-top">
        <span class="rumor-tier-badge ${meta.cls}">${meta.label}</span>
        <span class="rumor-league">${n.leagueLabel ? escapeHtml(n.leagueLabel) : ""}</span>
        <span class="rumor-fav-star ${isFav ? "active" : ""}" title="${isFav ? "관심팀 관련 기사" : ""}">${isFav ? "★" : "☆"}</span>
      </div>
      <div class="rumor-headline">${escapeHtml(lead)}</div>
      <div class="rumor-source-box">
        ${n.leagueEmblem ? `<img src="${escapeHtml(n.leagueEmblem)}" class="rumor-league-emblem" alt="" />` : ""}
        <span class="rumor-source-text">${escapeHtml(n.source || "")} · ${timeAgo(n.pubDate)}</span>
      </div>
      ${descLine ? `<div class="rumor-desc">${escapeHtml(descLine)}</div>` : ""}
      <div class="rumor-confidence-row">
        <span class="rumor-confidence-label">신뢰도</span>
        <span class="rumor-confidence-pct">${meta.confidence}%</span>
      </div>
      <div class="rumor-confidence-bar"><div class="rumor-confidence-fill" style="width: ${meta.confidence}%;"></div></div>
    </a>
  `;
}

function renderRumors() {
  const items = computeFilteredRumors();
  if (!state.rumors.items.length) {
    el.rumorsWrap.style.display = "none";
    return;
  }
  el.rumorsWrap.style.display = "block";
  el.rumorsGrid.innerHTML = items.length
    ? items.map(rumorCardHtml).join("")
    : '<div class="empty-state">이 필터에 맞는 이적 루머가 없습니다.</div>';
}

function wireRumorsFilterBar() {
  el.rumorsFilterBar.querySelectorAll("[data-rumor-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.rumorFilter;
      if (key === "favorites") {
        state.rumors.favoritesOnly = !state.rumors.favoritesOnly;
        btn.classList.toggle("active", state.rumors.favoritesOnly);
      } else {
        state.rumors.filter = key;
        el.rumorsFilterBar.querySelectorAll("[data-rumor-filter]:not(.filter-chip-favorite)").forEach((b) => b.classList.toggle("active", b === btn));
      }
      renderRumors();
    });
  });
}
wireRumorsFilterBar();

// leagues.js와 같은 이유로(탭을 벗어나면 router.js의 backStack은 비워지는데 상세 화면 DOM은
// 그대로 남아있음) 탭 재진입 시 항상 목록부터 보여준다.
onTabChange("transfers", () => {
  showTransfersList();
  if (!state.loaded) loadTransfers();
  if (!state.rumors.loaded) loadRumors();
});
