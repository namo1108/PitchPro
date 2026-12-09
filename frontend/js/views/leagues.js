import { fetchJSON } from "../api.js";
import { onTabChange, pushSubView, setLeagueStandingsOpener } from "../router.js";
import {
  crestImg,
  emblemImg,
  playerAvatarImg,
  fadeIn,
  skeletonList,
  teamHintFromElement,
  playerHintFromElement,
  standingsTablesHtml,
  formatMatchDateTime,
  dateWithOffset,
  toISODate,
} from "../format.js";
import { goToTeam } from "./teamDetail.js";
import { goToPlayer } from "./playerDetail.js";
import { loadMatchDetail } from "./matches.js";
import { openNotifyMatchesPicker } from "../notifyTeamsPicker.js";

// 대회 27개를 한 줄짜리 긴 리스트로 두면 원하는 리그를 찾기 힘들어서, 지역/성격별로 묶어
// 트리(아코디언)로 접었다 펼치게 한다. 코드에 없는 대회는 자동으로 "기타"에 담긴다.
//
// theme: 이 그룹을 펼치면 리그 탭 화면 전체에 그 리그 톤의 배경 연출을 입힌다(2026-08-28/29 사용자
// 요청, 각 리그 공식 그래픽 참고 - 브랜드 컬러 + 그 그룹의 대표 대회 엠블럼을 화면 뒤에 크게 반투명
// 워터마크로 깐다). 카드 하나가 아니라 화면 전체 배경이라 style.css의 #view-leagues[data-theme]
// 규칙으로 처리한다(syncViewTheme 참고). 테마를 넣으려고 "유럽 5대리그"(예전엔 5개 리그를 한 그룹에
// 묶어뒀음)를 리그별로 쪼갰다 - 그래야 그룹 하나 = 리그 하나 = 테마 하나가 맞아떨어진다. 같은 이유로
// UEFA 챔피언스리그(원래 "국제대회"에 있었음)와 MLS(원래 "아메리카·기타"에 있었음)도 따로 뺐다.
const LEAGUE_GROUPS = [
  { title: "국제대회", codes: ["WC", "EC", "AG", "UNL", "CNL", "ACL", "ACL2", "ACUP"] },
  { title: "UEFA 챔피언스리그", codes: ["CL"], theme: "cl" },
  { title: "국내(K리그)", codes: ["KL1", "KL2", "KFA", "K3", "K4"], theme: "kleague" },
  { title: "프리미어리그", codes: ["PL"], theme: "pl" },
  { title: "라리가", codes: ["PD"], theme: "pd" },
  { title: "분데스리가", codes: ["BL1"], theme: "bl1" },
  { title: "세리에 A", codes: ["SA"], theme: "sa" },
  { title: "리그앙", codes: ["FL1"], theme: "fl1" },
  { title: "MLS", codes: ["MLS"], theme: "mls" },
  { title: "유럽 기타", codes: ["DED", "PPL", "ELC", "NOR", "DEN", "SCO", "TUR"] },
  { title: "아시아", codes: ["J1", "J2", "J3"] },
  { title: "아메리카·기타", codes: ["BSA", "AUS", "KSA", "CHN"] },
];
const THEME_BY_TITLE = new Map(LEAGUE_GROUPS.filter((g) => g.theme).map((g) => [g.title, g.theme]));
// 리그 상세/순위 화면(openLeague)은 그룹이 아니라 대회 코드 하나를 딱 짚어서 열리니, 코드로 바로
// 테마를 찾을 수 있게 별도 매핑을 둔다(그룹 여러 개가 동시에 펼쳐져 있는 아코디언 상태와 무관하게
// 항상 "지금 보고 있는 그 리그"의 테마가 정확히 켜져야 한다, 2026-08-29 버그 수정).
const THEME_BY_CODE = new Map(LEAGUE_GROUPS.filter((g) => g.theme).flatMap((g) => g.codes.map((code) => [code, g.theme])));

// 첫 방문엔 국내(K리그) 그룹만 펼쳐두고 나머지는 접어서 시작한다.
// themeEmblems: 테마별 워터마크에 쓸 실제 API-Football 엠블럼 URL - competitions를 받아오면
// renderList에서 채운다(그 전엔 비어있어 워터마크 없이 색/텍스처만 켜진다).
const state = {
  competitions: [],
  openCode: null,
  pollTimer: null,
  query: "",
  openGroups: new Set(["국내(K리그)"]),
  loaded: false,
  themeEmblems: new Map(),
  // 순위 시나리오 시뮬레이터(2026-11-10) 상태 - 남은 일정에 사용자가 입력해본 가상 스코어는 그 리그를
  // 다시 열 때까지만 기억한다(새로고침하면 초기화돼도 무방한 가벼운 "미리보기" 기능이라 서버 저장 안 함).
  simMode: false,
  simGuesses: new Map(),
  remainingFixtures: [],
  lastTables: [],
  lastComp: null,
  // 남은 일정(2026-11-24 요청 - "각 리그 플레이오프 대진표, 경기 일정 등") 펼침 상태 - 리그를
  // 다시 열 때까지만 기억한다.
  scheduleOpen: false,
  // K리그2 승격 플레이오프 대진표(2026-11-29) 펼침 상태 - 리그를 다시 열 때까지만 기억한다.
  playoffBracketOpen: false,
};

const el = {
  view: document.getElementById("view-leagues"),
  themeEmblem: document.getElementById("league-theme-emblem"),
  list: document.getElementById("league-list"),
  searchInput: document.getElementById("league-search-input"),
  teamResults: document.getElementById("league-team-results"),
  detailWrap: document.getElementById("league-detail-wrap"),
  detailHeader: document.getElementById("league-detail-header"),
  bracketWrap: document.getElementById("bracket-wrap"),
  standingsWrap: document.getElementById("standings-table-wrap"),
  topPlayersWrap: document.getElementById("top-players-wrap"),
  backBtn: document.getElementById("league-back-btn"),
};

// 이번 세션에 한 번 그려본 뒤로는(state.loaded) 탭을 다시 눌러도 스켈레톤으로 비우지 않고 화면에
// 남겨둔 채 조용히 새로 받아와서 갈아끼운다 - 매번 탭 전환마다 깜빡이며 로딩되는 느낌을 없앤다.
async function loadCompetitions() {
  if (!state.loaded) el.list.innerHTML = skeletonList(8);
  try {
    const data = await fetchJSON("/competitions");
    state.competitions = data.competitions || [];
    renderList(!state.loaded);
    state.loaded = true;
  } catch (err) {
    if (!state.loaded) el.list.innerHTML = `<div class="error-state">리그 목록을 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

function leagueRowHtml(c) {
  return `
    <div class="league-row" data-code="${c.code}">
      ${emblemImg(c, "league-row-emblem")}
      <span class="league-row-name">${c.name}</span>
      <span class="league-row-arrow">›</span>
    </div>
  `;
}

function renderList(animate = true) {
  const q = state.query.trim().toLowerCase();

  // 검색 중일 땐 그룹 구분 없이 매칭되는 대회만 평평한 목록으로 보여준다.
  if (q) {
    const filtered = state.competitions.filter((c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q));
    if (!filtered.length) {
      el.list.innerHTML = '<div class="empty-state">일치하는 리그가 없습니다.</div>';
      return;
    }
    el.list.innerHTML = filtered.map(leagueRowHtml).join("");
    if (animate) fadeIn(el.list);
    bindLeagueRows(el.list);
    return;
  }

  const byCode = new Map(state.competitions.map((c) => [c.code, c]));
  const grouped = LEAGUE_GROUPS.map((g) => ({
    title: g.title,
    theme: g.theme,
    items: g.codes.map((code) => byCode.get(code)).filter(Boolean),
  })).filter((g) => g.items.length);
  const groupedCodes = new Set(LEAGUE_GROUPS.flatMap((g) => g.codes));
  const others = state.competitions.filter((c) => !groupedCodes.has(c.code));
  if (others.length) grouped.push({ title: "기타", items: others });

  state.themeEmblems = new Map(grouped.filter((g) => g.theme && g.items[0]?.emblem).map((g) => [g.theme, g.items[0].emblem]));

  if (!grouped.length) {
    el.list.innerHTML = '<div class="empty-state">리그 목록을 불러오지 못했습니다.</div>';
    return;
  }

  el.list.innerHTML = grouped
    .map((g) => {
      const isOpen = state.openGroups.has(g.title);
      return `
      <div class="league-group">
        <button class="league-group-toggle ${isOpen ? "open" : ""}" data-group="${g.title}">
          <span class="league-group-toggle-name">${g.title}</span>
          <span class="league-group-count">${g.items.length}</span>
          <span class="league-group-toggle-arrow">▾</span>
        </button>
        <div class="league-group-body" data-group-body="${g.title}" style="display: ${isOpen ? "flex" : "none"};">
          ${g.items.map(leagueRowHtml).join("")}
        </div>
      </div>
    `;
    })
    .join("");

  if (animate) fadeIn(el.list);
  bindLeagueRows(el.list);
  el.list.querySelectorAll("[data-group]").forEach((btn) => {
    btn.addEventListener("click", () => toggleGroup(btn.dataset.group, btn));
  });
  syncViewTheme();
}

// 뷰 루트(#view-leagues)에 data-theme를 얹고 떼는 공용 함수 - 아코디언 목록 화면(syncViewTheme)과
// 리그 상세/순위 화면(openLeague) 둘 다 결국 여기로 모인다.
// img.src에 빈 문자열을 넣으면 "이미지 없음"이 아니라 현재 문서 자체를 이미지로 다시 요청하는
// 유명한 브라우저 버그가 있다 - 첫 방문이라 state.themeEmblems가 아직 안 채워졌을 때(예: 지난 세션
// 마지막 화면이 리그 탭이었어서 앱 시작과 동시에 이 탭으로 복원되는 경우) emblemUrl이 비어서
// 이 경로를 타면 그대로 재현된다(토스 미니앱 "먹통" 원인으로 추정, 2026-08-29). 항상 removeAttribute로만 비운다.
function applyViewTheme(themeKey, emblemUrl) {
  if (!el.view) return;
  if (themeKey) {
    el.view.dataset.theme = themeKey;
    if (el.themeEmblem) {
      if (emblemUrl) el.themeEmblem.src = emblemUrl;
      else el.themeEmblem.removeAttribute("src");
    }
  } else {
    delete el.view.dataset.theme;
    if (el.themeEmblem) el.themeEmblem.removeAttribute("src");
  }
}

// 테마가 있는 그룹(K리그/프리미어리그/...)이 펼쳐져 있는 동안 리그 탭 화면 전체에 그 테마 배경을
// 입힌다 - 여러 그룹을 동시에 펼쳐둘 수 있어서(아코디언이 하나만 열리게 강제하지 않음), 그중 가장
// 최근에 연 테마 그룹을 우선한다(2026-08-29 수정 - 예전엔 Set 순회 순서상 항상 "처음 연" 그룹이
// 이겨서, 다른 리그를 열어도 계속 첫 번째 색으로 고정되는 버그가 있었다).
function syncViewTheme() {
  const activeTitle = [...state.openGroups].reverse().find((title) => THEME_BY_TITLE.has(title));
  const themeKey = activeTitle ? THEME_BY_TITLE.get(activeTitle) : null;
  applyViewTheme(themeKey, themeKey ? state.themeEmblems.get(themeKey) : null);
}

function toggleGroup(title, btn) {
  const body = el.list.querySelector(`[data-group-body="${title}"]`);
  const isOpen = state.openGroups.has(title);
  if (isOpen) {
    state.openGroups.delete(title);
    body.style.display = "none";
    btn.classList.remove("open");
  } else {
    state.openGroups.add(title);
    body.style.display = "flex";
    btn.classList.add("open");
  }
  syncViewTheme();
}

function bindLeagueRows(container) {
  container.querySelectorAll("[data-code]").forEach((row) => {
    row.addEventListener("click", () => openLeague(row.dataset.code));
  });
}

el.searchInput.addEventListener("input", () => {
  state.query = el.searchInput.value;
  renderList();
  queueTeamSearch(state.query.trim());
});

// ---------- 리그 검색창에 팀 검색도 같이 - 국가대표팀 포함 ----------
// 리그 이름과 겹치지 않는 팀 이름(예: 손흥민 소속팀을 몰라도 "토트넘", "대한민국")을 쳐도 바로 팀
// 상세로 넘어갈 수 있게, 같은 검색창에서 팀 검색(myTeam.js의 최애팀 검색과 동일한 API)도 같이 돈다.
let teamSearchTimer = null;
let teamSearchRequestId = 0;

function queueTeamSearch(q) {
  clearTimeout(teamSearchTimer);
  if (q.length < 1) {
    teamSearchRequestId++;
    el.teamResults.innerHTML = ""; // 비어있으면 style.css의 .team-search-results:empty가 자동으로 숨긴다.
    return;
  }
  const requestId = ++teamSearchRequestId;
  teamSearchTimer = setTimeout(async () => {
    try {
      const data = await fetchJSON(`/teams/search?q=${encodeURIComponent(q)}`);
      if (requestId !== teamSearchRequestId) return;
      renderTeamResults(data.teams || []);
    } catch {
      if (requestId === teamSearchRequestId) el.teamResults.innerHTML = "";
    }
  }, 300);
}

function renderTeamResults(teams) {
  if (!teams.length) {
    el.teamResults.innerHTML = "";
    return;
  }
  el.teamResults.innerHTML = teams
    .map(
      (t) => `
    <div class="team-search-row" data-team-id="${t.id}">
      ${crestImg(t, "team-search-crest")}
      <span class="team-search-name">${t.name}</span>
      <span class="team-search-comp">${t.competitionName}</span>
    </div>
  `
    )
    .join("");
  el.teamResults.querySelectorAll("[data-team-id]").forEach((row) => {
    row.addEventListener("click", () => {
      const hint = teamHintFromElement(row);
      el.searchInput.value = "";
      state.query = "";
      el.teamResults.innerHTML = "";
      renderList();
      goToTeam(row.dataset.teamId, hint);
    });
  });
}

// 목록으로 되돌리는 동작 - 뒤로가기 버튼 클릭과 하드웨어/제스처 뒤로가기 둘 다 결국 이 함수로
// 귀결되게 해서(history.back() -> popstate -> 이 콜백) 실제 기록과 화면이 항상 일치하게 한다.
function showLeagueList() {
  el.detailWrap.style.display = "none";
  el.list.style.display = "flex";
  el.searchInput.style.display = "block";
  state.openCode = null;
  stopStandingsPoll();
  syncViewTheme(); // 상세 화면에서 켜졌던 코드 기준 테마를 목록 화면 기준(펼쳐진 그룹)으로 되돌린다.
}

// 경기 탭의 대회 헤더를 눌러 리그 순위로 바로 넘어오는 진입점 - 리그 탭을 안 거쳐도(첫 방문이라
// state.competitions가 비어있어도) 목록을 먼저 채운 뒤 곧바로 해당 리그 상세를 연다.
async function goToLeagueStandings(code) {
  if (!state.loaded) await loadCompetitions();
  openLeague(code);
}
setLeagueStandingsOpener(goToLeagueStandings);

function openLeague(code) {
  const comp = state.competitions.find((c) => c.code === code);
  // 친선경기류(FRIENDLY/INTFRIENDLY/WCQAFC 등 hideFromLeagueTab)는 /api/competitions 응답 자체에서
  // 빠져있어 순위표 개념이 없다 - 경기 탭 헤더 클릭이 goToLeagueStandings로 아무 코드나 넘길 수
  // 있으니, 못 찾으면 그냥 조용히 무시한다(TypeError로 화면을 깨뜨리지 않음).
  if (!comp) return;
  // 다른 리그로 넘어가면 이전 리그에서 찍어본 가상 스코어는 의미가 없으니 꺼둔다.
  state.simMode = false;
  state.simGuesses = new Map();
  state.scheduleOpen = false;
  // 득점왕/도움왕이 순위표 밑에 있어서(전체 20팀 표라면 한참 스크롤해야 보임) 눈에 잘 안 띈다는
  // 이유로, 헤더에 바로 그 위치로 스크롤해주는 바로가기를 추가한다(2026-09-30 사용자 요청).
  el.detailHeader.innerHTML = `${emblemImg(comp, "league-detail-emblem")}<span>${comp.name}</span><button class="top-players-jump-btn" id="top-players-jump-btn">🏆 득점왕</button>`;
  document.getElementById("top-players-jump-btn")?.addEventListener("click", () => {
    el.topPlayersWrap.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  el.list.style.display = "none";
  el.searchInput.style.display = "none";
  el.detailWrap.style.display = "block";
  state.openCode = code;
  pushSubView(showLeagueList);
  // 아코디언 상태(state.openGroups)와 무관하게, 지금 실제로 보고 있는 대회 코드 기준으로 테마를
  // 정확히 맞춘다(2026-08-29 - 예전엔 이 화면에서 테마가 아예 갱신되지 않아서, 아무 리그 순위를
  // 봐도 예전에 마지막으로 아코디언에서 열어봤던 색이 그대로 남아있는 버그가 있었다).
  applyViewTheme(THEME_BY_CODE.get(code) || null, comp.emblem);

  if (comp.hasBracket) {
    loadBracketOrStandings(code);
  } else {
    el.bracketWrap.style.display = "none";
    el.standingsWrap.style.display = "block";
    loadStandings(code);
    startStandingsPoll();
  }
  loadTopPlayers(code);
}

// 챔피언스리그 등(hasBracket: true인 대회)은 2024-25시즌 개편 이후 "리그 페이즈"(전 참가팀이 한 표에
// 들어가는 순위표) 기간엔 순위표로, 그 이후 진짜 토너먼트 단계로 넘어가면 대진표로 보여줘야 한다
// (2026-09-13 사용자 요청 - "챔스는 대진표 대신 리그페이즈 순위표로"). 순위 데이터가 있으면(리그
// 페이즈 진행 중) 표를 보여주고, 없으면(토너먼트 단계라 순위 개념 자체가 없음) 대진표로 폴백한다 -
// FA컵/코리아컵처럼 원래부터 순수 토너먼트인 대회는 순위 데이터가 애초에 없어서 자동으로 대진표로
// 가니 대회별로 따로 분기할 필요가 없다.
async function loadBracketOrStandings(code) {
  el.bracketWrap.style.display = "none";
  el.standingsWrap.style.display = "block";
  el.standingsWrap.innerHTML = skeletonList(6);
  try {
    const data = await fetchJSON(`/standings/${code}`);
    const hasTable = (data.standings || []).some((t) => t.table?.length);
    if (hasTable) {
      const comp = state.competitions.find((c) => c.code === code);
      renderTables(data.standings, false, comp);
      startStandingsPoll();
      return;
    }
  } catch {
    // 순위 조회 자체가 실패해도 대진표로 폴백한다(아래에서 처리).
  }
  el.standingsWrap.style.display = "none";
  el.bracketWrap.style.display = "block";
  loadBracket(code);
}

async function loadBracket(code) {
  el.bracketWrap.innerHTML = skeletonList(4);
  try {
    const data = await fetchJSON(`/leagues/${code}/bracket`);
    renderBracket(data.rounds || []);
  } catch (err) {
    el.bracketWrap.innerHTML = `<div class="error-state">대진표를 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

function bracketMatchCard(m) {
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  const hasScore = home !== null && home !== undefined;
  const isLive = m.status === "IN_PLAY" || m.status === "PAUSED";
  return `
    <div class="bracket-match" data-match-id="${m.id}">
      <div class="bracket-team ${hasScore && home > away ? "winner" : ""}">
        ${crestImg(m.homeTeam, "team-crest")}<span>${m.homeTeam.shortName || m.homeTeam.name}</span>
        <span class="bracket-score ${isLive ? "live" : ""}">${hasScore ? home : ""}</span>
      </div>
      <div class="bracket-team ${hasScore && away > home ? "winner" : ""}">
        ${crestImg(m.awayTeam, "team-crest")}<span>${m.awayTeam.shortName || m.awayTeam.name}</span>
        <span class="bracket-score ${isLive ? "live" : ""}">${hasScore ? away : ""}</span>
      </div>
    </div>
  `;
}

function renderBracket(rounds) {
  if (!rounds.length) {
    el.bracketWrap.innerHTML = '<div class="empty-state">대진표 정보가 없습니다.</div>';
    return;
  }

  el.bracketWrap.innerHTML = `
    <div class="bracket-scroll">
      ${rounds
        .map(
          (r) => `
        <div class="bracket-column">
          <div class="bracket-round-title">${r.round}</div>
          ${r.matches.map(bracketMatchCard).join("")}
        </div>
      `
        )
        .join("")}
    </div>
  `;

  fadeIn(el.bracketWrap);
  el.bracketWrap.querySelectorAll("[data-match-id]").forEach((cardEl) => {
    cardEl.addEventListener("click", () => loadMatchDetail(cardEl.dataset.matchId));
  });
}

// 실제 되돌리기는 pushSubView가 등록해둔 콜백(showLeagueList)이 popstate 시점에 처리한다 - 여기서
// 직접 DOM을 되돌리면 history 기록과 어긋나서 다음 뒤로가기 때 엉뚱한 곳으로 갈 수 있다.
el.backBtn.addEventListener("click", () => history.back());

function startStandingsPoll() {
  stopStandingsPoll();
  state.pollTimer = setInterval(() => {
    if (!state.openCode) return;
    if (document.visibilityState !== "visible") return;
    if (!document.getElementById("view-leagues")?.classList.contains("active")) return;
    loadStandings(state.openCode, { silent: true });
  }, 20000);
}

function stopStandingsPoll() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
}

async function loadStandings(code, opts = {}) {
  if (!opts.silent) el.standingsWrap.innerHTML = skeletonList(6);
  try {
    const data = await fetchJSON(`/standings/${code}`);
    const comp = state.competitions.find((c) => c.code === code);
    state.remainingFixtures = data.remainingFixtures || [];
    renderTables(data.standings || [], opts.silent, comp);
  } catch (err) {
    if (!opts.silent) el.standingsWrap.innerHTML = `<div class="error-state">순위 정보를 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

// 2026시즌 기준(K리그 하나로 승강제 개편안) 요약 - 리그마다 규정이 달라 표 위에 한 줄로 간단히
// 알려준다. 정확한 세부 조건(라이선스 보유 여부 등)은 생략하고 사용자가 궁금해할 핵심만 담는다.
const PROMOTION_RULE_NOTE = {
  KL2: "⬆ 1~2위 자동 승격, 3~6위는 승격 플레이오프로 K리그1 진출을 다퉈요.",
  K3: "⬆ 우승팀이 K리그2 클럽 라이선스를 보유하면 K리그2 최하위팀과 승강전을 치러요.",
  K4: "⬆ 우승 시 자동 승격, 2위는 K3리그 최하위팀과 승격 플레이오프를 치러요.",
};

// 2026 K리그2 승격 플레이오프 대진표(2026-11-29 요청) - API-Football가 이 대회의 정규리그 순위만
// 내려주고 플레이오프 경기는 fixture로 아직 안 잡아줘서(확인 완료, 2026-11-29) 다른 대회처럼
// hasBracket 파이프라인(routes/leagueBracket.js)에 태울 수가 없다. 1년에 한 번, 며칠만 쓰는
// 정적인 대진이라 확정된 실제 대진(최종 순위 기준 3위 서울이랜드FC-6위 부산아이파크,
// 4위 대구FC-5위 화성FC, 준PO 12/2 19시 / 결승 12/5 16시30분, 기사 교차 확인)을 그대로 손으로
// 넣어둔다 - 결승 진출팀이 가려지면 이 객체만 갱신하면 된다. 팀 id/크레스트는 standings API 응답과
// 동일하게 맞췄다.
const KL2_PLAYOFF_2026 = {
  semifinalRound: "준PO · 12월 2일(화) 19:00",
  finalRound: "PO(결승) · 12월 5일(금) 16:30",
  semifinals: [
    {
      home: { id: "2749", name: "서울이랜드FC", shortName: "서울이랜드FC", crest: "https://media.api-sports.io/football/teams/2749.png" },
      away: { id: "2752", name: "부산아이파크", shortName: "부산아이파크", crest: "https://media.api-sports.io/football/teams/2752.png" },
    },
    {
      home: { id: "2747", name: "대구FC", shortName: "대구FC", crest: "https://media.api-sports.io/football/teams/2747.png" },
      away: { id: "7087", name: "화성FC", shortName: "화성FC", crest: "/img/emblems/화성.png" },
    },
  ],
};

function kl2PlayoffMatchHtml(home, away) {
  return `
    <div class="bracket-match static">
      <div class="bracket-team">${crestImg(home, "team-crest")}<span>${home.shortName || home.name}</span></div>
      <div class="bracket-team">${crestImg(away, "team-crest")}<span>${away.shortName || away.name}</span></div>
    </div>
  `;
}

function kl2PlayoffBracketHtml() {
  const data = KL2_PLAYOFF_2026;
  return `
    <div class="bracket-scroll">
      <div class="bracket-column">
        <div class="bracket-round-title">${data.semifinalRound}</div>
        ${data.semifinals.map((m) => kl2PlayoffMatchHtml(m.home, m.away)).join("")}
      </div>
      <div class="bracket-column">
        <div class="bracket-round-title">${data.finalRound}</div>
        ${kl2PlayoffMatchHtml({ name: "준PO 승자" }, { name: "준PO 승자" })}
      </div>
    </div>
    <div class="promotion-rule-note">승자가 K리그1로 승격해요. 패자는 K리그1 12위 팀과 승강 플레이오프를 치러요.</div>
  `;
}

// 리그 하나를 고르면 소속 팀 중 원하는 팀만 골라 알림을 켤 수 있다(2026-11-24 요청 - "알림을...그
// 리그나 대회 탭 클릭하면 알림 설정할 수 있게해줘 모든 팀이 아니고" - 처음엔 리그 전체를 한 번에
// 구독시켰는데, 전부가 아니라 고를 수 있어야 한다는 피드백을 받아 선택형 모달로 바꿨다). "나의 팀"
// 즐겨찾기(최대 2개, 집관인증 등 포함)와는 별개로 notifyTeams.js에 쌓는다. 순위표에 실제로 나온
// 팀만 대상이라 토너먼트 단계뿐인 대회(순위표 자체가 없음)에선 이 버튼이 아예 안 뜬다.
function teamsFromTables(tables) {
  const seen = new Map();
  for (const group of tables || []) {
    for (const row of group.table || []) {
      if (row.team?.id != null) seen.set(row.team.id, row.team);
    }
  }
  return [...seen.values()];
}

function bulkNotifyBtnHtml(tables) {
  if (!teamsFromTables(tables).length) return "";
  return `<button type="button" class="sim-toggle-btn league-bulk-notify-btn" id="league-bulk-notify-btn">🔔 알림 설정</button>`;
}

// 리그 전체 로스터(18~20팀)를 다 띄우면 오늘 경기도 없는 팀까지 고르게 되니 번거롭다는 피드백
// (2026-11-27 - "리그를 누르면 그날 그 리그 경기를 선택하게 해야지 팀을 다 선택하게 하면 어떻게",
// 이어서 "팀말고 경기만 보여줘") - 전체 순위표 대신 오늘 이 대회에서 실제로 열리는 경기 목록
// 자체를 picker에 넘긴다(팀으로 쪼개지 않음 - 경기 탭 대회 헤더와 동일한 방식).
async function matchesPlayingToday(code) {
  try {
    const todayStr = toISODate(dateWithOffset(0));
    const data = await fetchJSON(`/matches?date=${todayStr}`);
    return (data.matches || []).filter((m) => m.competition.code === code);
  } catch {
    return [];
  }
}

// 남은 일정 - 라운드(매치데이)별로 묶어서 보여준다. API-Football이 주는 라운드 이름(matchday)을
// 그대로 소제목으로 쓰는데, K리그 승강 플레이오프/파이널 라운드처럼 "Regular Season"이 아닌 특수
// 라운드도 API가 이름 붙인 그대로 자연스럽게 제 소제목으로 묶여 나온다 - 없는 대진표 구조를 따로
// 지어내지 않고, 이미 있는 일정 데이터를 라운드별로 정리해서 보여주는 것만으로 "플레이오프
// 대진표/일정이 안 보인다"는 요청(2026-11-24)을 충족한다.
function roundLabel(matchday) {
  if (!matchday) return "일정";
  const m = /Regular Season\s*-\s*(\d+)/i.exec(matchday);
  return m ? `${m[1]}라운드` : matchday;
}

function renderFixturesList(fixtures) {
  if (!fixtures.length) return '<div class="empty-state">남은 일정이 없습니다.</div>';
  const groups = new Map();
  for (const fx of fixtures) {
    const label = roundLabel(fx.matchday);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(fx);
  }
  return `
    <div class="league-fixtures-list">
      ${[...groups.entries()]
        .map(
          ([label, rows]) => `
        <div class="league-fixtures-round">
          <div class="league-fixtures-round-title">${label}</div>
          ${rows
            .map(
              (fx) => `
            <div class="league-fixture-row" data-match-id="${fx.id}">
              <span class="league-fixture-date">${formatMatchDateTime(fx.utcDate)}</span>
              <span class="league-fixture-team">${crestImg(fx.homeTeam, "team-crest")}${fx.homeTeam.shortName || fx.homeTeam.name}</span>
              <span class="league-fixture-vs">vs</span>
              <span class="league-fixture-team">${crestImg(fx.awayTeam, "team-crest")}${fx.awayTeam.shortName || fx.awayTeam.name}</span>
            </div>
          `
            )
            .join("")}
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

// 표 자체(그룹 나누기, 행 렌더링)는 format.js의 standingsTablesHtml 공용 함수가 만들어준다(경기 상세의
// "순위" 탭과 공유, 2026-09-14) - 여기서는 이 화면 전용인 승강 규정 안내와 DOM 반영/이벤트만 처리한다.
function renderTables(tables, silent, comp) {
  state.lastTables = tables;
  state.lastComp = comp;

  const tablesHtml = standingsTablesHtml(tables, comp);
  if (!tablesHtml) {
    el.standingsWrap.innerHTML = '<div class="empty-state">순위 정보가 없습니다.</div>';
    return;
  }

  const ruleNote = PROMOTION_RULE_NOTE[comp?.code];
  const simToggleHtml = state.remainingFixtures.length
    ? `<button type="button" class="sim-toggle-btn" id="sim-toggle-btn">🎮 ${state.simMode ? "시뮬레이터 끄기" : "순위 시뮬레이터"}</button>`
    : "";
  // 플레이오프/파이널 라운드를 포함한 남은 일정(2026-11-24 요청) - renderFixturesList 참고.
  const scheduleToggleHtml = state.remainingFixtures.length
    ? `<button type="button" class="sim-toggle-btn" id="schedule-toggle-btn">📅 ${state.scheduleOpen ? "일정 접기" : "남은 일정"}</button>`
    : "";
  // 2026 K리그2 승격 플레이오프 대진표 버튼(2026-11-29 요청) - KL2_PLAYOFF_2026 참고. 남은 일정과
  // 달리 API-Football 데이터가 아니라 손으로 넣은 정적 대진이라 remainingFixtures와 무관하게 뜬다.
  const playoffBracketToggleHtml =
    comp?.code === "KL2"
      ? `<button type="button" class="sim-toggle-btn" id="playoff-bracket-toggle-btn">🏆 ${state.playoffBracketOpen ? "대진표 접기" : "승격 PO 대진표"}</button>`
      : "";

  el.standingsWrap.innerHTML =
    `<div class="league-action-row">${bulkNotifyBtnHtml(tables)}${simToggleHtml}${scheduleToggleHtml}${playoffBracketToggleHtml}</div>` +
    (ruleNote ? `<div class="promotion-rule-note">${ruleNote}</div>` : "") +
    (state.playoffBracketOpen ? `<div class="league-schedule-section">${kl2PlayoffBracketHtml()}</div>` : "") +
    (state.simMode ? renderSimulatorPanel(state.remainingFixtures) + `<div id="sim-tables-output"></div>` : tablesHtml) +
    (state.scheduleOpen ? `<div class="league-schedule-section">${renderFixturesList(state.remainingFixtures)}</div>` : "");

  if (!silent) fadeIn(el.standingsWrap);

  document.getElementById("sim-toggle-btn")?.addEventListener("click", () => {
    state.simMode = !state.simMode;
    renderTables(state.lastTables, true, state.lastComp);
  });

  document.getElementById("schedule-toggle-btn")?.addEventListener("click", () => {
    state.scheduleOpen = !state.scheduleOpen;
    renderTables(state.lastTables, true, state.lastComp);
  });

  document.getElementById("playoff-bracket-toggle-btn")?.addEventListener("click", () => {
    state.playoffBracketOpen = !state.playoffBracketOpen;
    renderTables(state.lastTables, true, state.lastComp);
  });

  document.getElementById("league-bulk-notify-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "불러오는 중...";
    const matches = await matchesPlayingToday(state.openCode);
    btn.disabled = false;
    btn.textContent = prevText;
    openNotifyMatchesPicker(state.lastComp?.name || "이 리그", matches);
  });

  el.standingsWrap.querySelectorAll(".league-fixture-row").forEach((row) => {
    row.addEventListener("click", () => loadMatchDetail(row.dataset.matchId));
  });

  if (state.simMode) {
    wireSimulatorPanel();
    recomputeSimulatedTables();
  } else {
    wireStandingsTeamClicks(el.standingsWrap);
  }
}

function wireStandingsTeamClicks(root) {
  root.querySelectorAll("[data-team-id]").forEach((cell) => {
    cell.addEventListener("click", () => goToTeam(cell.dataset.teamId, teamHintFromElement(cell)));
  });
}

// ---------- 순위 시나리오 시뮬레이터 (2026-11-10) ----------
// 남은 경기에 사용자가 가상 스코어를 입력하면, 서버 왕복 없이 브라우저 안에서만 순위표를 재계산해
// 보여준다. API 호출이 늘지 않는 "공짜" 기능이라 부담 없이 자주 써볼 수 있다.

function simFixtureRowHtml(fx) {
  const guess = state.simGuesses.get(fx.id) || {};
  return `
    <div class="sim-fixture-row" data-fixture-id="${fx.id}">
      <div class="sim-fixture-team">${crestImg(fx.homeTeam, "team-crest")}<span>${fx.homeTeam.shortName || fx.homeTeam.name}</span></div>
      <input type="number" min="0" max="20" inputmode="numeric" class="sim-score-input" data-side="home" value="${guess.home ?? ""}" placeholder="-" />
      <span class="sim-score-sep">:</span>
      <input type="number" min="0" max="20" inputmode="numeric" class="sim-score-input" data-side="away" value="${guess.away ?? ""}" placeholder="-" />
      <div class="sim-fixture-team away">${crestImg(fx.awayTeam, "team-crest")}<span>${fx.awayTeam.shortName || fx.awayTeam.name}</span></div>
    </div>
  `;
}

function renderSimulatorPanel(fixtures) {
  if (!fixtures.length) return '<div class="empty-state">남은 일정이 없습니다.</div>';
  const byMatchday = new Map();
  for (const fx of fixtures) {
    const key = fx.matchday || "일정";
    if (!byMatchday.has(key)) byMatchday.set(key, []);
    byMatchday.get(key).push(fx);
  }
  return `
    <div class="sim-panel" id="sim-panel">
      <div class="sim-panel-header">
        <span>남은 경기 결과를 입력해서 최종 순위를 미리 확인해보세요.</span>
        <button type="button" class="sim-reset-btn" id="sim-reset-btn">초기화</button>
      </div>
      ${[...byMatchday.entries()].map(([md, fxs]) => `<div class="sim-matchday-title">${md}</div>${fxs.map(simFixtureRowHtml).join("")}`).join("")}
    </div>
  `;
}

function wireSimulatorPanel() {
  const panel = document.getElementById("sim-panel");
  if (!panel) return;
  panel.addEventListener("input", (e) => {
    const input = e.target;
    if (!input.matches(".sim-score-input")) return;
    const row = input.closest("[data-fixture-id]");
    const fixtureId = row.dataset.fixtureId;
    const guess = state.simGuesses.get(fixtureId) || {};
    guess[input.dataset.side] = input.value;
    if (guess.home === "" && guess.away === "") state.simGuesses.delete(fixtureId);
    else state.simGuesses.set(fixtureId, guess);
    recomputeSimulatedTables();
  });
  document.getElementById("sim-reset-btn")?.addEventListener("click", () => {
    state.simGuesses = new Map();
    renderTables(state.lastTables, true, state.lastComp);
  });
}

// 실제 순위표(state.lastTables)를 복제해서 그 위에 가상 스코어만큼의 승/무/패/득실/승점을 더한 뒤
// 다시 정렬한다 - 동률 처리는 승점->득실->득점순(공식 세부 타이브레이커, 예: 상대전적까지는 반영 안
// 되는 근사치)으로, 이미 리그 탭 다른 곳에서도 쓰는 수준의 근사라 추가 설명 없이도 자연스럽다.
function simulateStandings(baseTables, fixtures, guesses) {
  const groups = (baseTables || []).map((g) => ({ ...g, table: (g.table || []).map((row) => ({ ...row, team: { ...row.team } })) }));
  const rowByTeamId = new Map();
  for (const g of groups) for (const row of g.table) rowByTeamId.set(String(row.team.id), row);

  for (const fx of fixtures) {
    const guess = guesses.get(fx.id);
    if (!guess) continue;
    const h = Number(guess.home);
    const a = Number(guess.away);
    if (!Number.isFinite(h) || !Number.isFinite(a) || h < 0 || a < 0) continue;
    const homeRow = rowByTeamId.get(String(fx.homeTeam.id));
    const awayRow = rowByTeamId.get(String(fx.awayTeam.id));
    if (!homeRow || !awayRow) continue;
    homeRow.playedGames++;
    awayRow.playedGames++;
    homeRow.goalsFor += h;
    homeRow.goalsAgainst += a;
    awayRow.goalsFor += a;
    awayRow.goalsAgainst += h;
    if (h > a) {
      homeRow.won++;
      homeRow.points += 3;
      awayRow.lost++;
    } else if (a > h) {
      awayRow.won++;
      awayRow.points += 3;
      homeRow.lost++;
    } else {
      homeRow.draw++;
      awayRow.draw++;
      homeRow.points++;
      awayRow.points++;
    }
    homeRow.goalDifference = homeRow.goalsFor - homeRow.goalsAgainst;
    awayRow.goalDifference = awayRow.goalsFor - awayRow.goalsAgainst;
    homeRow.live = false;
    awayRow.live = false;
  }

  for (const g of groups) {
    g.table.sort((x, y) => y.points - x.points || y.goalDifference - x.goalDifference || y.goalsFor - x.goalsFor);
    g.table.forEach((row, i) => (row.position = i + 1));
  }
  return groups;
}

function recomputeSimulatedTables() {
  const output = document.getElementById("sim-tables-output");
  if (!output) return;
  const simulated = simulateStandings(state.lastTables, state.remainingFixtures, state.simGuesses);
  output.innerHTML = standingsTablesHtml(simulated, state.lastComp) || '<div class="empty-state">순위 정보가 없습니다.</div>';
  wireStandingsTeamClicks(output);
}

async function loadTopPlayers(code) {
  el.topPlayersWrap.innerHTML = '<div class="loading">선수 순위를 불러오는 중...</div>';
  try {
    const data = await fetchJSON(`/leagues/${code}/top-players`);
    renderTopPlayers(data);
  } catch {
    // 무료 시즌 밖 대회 등 데이터가 없을 수 있음 -> 조용히 비워둔다
    el.topPlayersWrap.innerHTML = "";
  }
}

function topPlayerRow(p) {
  return `
    <div class="top-player-row" ${p.id ? `data-player-id="${p.id}"` : ""}>
      ${playerAvatarImg({ ...p, photo: p.photo }, p.team || p.name, "top-player-photo")}
      <div class="top-player-info">
        <div class="top-player-name">${p.name}</div>
        <div class="top-player-team">
          ${p.teamCrest ? `<img class="team-crest-tiny" src="${p.teamCrest}" alt="" />` : ""}${p.team || ""}
        </div>
      </div>
      <div class="top-player-value">${p.value}</div>
    </div>
  `;
}

function renderTopPlayers(data) {
  const scorers = data.topScorers || [];
  const assists = data.topAssists || [];

  if (!scorers.length && !assists.length) {
    el.topPlayersWrap.innerHTML = "";
    return;
  }

  el.topPlayersWrap.innerHTML = `
    <div class="team-section">
      <h3 class="team-section-title">득점왕</h3>
      ${scorers.length ? scorers.map(topPlayerRow).join("") : '<div class="empty-state">득점왕 정보가 없습니다.</div>'}
    </div>
    <div class="team-section">
      <h3 class="team-section-title">도움왕</h3>
      ${assists.length ? assists.map(topPlayerRow).join("") : '<div class="empty-state">도움왕 정보가 없습니다.</div>'}
    </div>
  `;

  el.topPlayersWrap.querySelectorAll("[data-player-id]").forEach((row) => {
    row.addEventListener("click", () => goToPlayer(row.dataset.playerId, playerHintFromElement(row)));
  });
}

// 다른 탭으로 옮겼다가 돌아오면 항상 목록부터 보여준다 - 탭을 벗어날 때 router.js의 backStack이
// 초기화되면서 리그 상세로 돌아가는 뒤로가기 경로가 끊기는데, 상세 화면 자체(el.detailWrap)는
// DOM에 그대로 남아있어서 "리그 목록" 버튼을 눌러도 히스토리가 어긋나 엉뚱한 탭으로 튀는 버그가
// 있었다(사용자 제보, 2026-08-08). 탭 재진입 시점에 항상 목록으로 리셋해두면 이 어긋남 자체가 안 생긴다.
onTabChange("leagues", () => {
  showLeagueList();
  if (!state.competitions.length) loadCompetitions();
});
