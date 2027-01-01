import { fetchJSON, API } from "../api.js";
import { pushDetail, onTabChange, openLeagueStandings } from "../router.js";
import {
  STATUS_KO,
  LIVE_STATUSES,
  crestImg,
  emblemImg,
  formatKickoff,
  formatMatchDateTime,
  liveMinuteLabel,
  dateWithOffset,
  toISODate,
  formatDateLabel,
  KST_TIME_ZONE,
  fadeIn,
  skeletonList,
  playerAvatarImg,
  teamHintFromElement,
  playerHintFromElement,
  standingsTablesHtml,
  escapeHtml,
} from "../format.js";
import { goToTeam } from "./teamDetail.js";
import { goToPlayer } from "./playerDetail.js";
import { isWatched, toggleWatch } from "../watchlist.js";
import { setMatchWatch, explainWatchFailure } from "../push.js";
import { isFavorite, toggleFavorite } from "../favorites.js";
import { saveViewState } from "../viewState.js";
import { getTheme } from "../theme.js";
import { isLoggedIn, authFetch, getToken } from "../auth.js";
import { trackEvent } from "../analytics.js";
import { openNotifyMatchesPicker } from "../notifyTeamsPicker.js";
import { FORMATIONS, assignFormation, recompute, DEFAULT_SLIDERS } from "../lineupPredictionSim.js";
import { extractCrestColor } from "../teamColorTheme.js";

const state = {
  dayOffset: 0,
  pollTimer: null,
  // 이번 세션에서 이미 한 번 그려본 날짜는 탭을 오가거나 다시 새로고침해도 스켈레톤으로 안 비우고
  // 화면에 남겨둔 채 조용히 갱신한다 - 매번 탭 전환마다 깜빡이며 다시 로딩되는 느낌을 없앤다.
  loadedOffsets: new Set(),
  // 경기 상세는 목록 캐시로 먼저 한 번(라인업/스탯 없음) 그리고, 전체 조회가 끝나면 다시 그린다 -
  // 같은 경기를 다시 그릴 때는 그 사이 사용자가 눌러둔 탭(라인업 등)을 유지해야 한다(renderMatchDetail 참고).
  detailMatchId: null,
  // /api/matches는 live=all로 전세계 라이브 경기를 다 캐시에 합쳐서(pollLiveMatches.js) 코드에 없는
  // 변방 리그(해외 하부/유스 리그 등)까지 그대로 섞여 나온다 - 목록이 그 리그 수만큼 늘어나 원하는
  // 경기를 찾기 힘들다는 제보(2026-08-22)로, 기본은 아는 리그(=/competitions에 등록된 대회)만 보여주고
  // 나머지는 "다른 리그 보기"에서 사용자가 직접 고른 것만 추가로 보여준다. 마지막으로 받은 원본
  // matches를 들고 있어야 리그 선택이 바뀔 때 새로고침 없이 바로 다시 그릴 수 있다.
  lastMatches: null,
  extraLeagueCodes: loadExtraLeagueCodes(),
  pickerOpen: false,
  // "league"(기본, 대회별로 묶어서) 또는 "time"(리그 구분 없이 시간순 - 2026-08-29 사용자 요청,
  // "지금 무슨 경기들이 있나" 한눈에 보고 싶을 때용). 새로고침하면 기본값으로 돌아간다(세션 한정).
  sortMode: "league",
};

const el = {
  matchesList: document.getElementById("matches-list"),
  dateLabel: document.getElementById("current-date-label"),
  prevDay: document.getElementById("prev-day"),
  nextDay: document.getElementById("next-day"),
  refreshBtn: document.getElementById("refresh-btn"),
  datePickerBtn: document.getElementById("date-picker-btn"),
  timeSortBtn: document.getElementById("time-sort-btn"),
  detailContent: document.getElementById("match-detail-content"),
  detailView: document.getElementById("view-detail"),
  themeEmblem: document.getElementById("match-theme-emblem"),
  scoreTicker: document.getElementById("score-ticker"),
};

const EXTRA_LEAGUES_KEY = "pitchpro.extraLeagues";

function loadExtraLeagueCodes() {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXTRA_LEAGUES_KEY) || "[]"));
  } catch {
    return new Set();
  }
}

function saveExtraLeagueCodes() {
  try {
    localStorage.setItem(EXTRA_LEAGUES_KEY, JSON.stringify([...state.extraLeagueCodes]));
  } catch {
    // 저장 실패해도(용량 초과 등) 이번 세션 안에서 선택 자체는 정상 동작하니 조용히 무시.
  }
}

// /competitions는 config.js에 등록된(=이름 있는) 대회만 돌려준다. 이 목록에 없는 코드는 전부
// live=all이 섞어온 변방 리그로 보고 기본 목록에서 뺀다. 탭 진입마다 새로 부를 필요 없어 한 번만
// 받아서 모듈 레벨에 캐싱한다.
// renderMatches는 여러 곳(최초 로드/자동 갱신/리그 선택 토글)에서 동기적으로 다시 불릴 수 있어서
// async로 만들지 않고, 최초 한 번만 fetch를 기다린 뒤(loadMatches에서 await) 이 변수를 읽게 한다.
// null이면 "아직 못 받음 또는 실패" -> 필터링 없이 예전처럼 전부 보여준다(fail-open).
let curatedCodes = null;
let curatedCodesPromise = null;
// 여기서 await하지 않고 백그라운드로만 쏜다 - 이 요청이 (reject가 아니라) 응답 자체를 못 받고
// 멈추는 상황이면, loadMatches에서 Promise.all로 묶어 기다릴 경우 경기 목록 자체가 영원히
// "불러오는 중"에서 멈춰버린다(토스 앱 내 webview에서 실제로 발생, 2026-08-25). curatedCodes가
// 늦게 채워져도 필터링이 fail-open(null이면 전부 표시)이라 문제없고, 다 받아온 뒤엔 이미 그려둔
// 목록을 한 번 더 다시 그려서 필터를 뒤늦게라도 적용한다.
function ensureCuratedCodes() {
  if (!curatedCodesPromise) {
    curatedCodesPromise = fetchJSON("/competitions")
      .then((data) => {
        curatedCodes = new Set((data.competitions || []).map((c) => c.code));
        if (state.lastMatches) renderMatches(state.lastMatches);
      })
      .catch(() => {}); // 실패하면 curatedCodes는 null로 남아 필터링을 건너뛴다.
  }
  return curatedCodesPromise;
}

export function setDayOffset(offset) {
  state.dayOffset = offset;
}

// 새로고침 버튼/자동 새로고침(30초)/날짜 이동이 겹치면 먼저 보낸 요청이 나중에 응답이 와서(네트워크
// 지연 등으로 순서가 뒤바뀌면) 이미 다른 날짜로 넘어간 화면을 예전 날짜 데이터로 덮어써버리는 "잔상"
// 문제가 있었다(2026-11-12 제보). 매 호출마다 번호를 매겨서, 응답이 왔을 때 그사이 더 최신 호출이
// 시작됐으면(번호가 바뀌었으면) 이 응답은 버리고 화면을 안 건드린다.
let matchesRequestId = 0;

// 2026 K리그2 승격 플레이오프 준PO(2026-11-29 요청 - "12월 2일 경기에 넣어줘") - API-Football가 이
// 대회의 플레이오프 경기는 fixture로 아직 안 잡아줘서(leagues.js의 KL2_PLAYOFF_2026 대진표 패널과
// 같은 이유로 확인됨) 보통은 경기 목록에 자동으로 안 뜬다. 12/2 날짜 조회에만 실제 경기와 똑같은
// 모양으로 손수 끼워 넣어서, 평소 쓰는 경기 카드(크레스트/킥오프 시각/알림 벨)를 그대로 재사용한다 -
// 팀 id도 실제 구단 id라 즐겨찾기/알림 기능과도 자연스럽게 맞물린다. 결승(12/5, 팀 미정)은 날짜가
// 와도 상대가 정해지기 전까진 넣지 않는다.
const KL2_PLAYOFF_SEMI_DATE_ISO = "2026-12-02";
const KL2_PLAYOFF_FINAL_DATE_ISO = "2026-12-05";
const KL2_SEMI_COMPETITION = { code: "KL2", name: "K리그2 준PO", emblem: "https://media.api-sports.io/football/leagues/293.png" };
const KL2_FINAL_COMPETITION = { code: "KL2", name: "K리그2 PO(결승)", emblem: "https://media.api-sports.io/football/leagues/293.png" };
// 단판 승부 규정(2026-11-29 요청 - "경기 누르면 경기 규칙 팝업으로") - 이 경기들은 실제 경기 데이터가
// 없어서(라인업/통계 등) 보통 경기처럼 상세 화면을 열면 텅 비어 보인다. 그 대신 눌렀을 때 규정을
// 설명하는 팝업을 띄운다(openKl2PlayoffRulePopup).
const KL2_PLAYOFF_RULE_LINES_SEMI = [
  "단판 승부(연장전·승부차기 없음)로 치러져요.",
  "무승부면 정규리그 상위 순위 팀이 승리해요.",
  "승자는 12월 5일(금) 16:30 결승(PO)에서 맞붙어요.",
];
const KL2_PLAYOFF_RULE_LINES_FINAL = [
  "단판 승부(연장전·승부차기 없음)로 치러지며, 정규리그 상위 순위 팀의 홈구장에서 열려요.",
  "무승부면 정규리그 상위 순위 팀이 승리해요.",
  "승자는 K리그1로 승격하고, 패자는 K리그1 12위 팀과 홈·원정 승강 플레이오프를 치러요.",
];

function kl2PlayoffVirtualMatch(id, utcDate, competition, matchday, ruleLines, home, away) {
  return {
    id,
    utcDate,
    status: "SCHEDULED",
    matchday,
    competition,
    homeTeam: home,
    awayTeam: away,
    score: { fullTime: { home: null, away: null } },
    elapsed: null,
    extraElapsed: null,
    kl2PlayoffRuleLines: ruleLines,
  };
}
// 준PO는 정규리그 최종 순위 3위(홈) vs 6위(원정), 4위(홈) vs 5위(원정) - 홈팀을 앞에 둬서 순위대로
// 보이게 한다(사용자 요청 - "순위대로").
const KL2_PLAYOFF_SEMIFINAL_MATCHES = [
  kl2PlayoffVirtualMatch(
    "kl2po2026-semi-1",
    "2026-12-02T10:00:00Z", // KST 19:00
    KL2_SEMI_COMPETITION,
    "준PO 1경기",
    KL2_PLAYOFF_RULE_LINES_SEMI,
    { id: "2749", name: "서울이랜드FC", shortName: "서울이랜드FC", crest: "https://media.api-sports.io/football/teams/2749.png" },
    { id: "2752", name: "부산아이파크", shortName: "부산아이파크", crest: "https://media.api-sports.io/football/teams/2752.png" }
  ),
  kl2PlayoffVirtualMatch(
    "kl2po2026-semi-2",
    "2026-12-02T10:00:00Z", // KST 19:00
    KL2_SEMI_COMPETITION,
    "준PO 2경기",
    KL2_PLAYOFF_RULE_LINES_SEMI,
    { id: "2747", name: "대구FC", shortName: "대구FC", crest: "https://media.api-sports.io/football/teams/2747.png" },
    { id: "7087", name: "화성FC", shortName: "화성FC", crest: "/img/emblems/화성.png" }
  ),
];
// 결승 상대는 12/2 준PO 결과가 나와야 정해지니, 그때까지는 "준PO N경기 승자" 자리표시자로 둔다
// (팀 id가 없어서 즐겨찾기/알림과는 안 엮이지만, 그 전까진 실제 팀이 아니니 당연하다). 실제 진출팀이
// 정해지면 이 객체를 실제 팀 정보로 바꿔주면 된다.
const KL2_PLAYOFF_FINAL_MATCH = kl2PlayoffVirtualMatch(
  "kl2po2026-final",
  "2026-12-05T07:30:00Z", // KST 16:30
  KL2_FINAL_COMPETITION,
  "PO(결승)",
  KL2_PLAYOFF_RULE_LINES_FINAL,
  { id: "kl2po2026-slot-1", name: "준PO 1경기 승자", shortName: "준PO1 승자" },
  { id: "kl2po2026-slot-2", name: "준PO 2경기 승자", shortName: "준PO2 승자" }
);

function openKl2PlayoffRulePopup(m) {
  const wrap = document.createElement("div");
  wrap.className = "points-info-modal";
  wrap.innerHTML = `
    <div class="points-info-backdrop"></div>
    <div class="points-info-card">
      <div class="points-info-header"><h3>🏆 ${escapeHtml(m.matchday || "K리그2 승격 플레이오프")}</h3></div>
      <p class="notify-picker-hint">${escapeHtml(m.homeTeam.shortName || m.homeTeam.name)} vs ${escapeHtml(
    m.awayTeam.shortName || m.awayTeam.name
  )} · ${escapeHtml(formatMatchDateTime(m.utcDate))}</p>
      <ul class="kl2-playoff-rule-list">
        ${(m.kl2PlayoffRuleLines || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}
      </ul>
      <button type="button" class="career-start-btn" id="kl2-rule-popup-close">닫기</button>
    </div>
  `;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.querySelector(".points-info-backdrop").addEventListener("click", close);
  wrap.querySelector("#kl2-rule-popup-close").addEventListener("click", close);
}

export async function loadMatches(opts = {}) {
  const requestId = ++matchesRequestId;
  el.dateLabel.textContent = formatDateLabel(state.dayOffset);
  if (!opts.silent) saveViewState({ view: "matches", dayOffset: state.dayOffset });
  // 이 날짜를 이번 세션에 이미 한 번 그려봤으면(탭을 오가거나 재방문), 화면에 남겨둔 채 뒤에서
  // 조용히 새로 받아와서 갈아끼운다 - 매번 스켈레톤으로 비웠다 채우면 재방문할 때마다 로딩이 도는
  // 것처럼 느껴진다.
  const alreadyLoaded = state.loadedOffsets.has(state.dayOffset);
  if (!opts.silent && !alreadyLoaded) el.matchesList.innerHTML = skeletonList(5);
  ensureKLeagueRankMap(); // 백그라운드로 미리 채워둠(주요경기 우선순위 계산용) - 못 채워도 기존 정렬로 조용히 대체됨
  ensureCuratedCodes(); // 백그라운드 - 아래 fetch를 기다리게 하지 않는다(이유는 함수 선언부 주석 참고)
  try {
    const iso = toISODate(dateWithOffset(state.dayOffset));
    const data = await fetchJSON(`/matches?date=${iso}`);
    if (requestId !== matchesRequestId) return; // 더 최신 요청이 이미 시작됨 - 이 응답은 버린다
    const matches = data.matches || [];
    if (iso === KL2_PLAYOFF_SEMI_DATE_ISO) matches.push(...KL2_PLAYOFF_SEMIFINAL_MATCHES);
    if (iso === KL2_PLAYOFF_FINAL_DATE_ISO) matches.push(KL2_PLAYOFF_FINAL_MATCH);
    state.lastMatches = matches;
    renderMatches(matches);
    renderScoreTicker(matches, iso);
    state.loadedOffsets.add(state.dayOffset);
    if (!opts.silent && !alreadyLoaded) fadeIn(el.matchesList);
    startAutoRefresh();

    // "오늘" 화면일 때만 내일 경기도 미리 받아와 상단 주요경기 캐러셀 풀을 넓힌다(2026-12-20 요청 -
    // "그날, 그다음날 진짜 주요 경기... 4~5경기 골라서"). 과거/미래 날짜를 직접 넘겨보는 중엔 그
    // 날짜 경기만으로 캐러셀을 구성한다(이미 renderMatches 안에서 처리됨) - 굳이 또 다른 날짜를
    // 끌어올 필요가 없다. 실패해도 오늘 경기만으로 이미 캐러셀이 떠 있으니 조용히 무시한다.
    if (state.dayOffset === 0) {
      const tomorrowIso = toISODate(dateWithOffset(1));
      fetchJSON(`/matches?date=${tomorrowIso}`)
        .then((tomorrowData) => {
          if (requestId !== matchesRequestId) return;
          updateFeaturedCarouselPool(matches, tomorrowData.matches || []);
        })
        .catch(() => {});
    }
  } catch (err) {
    if (requestId !== matchesRequestId) return;
    if (!opts.silent && !alreadyLoaded) el.matchesList.innerHTML = `<div class="error-state">경기 정보를 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

// 경기 탭 하단 골/결과 소식 배너(2026-11-28 요청 - "리그별 주요 뉴스나 골 소식을 경기일정 하단에
// 배너로"). 각 경기 객체에 이미 실려오는 m.competition(code/name/emblem)을 그대로 써서 어느 대회
// 소속인지 엠블럼으로 보여준다(2026-11-29 요청 - "각 리그에 맞는 엠블럼 넣어서 구분").
//
// 처음엔 m.goalEvents(득점자 이름)를 쓰려고 했는데, /matches?date= 목록 응답엔 그 필드 자체가
// 없다(득점자/카드 이벤트는 경기 "상세" 조회(matchDetail.js)에서만 별도로 받아온다 - 목록은 KV에
// 캐싱된 기본 경기 정보만 돌려준다, src/routes/matches.js 참고) - 그래서 "경기결과가 안 나온다"는
// 제보(2026-11-29)를 받고서야 이 루프가 항상 빈 배열만 돌고 있었단 걸 확인했다. 득점자 없이도
// 실제로 있는 데이터(진행 중/종료 스코어)만으로 보여주게 고쳤다 - 진행 중인 경기도 포함해서
// 라이브 스코어 티커 역할도 겸한다.
// 라이브 경기는 "90+1'"처럼 분 단위 표기가 뉴스 묶음과 섞이니 시계처럼 보여 지저분하다는 제보
// (2026-11-29) - 분 표기를 빼고 "실시간"으로만 표시한다. 또한 라이브는 비주류 리그까지 다 뜨면
// 배너가 너무 소란스러워서 5대리그+UEFA 클럽대항전+K리그1만 보여주고(주요 리그만), 종료된 경기는
// 리그 상관없이 전부 보여준다(배지로 어느 리그인지 구분되니 문제 없음).
const TICKER_LIVE_LEAGUE_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "CL", "EL", "ECL", "KL1"]);
// 종료된 경기 중 이 리그들은 라운드로빈에서 먼저 뽑힌다(아래 설명).
const TICKER_PRIORITY_FINISHED_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "CL", "EL", "ECL", "KL1", "KL2", "MLS"]);
const TICKER_MAX_ITEMS = 12;

// 종료된 경기를 날짜 배열에 나온 순서 그대로 앞에서부터 12개 잘랐더니, 그날 경기 수가 적은
// 리그(예: 에레디비지에/EFL 챔피언십처럼 경기가 일찍 끝나 배열 앞쪽에 오는 리그)가 슬롯을 다
// 채워버려서 K리그/분데스리가/세리아/MLS처럼 실제로 결과가 있는 주요 리그가 통째로 안 보이는
// 버그가 있었다("K리그는 안나와 분데스리가도 안나오고 세리아도 없고 MLS도 없고" 제보,
// 2026-11-29). 리그별로 한 경기씩 번갈아 뽑는 라운드로빈으로 바꿔서, 어떤 리그든 경기가 있으면
// 최소 1경기는 먼저 보이게 하고, 그중에서도 주요 리그를 라운드로빈 순서상 앞에 둔다.
function tickerItemsFromMatches(matches) {
  const liveItems = [];
  const finishedByComp = new Map(); // code -> items[]
  for (const m of matches) {
    const home = m.homeTeam.shortName || m.homeTeam.name;
    const away = m.awayTeam.shortName || m.awayTeam.name;
    const h = m.score.fullTime.home;
    const a = m.score.fullTime.away;
    if (h == null || a == null) continue; // 아직 킥오프 전이라 스코어 자체가 없음
    const scoreLine = `${home} ${h}-${a} ${away}`;
    const code = m.competition?.code || "";
    if (m.status === "FINISHED") {
      if (!finishedByComp.has(code)) finishedByComp.set(code, []);
      finishedByComp.get(code).push({ matchId: m.id, competition: m.competition, text: `경기 종료 · ${scoreLine}` });
    } else if (LIVE_STATUSES.has(m.status) && TICKER_LIVE_LEAGUE_CODES.has(code)) {
      liveItems.push({ matchId: m.id, competition: m.competition, text: `🔴 실시간 · ${scoreLine}` });
    }
  }

  const codes = [...finishedByComp.keys()].sort((a, b) => {
    const aMajor = TICKER_PRIORITY_FINISHED_CODES.has(a) ? 0 : 1;
    const bMajor = TICKER_PRIORITY_FINISHED_CODES.has(b) ? 0 : 1;
    return aMajor - bMajor;
  });
  const finishedRoundRobin = [];
  for (let round = 0; ; round++) {
    let addedThisRound = false;
    for (const code of codes) {
      const item = finishedByComp.get(code)[round];
      if (item) {
        finishedRoundRobin.push(item);
        addedThisRound = true;
      }
    }
    if (!addedThisRound) break;
  }
  return [...liveItems, ...finishedRoundRobin].slice(0, TICKER_MAX_ITEMS);
}

// 배너에 경기 결과뿐 아니라 실제 뉴스 기사도 보여달라는 요청(2026-11-29) - /news는 이미 리그별로
// 분류돼 있으니(newsClassifier.js/newsLlmClassifier.js) 그 라벨+엠블럼을 그대로 쓴다. 분류가 안 된
// 기사도 아예 빼지 않고 보여준다(엠블럼 없이 제목만) - 기사 자체가 안 보이는 것보다는 낫다.
//
// 뉴스 제목은 길고(최대 15개) 경기결과는 뒤에 이어 붙는 구조라, 긴 제목 15개가 다 지나가야 경기결과
// 묶음이 화면에 들어와서 "경기결과는 안 나오는 것 같다"는 제보를 받았다(2026-11-29) - 개수를
// 6개로 줄이고 제목도 짧게 잘라서, 한 바퀴 안에 두 묶음이 금방 다 보이게 한다.
const NEWS_TICKER_TITLE_MAX_CHARS = 42;
const NEWS_TICKER_MAX_ITEMS = 6;
const TRANSFER_TICKER_MAX_ITEMS = 4;

function newsItemToTickerEntry(n) {
  return {
    link: n.link,
    competition: n.leagueEmblem ? { emblem: n.leagueEmblem, name: n.leagueLabel } : null,
    text: n.title.length > NEWS_TICKER_TITLE_MAX_CHARS ? `${n.title.slice(0, NEWS_TICKER_TITLE_MAX_CHARS)}…` : n.title,
  };
}

// 이적시장 소식도 배너에 따로 보여달라는 요청(2026-12-07) - 이적시장 탭 자체는 실제 이적 윈도우가
// 열렸을 때만 갱신되는 정형 데이터라 지금처럼 윈도우가 닫힌 기간엔 몇 달째 그대로 멈춰있어 배너용
// "최신" 소식으로 못 쓴다. 대신 refreshNews.js가 이미 제목에서 이적 키워드를 찾아 isTransferNews로
// 표시해주니(연중 계속 들어오는 일반 뉴스 피드라 윈도우와 무관하게 항상 최신), 그걸로 뉴스 묶음과
// 이적시장 묶음을 나눠서 같은 기사가 두 번 겹쳐 보이지 않게 한다.
async function fetchNewsPool() {
  try {
    const data = await fetchJSON("/news");
    return data.items || [];
  } catch {
    return [];
  }
}

// 시상식처럼 같은 날 같은 이벤트를 여러 매체가 동시에 다루면(2026-12-07, K리그 대상 당일) 최신순
// 40개 전체가 사실상 그 이벤트 기사로 뒤덮여서, 단순히 앞에서부터 N개를 자르면 배너가 한 리그/한
// 이벤트 얘기만 계속 반복한다("온통 시상식만 하면 어떻게" 제보) - 경기결과 배너에 썼던 것과 같은
// 라운드로빈으로, 리그(탭)별로 가장 최신 기사 하나씩부터 채워서 한 이벤트가 슬롯을 독차지하지
// 못하게 한다. 리그 분류가 안 된 기사는 "미분류" 묶음 하나로 모아 둔다.
function roundRobinByLeague(items, maxItems) {
  const byCode = new Map(); // leagueCode(또는 미분류) -> items[](이미 최신순으로 들어옴)
  for (const n of items) {
    const code = n.leagueCode || "__uncategorized__";
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code).push(n);
  }
  const codes = [...byCode.keys()].sort((a, b) => {
    const aMajor = TICKER_PRIORITY_FINISHED_CODES.has(a) ? 0 : 1;
    const bMajor = TICKER_PRIORITY_FINISHED_CODES.has(b) ? 0 : 1;
    return aMajor - bMajor;
  });
  const result = [];
  for (let round = 0; result.length < maxItems; round++) {
    let addedThisRound = false;
    for (const code of codes) {
      if (result.length >= maxItems) break;
      const item = byCode.get(code)[round];
      if (item) {
        result.push(item);
        addedThisRound = true;
      }
    }
    if (!addedThisRound) break;
  }
  return result;
}

function newsTickerItems(pool) {
  return roundRobinByLeague(
    pool.filter((n) => !n.isTransferNews),
    NEWS_TICKER_MAX_ITEMS
  ).map(newsItemToTickerEntry);
}

function transferTickerItems(pool) {
  return roundRobinByLeague(
    pool.filter((n) => n.isTransferNews),
    TRANSFER_TICKER_MAX_ITEMS
  ).map(newsItemToTickerEntry);
}

// 뉴스/경기결과를 뒤섞지 말고 구분해서 보여달라는 요청(2026-11-29) - 묶음별로 라벨을 하나씩 붙인다.
function tickerSectionHtml(label, items) {
  if (!items.length) return "";
  const itemsHtml = items
    .map((it) => {
      const emblem = it.competition ? emblemImg(it.competition, "score-ticker-emblem") : "";
      const inner = `${emblem}<span class="score-ticker-text">${escapeHtml(it.text)}</span>`;
      return it.link
        ? `<span class="score-ticker-item" data-link="${escapeHtml(it.link)}">${inner}</span>`
        : `<span class="score-ticker-item" data-match-id="${it.matchId}">${inner}</span>`;
    })
    .join('<span class="score-ticker-sep">•</span>');
  return `<span class="score-ticker-label">${label}</span>${itemsHtml}`;
}

// 30초 자동 새로고침(startAutoRefresh)마다 loadMatches -> renderScoreTicker가 다시 불리는데, 그때마다
// innerHTML을 통째로 새로 그리면 애니메이션도 새 엘리먼트로 교체돼서 스크롤 위치가 맨 처음(뉴스)으로
// 리셋된다 - 경기결과를 보고 있는 도중에 갑자기 뉴스로 끊겨 돌아가는 것처럼 보였다(2026-11-29 제보,
// "경기결과 나오다가 갑자기 끊기고 뉴스로 돌아와 순환이 안되는거 같아"). 내용이 안 바뀌었으면 DOM을
// 아예 안 건드리고, 라이브 경기 경과 분처럼 거의 매번 바뀌는 내용이라도 최소 간격(90초)보다 자주는
// 다시 그리지 않는다 - 그래야 라이브 중에도 몇 초마다 끊기는 일이 없다(티커는 어차피 참고용이라
// 분 단위로 약간 늦게 갱신돼도 무방하다 - 실제 경기 카드는 이미 정확한 실시간 값을 보여준다).
let lastTickerContentHtml = null;
let lastTickerRebuildAt = 0;
// 어느 날짜를 보고 있을 때 마지막으로 티커를 그렸는지 - 최소 간격 제한은 "같은 날짜를 계속 보는
// 동안" 깜빡이지 않게 하려는 목적이라, 날짜를 바꿔서 들어왔을 땐 무조건 그 즉시 새로 그려야 한다.
// 이걸 안 챙겨서(2026-11-29) 다른 날짜(12/2 등)를 봤다가 돌아오면 그 사이 실제로 업데이트된
// 경기결과가 최대 90초까지 안 보이는 버그가 있었다("경기결과가 또 안나와" 제보로 확인) - 심하면
// 그 사이 날짜가 또 바뀌어서 계속 묵은 내용만 보이는 경우도 있었다.
let lastTickerDateIso = null;
const TICKER_MIN_REBUILD_INTERVAL_MS = 90 * 1000;

async function renderScoreTicker(matches, dateIso) {
  if (!el.scoreTicker) return;
  const [newsPool, matchItems] = await Promise.all([fetchNewsPool(), tickerItemsFromMatches(matches)]);
  const sections = [
    tickerSectionHtml("📰 뉴스", newsTickerItems(newsPool)),
    tickerSectionHtml("🔄 이적시장", transferTickerItems(newsPool)),
    tickerSectionHtml("⚽ 경기결과", matchItems),
  ].filter(Boolean);
  if (!sections.length) {
    lastTickerContentHtml = null;
    lastTickerDateIso = dateIso;
    el.scoreTicker.style.display = "none";
    el.scoreTicker.innerHTML = "";
    el.matchesList.style.paddingBottom = "";
    return;
  }
  const itemsHtml = sections.join('<span class="score-ticker-sep">•</span>');
  el.scoreTicker.style.display = "block";
  el.matchesList.style.paddingBottom = "48px"; // 배너에 마지막 경기 카드가 가려지지 않게
  const dateChanged = dateIso !== lastTickerDateIso;
  const unchanged = !dateChanged && itemsHtml === lastTickerContentHtml;
  const tooSoon = !dateChanged && Date.now() - lastTickerRebuildAt < TICKER_MIN_REBUILD_INTERVAL_MS;
  if (unchanged || (tooSoon && lastTickerContentHtml !== null)) return; // 애니메이션을 끊지 않는다
  lastTickerContentHtml = itemsHtml;
  lastTickerDateIso = dateIso;
  lastTickerRebuildAt = Date.now();

  // 끊김 없이 순환하도록 내용을 통째로 두 번 이어붙인다(한 바퀴 돌면 다음 바퀴로 자연스럽게 이어짐).
  el.scoreTicker.innerHTML = `<div class="score-ticker-track">${itemsHtml}<span class="score-ticker-sep">•</span>${itemsHtml}</div>`;

  el.scoreTicker.querySelectorAll("[data-match-id]").forEach((span) => {
    span.addEventListener("click", () => loadMatchDetail(span.dataset.matchId));
  });
  el.scoreTicker.querySelectorAll("[data-link]").forEach((span) => {
    span.addEventListener("click", () => window.open(span.dataset.link, "_blank", "noopener"));
  });

  // 내용 길이와 무관하게 체감 속도가 일정하도록, 실제 너비(절반)를 재서 애니메이션 시간을 계산한다.
  requestAnimationFrame(() => {
    const track = el.scoreTicker.querySelector(".score-ticker-track");
    if (!track) return;
    const PX_PER_SEC = 55;
    const duration = Math.max(12, track.scrollWidth / 2 / PX_PER_SEC);
    track.style.animationDuration = `${duration}s`;
  });
}

// 크론이 몇 분마다 도는 거라 elapsed 값 자체가 실시간은 아니다. 같은 값이 여러 번 반복되는 동안
// 벽시계 기준으로 얼마나 지났는지 더해서, 다음 서버 갱신 전까지도 화면상 시계가 자연스럽게 흘러가게 한다
// (실제 갱신이 오면 그 값으로 바로 리셋되니 오차가 누적되진 않는다).
const elapsedBaseMap = new Map();
const MAX_INTERPOLATED_MINUTES = 4;

function getDisplayElapsed(matchId, elapsed, extraElapsed) {
  if (elapsed === null || elapsed === undefined) return elapsed;
  // 추가시간(90+3 등)이 이미 온 상태면 실시간 흐름을 임의로 더 흘려 보내지 않는다 - 다음 서버
  // 갱신까지는 마지막으로 확인된 실제 추가시간을 그대로 보여준다(90+3 -> 90+4 -> ... 처럼
  // 추측해서 늘리면 실제 심판 표시판과 어긋날 수 있음).
  if (extraElapsed) return elapsed;
  const prev = elapsedBaseMap.get(matchId);
  if (!prev || prev.elapsed !== elapsed) {
    elapsedBaseMap.set(matchId, { elapsed, seenAt: Date.now() });
    return elapsed;
  }
  const extra = Math.min(Math.floor((Date.now() - prev.seenAt) / 60000), MAX_INTERPOLATED_MINUTES);
  return elapsed + extra;
}

function startAutoRefresh() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (!document.getElementById("view-matches")?.classList.contains("active")) return;
    loadMatches({ silent: true });
  }, 30000);
}

const GOAL_SOUND_KEY = "pitchpro.goalSound";

// 골 알림음 종류. "none"은 무음(진동/시각 효과만). file이 있으면 실제 mp3, 없으면 합성음(폴백용).
// 사용자에게는 켜고 끄는 것만 노출하고(settings.js), 어떤 소리인지는 goal1로 고정한다.
const GOAL_SOUNDS = [
  { id: "goal1", label: "골 사운드 1", file: "/sounds/goal1.mp3" },
  { id: "goal2", label: "골 사운드 2", file: "/sounds/goal2.mp3" },
  { id: "chime", label: "차임(합성음)" },
  { id: "none", label: "무음" },
];

export function getGoalSound() {
  return localStorage.getItem(GOAL_SOUND_KEY) || "goal1";
}

export function setGoalSound(id) {
  localStorage.setItem(GOAL_SOUND_KEY, id);
}

function tone(ctx, { freq, endFreq, start, duration, type = "sine", gain = 0.3 }) {
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, ctx.currentTime + start + duration);
  gainNode.gain.setValueAtTime(0.0001, ctx.currentTime + start);
  gainNode.gain.exponentialRampToValueAtTime(gain, ctx.currentTime + start + 0.02);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + duration);
  osc.connect(gainNode).connect(ctx.destination);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + duration + 0.05);
}

function playFile(path, volume = 0.85) {
  try {
    const audio = new Audio(path);
    audio.volume = volume;
    audio.play().catch(() => {});
  } catch {
    // 오디오 재생 불가 환경이면 조용히 무시
  }
}

function playGoalSound() {
  const soundId = getGoalSound();
  if (soundId === "none") return;

  const sound = GOAL_SOUNDS.find((s) => s.id === soundId);
  if (sound?.file) {
    playFile(sound.file);
    return;
  }

  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    tone(ctx, { freq: 880, endFreq: 1320, start: 0, duration: 0.6, type: "sine", gain: 0.3 });
  } catch {
    // Web Audio 미지원/차단 상태면 조용히 무시
  }
}

// 골이 감지되면 이 경기에서 내가 즐겨찾는 팀이 있는지부터 확인해서, 그 팀이 넣었는지(세리모니 애니메이션)
// 실점했는지(탄식 소리)를 가른다. 즐겨찾는 팀이 이 경기에 없으면(🔔로만 지켜보는 경기) 중립적으로 항상
// 세리모니를 보여준다.
function handleGoalDetected(match, side) {
  const scoringTeam = side === "home" ? match.homeTeam : match.awayTeam;
  const myTeamId = isFavorite(match.homeTeam.id) ? match.homeTeam.id : isFavorite(match.awayTeam.id) ? match.awayTeam.id : null;
  const conceded = myTeamId && scoringTeam.id !== myTeamId;

  if (conceded) {
    showConcedeToast(match, scoringTeam);
  } else {
    showGoalCelebration(match, scoringTeam);
  }
}

// 경기 목록 응답에는 득점자가 없어서(스코어만 옴), 세리모니에 이름을 띄우려고 상세를 한 번 더 불러온다.
// 실패해도(네트워크 등) 애니메이션 자체는 이름 없이 그대로 보여준다.
async function showGoalCelebration(match, scoringTeam) {
  playGoalSound();
  let scorerName = null;
  try {
    const detail = await fetchJSON(`/matches/${match.id}`);
    const teamGoals = (detail.goalEvents || []).filter((g) => g.teamId === scoringTeam.id);
    scorerName = teamGoals[teamGoals.length - 1]?.scorer || null;
  } catch {
    // 득점자 조회 실패 - 이름 없이 진행
  }
  renderGoalCelebration(match, scoringTeam, scorerName);
}

// 좌측 엠블럼+팀명 컬럼 / 우측 GOAL!·시간 헤더 + 득점자 컬럼 구조. 탭하면 그 경기 상세로 이동한다.
function renderGoalCelebration(match, scoringTeam, scorerName) {
  const minute = match.elapsed != null && match.elapsed !== "" ? `${match.elapsed}'` : "";
  const teamName = scoringTeam.shortName || scoringTeam.name;

  const wrap = document.createElement("div");
  wrap.className = "goal-banner-wrap";
  wrap.innerHTML = `
    <div class="goal-popup">
      <div class="goal-team-col">
        <div class="team-emblem-box">${crestImg(scoringTeam, "")}</div>
        <div class="goal-team-name">${teamName}</div>
      </div>
      <div class="goal-main-col">
        <div class="goal-header">
          <span class="goal-badge">⚽ GOAL!</span>
          ${minute ? `<span class="goal-time">${minute} ⚽</span>` : ""}
        </div>
        <div class="goal-scorer">${scorerName || teamName}</div>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);

  requestAnimationFrame(() => wrap.classList.add("show"));
  wrap.addEventListener("click", () => {
    dismissCelebration(wrap);
    loadMatchDetail(match.id, match);
  });
  setTimeout(() => dismissCelebration(wrap), 4200);
}

function dismissCelebration(wrap) {
  if (!wrap.isConnected) return;
  wrap.classList.remove("show");
  setTimeout(() => wrap.remove(), 500);
}

function showConcedeToast(match, scoringTeam) {
  const home = match.score.fullTime.home;
  const away = match.score.fullTime.away;
  if (getGoalSound() !== "none") playConcedeSound();
  showSimpleToast({
    icon: "😩",
    title: "실점 ㅠㅠ",
    body: `${scoringTeam.shortName || scoringTeam.name} 득점 · ${match.homeTeam.shortName || match.homeTeam.name} ${home} - ${away} ${match.awayTeam.shortName || match.awayTeam.name}`,
    silent: true,
  });
}

// 실제 음원 파일이 있으면 그걸 우선 재생하고, 없거나(404) 재생에 실패하면 합성음(fallbackFn)으로
// 조용히 대체한다 - 나중에 파일만 추가/교체하면 코드 변경 없이 바로 실제 음원으로 바뀐다.
function playFileWithFallback(path, fallbackFn, volume = 0.8) {
  try {
    const audio = new Audio(path);
    audio.volume = volume;
    let usedFallback = false;
    const fallback = () => {
      if (usedFallback) return;
      usedFallback = true;
      fallbackFn();
    };
    audio.addEventListener("error", fallback, { once: true });
    audio.play().catch(fallback);
  } catch {
    fallbackFn();
  }
}

function playConcedeSound() {
  playFileWithFallback("/sounds/conced.mp3", playConcedeGroan);
}

function playLineupChime() {
  playFileWithFallback("/sounds/lineup.mp3", playDingDong);
}

// 초인종 "띵동" - 위 음(높은 종) 하나, 살짝 뒤에 아래 음(낮은 종) 하나를 겹쳐서 내림 진행으로 낸다.
function playDingDong() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    tone(ctx, { freq: 987, start: 0, duration: 0.5, type: "sine", gain: 0.26 });
    tone(ctx, { freq: 740, start: 0.32, duration: 0.6, type: "sine", gain: 0.24 });
  } catch {
    // Web Audio 미지원/차단 상태면 조용히 무시
  }
}

function playChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    tone(ctx, { freq: 1046, start: 0, duration: 0.15, type: "sine", gain: 0.22 });
    tone(ctx, { freq: 1318, start: 0.15, duration: 0.28, type: "sine", gain: 0.22 });
  } catch {
    // Web Audio 미지원/차단 상태면 조용히 무시
  }
}

// 관중 탄식 소리에 해당하는 실제 녹음 파일이 없어서(구할 방법이 없어 합성으로 대체), 두 개의 톱니파를
// 살짝 어긋난 타이밍에 아래로 떨어뜨려 "아유..." 하고 힘 빠지는 느낌의 합성음으로 대신한다.
// 화이트노이즈를 저음역대로 스윕하는 필터에 통과시켜 "우~" 하는 관중 웅성거림 텍스처를 만들고,
// 그 위에 서로 살짝 어긋나게 튜닝한 목소리 톤 여러 개를 얹어 "여러 사람이 동시에 탄식하는" 두께를
// 더한다(실제 관중 소리 녹음을 구할 방법이 없어 Web Audio로 합성한 근사치).
function playConcedeGroan() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const duration = 1.3;
    const now = ctx.currentTime;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(0.5, now + 0.08);
    master.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    master.connect(ctx.destination);

    // 관중 웅성거림 노이즈: 화이트노이즈 -> 대역통과 필터 주파수를 위에서 아래로 스윕
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;

    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;

    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.Q.value = 0.7;
    noiseFilter.frequency.setValueAtTime(1100, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(220, now + duration);

    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.9;

    noise.connect(noiseFilter).connect(noiseGain).connect(master);
    noise.start(now);
    noise.stop(now + duration);

    // "아~" 하고 힘 빠지는 목소리 성분 - 서로 살짝 어긋난 3개 음을 겹쳐서 여러 명이 동시에 내는 소리처럼.
    [220, 233, 208].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.55, now + duration);
      const voiceGain = ctx.createGain();
      voiceGain.gain.value = 0.12 - i * 0.02;
      osc.connect(voiceGain).connect(master);
      osc.start(now + i * 0.03);
      osc.stop(now + duration);
    });
  } catch {
    // Web Audio 미지원/차단 상태면 조용히 무시
  }
}

function showSimpleToast({ icon, title, body, soundFile, silent = false }) {
  const toast = document.createElement("div");
  toast.className = "simple-toast";
  toast.innerHTML = `
    <div class="simple-toast-icon">${icon}</div>
    <div class="goal-toast-text">
      <div class="simple-toast-title">${title}</div>
      <div class="goal-toast-body">${body}</div>
    </div>
  `;
  document.body.appendChild(toast);
  if (!silent && getGoalSound() !== "none") {
    if (soundFile) playFile(soundFile, 0.7);
    else playChime();
  }

  requestAnimationFrame(() => toast.classList.add("show"));
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 400);
  }, 3200);
}

function showLineupToast(m) {
  if (getGoalSound() !== "none") playLineupChime();
  showSimpleToast({
    icon: "🏟️",
    title: "라인업 발표",
    body: `${m.homeTeam.shortName || m.homeTeam.name} vs ${m.awayTeam.shortName || m.awayTeam.name} 라인업이 발표됐습니다.`,
    silent: true,
  });
}

// 경기 시작/전반전 종료 모두 경기 종료(showFinishedToast)와 같은 효과음(end.mp3)을 그대로 쓴다.
function showKickoffToast(m) {
  showSimpleToast({
    icon: "⏱",
    title: "경기 시작",
    body: `${m.homeTeam.shortName || m.homeTeam.name} vs ${m.awayTeam.shortName || m.awayTeam.name} 킥오프!`,
    soundFile: "/sounds/end.mp3",
  });
}

function showHalftimeToast(m) {
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  showSimpleToast({
    icon: "🟨",
    title: "전반전 종료",
    body: `${m.homeTeam.shortName || m.homeTeam.name} ${home} - ${away} ${m.awayTeam.shortName || m.awayTeam.name}`,
    soundFile: "/sounds/end.mp3",
  });
}

function showFinishedToast(m) {
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  showSimpleToast({
    icon: "🏁",
    title: "경기 종료",
    body: `${m.homeTeam.shortName || m.homeTeam.name} ${home} - ${away} ${m.awayTeam.shortName || m.awayTeam.name}`,
    soundFile: "/sounds/end.mp3",
  });
}

// leagues.js의 LEAGUE_GROUPS에 theme이 붙은 그룹들과 반드시 같아야 한다 - 리그 탭에서 테마가
// 켜지는 대회면 경기 상세에서도 같은 테마가 켜져야 하니(2026-08-28/29), 코드→테마 매핑을 그대로 맞춘다.
const LEAGUE_THEME_BY_CODE = new Map([
  ["KL1", "kleague"], ["KL2", "kleague"], ["KFA", "kleague"], ["K3", "kleague"], ["K4", "kleague"],
  ["PL", "pl"], ["PD", "pd"], ["BL1", "bl1"], ["SA", "sa"], ["FL1", "fl1"],
  ["CL", "cl"], ["MLS", "mls"],
]);

// 화면 상단에 크게 보여줄 "주요 경기" 하나를 고른다: 라이브 경기가 있으면 그중 우선순위가 높은 대회,
// 없으면 오늘 경기 중 우선순위가 높은 대회의 가장 이른 경기.
// 우선순위: (0) 나의 팀(즐겨찾기) 경기는 isFollowedMatch로 이미 별도 필터링되어 항상 최우선이고,
// 그 다음은 대회 격 순서로 월드컵 > 대륙간컵대회(챔피언스리그/유로) > 세계 상위 리그 > 컵대회.
// 2026-10-17 사용자 제보 - "이상한 리그가 맨 위에 올라갈 때도 있어" 원인 확인: BSA(브라질리그)가
// "세계 상위 리그" 티어에 들어있었다 - config.js에서 이미 realtime:false로 저관심 리그 취급해둔
// 대회인데, 정작 이 "주요 경기" 선정 로직에선 여전히 최상위권으로 취급되고 있었다(라이브면 PL/K리그
// 등과 동급으로 경쟁해서 뽑힘). 그 반대로 MLS/AFC챔스투/유로파(컨퍼런스)/네이션스리그는 아예 이
// 목록에 없어서 전부 맨 밑 공통 티어로 묶여, 그것들끼리 라이브 여부만으로 순서가 정해지고 있었다.
// BSA는 빼고, 이미 AI 분석(routes/analysis.js의 AI_ANALYSIS_TIERS)에서 "주요 대회"로 취급하는
// 것들을 여기도 맞춰서 추가한다.
const COMPETITION_TIERS = [
  ["WC"], // 월드컵
  ["CL", "EC", "ACL", "ACUP"], // 대륙간컵대회
  ["PL", "PD", "BL1", "SA", "FL1", "DED", "PPL", "ELC", "KL1", "KL2", "MLS"], // 세계 상위 리그
  ["KFA", "EFL", "FA", "EL", "ECL", "ACL2", "UNL", "CNL"], // 컵대회/기타 주요 대회
];

function competitionRank(code) {
  const idx = COMPETITION_TIERS.findIndex((tier) => tier.includes(code));
  return idx === -1 ? COMPETITION_TIERS.length : idx;
}

function isFollowedMatch(m) {
  return isFavorite(m.homeTeam.id) || isFavorite(m.awayTeam.id);
}

// K리그 라이브 경기끼리 우선순위를 매길 때 쓸 순위표(팀 id -> 순위). 사용자 요청(2026-08-08) - 같은
// 시간에 여러 K리그 경기가 진행 중이면 상위권 팀들의 맞대결을 주요 경기로 우선 보여준다. 순위는 하루에
// 몇 번 안 바뀌는 데이터라 세션당 한 번만 불러와 메모이즈하고, 아직 안 채워졌으면(첫 로딩 등) 그냥
// 기존 정렬(대회 다음 킥오프 시각순)로 조용히 넘어간다.
let kleagueRankMap = null;
let kleagueRankMapPromise = null;

function ensureKLeagueRankMap() {
  if (kleagueRankMap || kleagueRankMapPromise) return;
  kleagueRankMapPromise = Promise.all([fetchJSON("/standings/KL1").catch(() => null), fetchJSON("/standings/KL2").catch(() => null)]).then(
    ([kl1, kl2]) => {
      const map = new Map();
      [kl1, kl2].forEach((data) => {
        (data?.standings || []).forEach((table) => {
          (table.table || []).forEach((row) => map.set(String(row.team.id), row.position));
        });
      });
      kleagueRankMap = map;
    }
  );
}

// 두 팀 순위의 평균(낮을수록 상위권). 순위표에 없는 팀이 있으면(외국 리그 등) null.
function teamRankScore(m) {
  if (!kleagueRankMap) return null;
  const h = kleagueRankMap.get(String(m.homeTeam.id));
  const a = kleagueRankMap.get(String(m.awayTeam.id));
  if (h == null || a == null) return null;
  return (h + a) / 2;
}

// 경기 목록 화면의 대회 그룹 정렬 우선순위: K리그(1~4부) -> 챔피언스리그 -> 세계 5대리그 -> 컵대회(월드컵/유로/코리아컵),
// 그 외 대회는 기존 순서(패치 순) 그대로, 친선경기(FRIENDLY)는 별도 규칙으로 항상 맨 아래.
const MATCH_LIST_TIERS = [
  ["KL1", "KL2", "K3", "K4"],
  ["CL", "ACL"],
  ["PL", "PD", "BL1", "SA", "FL1"],
  ["WC", "EC", "KFA", "EFL", "FA"],
];

function matchListRank(code) {
  const idx = MATCH_LIST_TIERS.findIndex((tier) => tier.includes(code));
  return idx === -1 ? MATCH_LIST_TIERS.length : idx;
}

// 상단 "주요 경기" 캐러셀에 넣을 최대 5경기를 고른다(2026-12-20 요청 - "그날, 그다음날 진짜 주요
// 상위리그 경기나 k리그 경기 있으면 4~5경기 골라서 자동으로 5초뒤에 넘기면서"). 예전엔 1경기만
// 골라 보여줬는데(pickFeaturedMatch), 그 우선순위(내 팀 > 라이브 > 대회 티어순)를 유지하면서 N개를
// 뽑도록 확장했다 - 내 팀(즐겨찾기) 경기는 대회 격과 무관하게 항상 먼저 들어가고, 그 다음은 진짜
// 주요 대회(세계 상위 리그/대륙컵대회/K리그)만 추려 라이브 > 곧 시작할 순서(오늘+내일 통틀어 가장
// 이른 순) > 최근 종료 순으로 채운다. "내일 경기"는 오늘 날짜 목록엔 없으므로 호출부(loadMatches)가
// 따로 받아와 pool에 더해준다.
const FEATURED_CAROUSEL_SIZE = 5;

function isMajorForCarousel(code) {
  return competitionRank(code) <= 2; // 월드컵/대륙간컵대회/세계 상위 리그(K리그 포함) - 컵대회 티어는 제외
}

function pickFeaturedMatches(todayMatches, tomorrowMatches) {
  const followed = todayMatches.filter(isFollowedMatch);
  const pool = [...todayMatches, ...tomorrowMatches].filter((m) => isMajorForCarousel(m.competition.code));

  const live = pool
    .filter((m) => LIVE_STATUSES.has(m.status) && !m.dataStale)
    .sort((a, b) => {
      const rankDiff = competitionRank(a.competition.code) - competitionRank(b.competition.code);
      if (rankDiff !== 0) return rankDiff;
      // 같은 시간에 여러 K리그 경기가 라이브면 순위표상 더 상위권 팀들의 맞대결을 우선한다.
      if (a.competition.code === b.competition.code && (a.competition.code === "KL1" || a.competition.code === "KL2")) {
        const scoreA = teamRankScore(a);
        const scoreB = teamRankScore(b);
        if (scoreA != null && scoreB != null && scoreA !== scoreB) return scoreA - scoreB;
      }
      return new Date(a.utcDate) - new Date(b.utcDate);
    });
  const now = Date.now();
  const upcoming = pool
    .filter((m) => !LIVE_STATUSES.has(m.status) && m.status !== "FINISHED" && new Date(m.utcDate).getTime() > now)
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));
  const finished = pool.filter((m) => m.status === "FINISHED").sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate));

  const seen = new Set();
  const ordered = [];
  for (const m of [...followed, ...live, ...upcoming, ...finished]) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    ordered.push(m);
    if (ordered.length >= FEATURED_CAROUSEL_SIZE) break;
  }
  return ordered;
}

// 주요 경기 캐러셀 - 5초마다 자동으로 다음 카드로 넘어간다(2026-12-20 요청). renderMatches가
// 호출될 때마다(날짜 전환 등) 반드시 stopFeaturedCarousel()로 이전 타이머부터 지워야 한다 - 안
// 그러면 이미 DOM에서 사라진 캐러셀을 계속 넘기려는 타이머가 쌓인다.
let carouselTimer = null;
let carouselState = null;

function stopFeaturedCarousel() {
  if (carouselTimer) {
    clearInterval(carouselTimer);
    carouselTimer = null;
  }
  carouselState = null;
}

function goToCarouselSlide(i, userInitiated) {
  if (!carouselState) return;
  const { track, dotsWrap, items } = carouselState;
  const index = ((i % items.length) + items.length) % items.length;
  carouselState.index = index;
  track.style.transform = `translateX(-${index * 100}%)`;
  dotsWrap?.querySelectorAll(".hero-carousel-dot").forEach((d, di) => d.classList.toggle("active", di === index));
  if (userInitiated) startCarouselTimer();
}

function startCarouselTimer() {
  if (carouselTimer) clearInterval(carouselTimer);
  if (!carouselState || carouselState.items.length <= 1) return;
  carouselTimer = setInterval(() => goToCarouselSlide(carouselState.index + 1, false), 5000);
}

// "슬라이딩만 있어서 보기가 힘들다"는 요청(2026-12-31) - 5초 자동 넘김 말고 직접 좌우로 밀어서도
// 넘길 수 있게 포인터 드래그를 추가한다. 드래그 중엔 transition을 꺼서 손가락/마우스를 그대로
// 따라가게 하고, 뗄 때 충분히 밀었으면(SWIPE_THRESHOLD_PX) 다음/이전 슬라이드로, 아니면 제자리로
// 되돌린다. 드래그였는지(moved)를 기억해뒀다가 카드 자체의 클릭(경기 상세 이동)을 캡처 단계에서
// 막아야 한다 - 안 그러면 밀기만 해도 바로 경기 상세로 들어가 버린다.
const SWIPE_THRESHOLD_PX = 40;

function attachCarouselSwipe(wrap, track) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let deltaX = 0;

  function onPointerDown(e) {
    if (!carouselState || carouselState.items.length <= 1) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    deltaX = 0;
    track.style.transition = "none";
    track.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    deltaX = e.clientX - startX;
    if (Math.abs(deltaX) > 5) moved = true;
    const percent = (deltaX / wrap.clientWidth) * 100;
    track.style.transform = `translateX(${-carouselState.index * 100 + percent}%)`;
  }

  function onPointerUp() {
    if (!dragging) return;
    dragging = false;
    track.style.transition = "";
    if (Math.abs(deltaX) > SWIPE_THRESHOLD_PX) {
      goToCarouselSlide(carouselState.index + (deltaX < 0 ? 1 : -1), true);
    } else {
      goToCarouselSlide(carouselState.index, false);
    }
  }

  track.style.touchAction = "pan-y";
  track.addEventListener("dragstart", (e) => e.preventDefault()); // 카드 안 엠블럼 이미지의 네이티브 드래그가 스와이프를 방해하지 않게 막는다
  track.addEventListener("pointerdown", onPointerDown);
  track.addEventListener("pointermove", onPointerMove);
  track.addEventListener("pointerup", onPointerUp);
  track.addEventListener("pointercancel", onPointerUp);
  track.addEventListener(
    "click",
    (e) => {
      if (moved) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true
  );
}

function renderFeaturedCarousel(items) {
  const wrap = document.createElement("div");
  wrap.className = "hero-carousel";

  const track = document.createElement("div");
  track.className = "hero-carousel-track";
  items.forEach((m) => track.appendChild(renderHeroCard(m)));
  wrap.appendChild(track);
  attachCarouselSwipe(wrap, track);

  let dotsWrap = null;
  if (items.length > 1) {
    dotsWrap = document.createElement("div");
    dotsWrap.className = "hero-carousel-dots";
    items.forEach((_, i) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "hero-carousel-dot";
      dot.addEventListener("click", () => goToCarouselSlide(i, true));
      dotsWrap.appendChild(dot);
    });
    wrap.appendChild(dotsWrap);
  }

  carouselState = { track, dotsWrap, items, index: 0 };
  goToCarouselSlide(0, false);
  startCarouselTimer();
  return wrap;
}

// 내일 경기 응답이 도착했을 때 이미 떠 있는 캐러셀 카드만 새 풀로 다시 그린다(2026-12-20) - 아래
// 리그별 목록은 건드리지 않는다. 내일 경기가 오늘 목록에 섞여 나올 일이 없으므로, 캐러셀에만 반영
// 되면 충분하다(완벽한 중복 제거보다 단순함을 택함).
function updateFeaturedCarouselPool(todayMatches, tomorrowMatches) {
  const section = el.matchesList.querySelector(".featured-section");
  if (!section) return; // 오늘 목록 자체에 주요 경기 후보가 없던 날
  const items = pickFeaturedMatches(todayMatches, tomorrowMatches);
  if (!items.length) return;
  const oldCarousel = section.querySelector(".hero-carousel");
  const newCarousel = renderFeaturedCarousel(items);
  if (oldCarousel) oldCarousel.replaceWith(newCarousel);
  else section.appendChild(newCarousel);
}

function renderMatches(matches) {
  stopFeaturedCarousel();

  if (!matches.length) {
    el.matchesList.innerHTML = '<div class="empty-state">해당 날짜에 예정된 경기가 없습니다.</div>';
    fadeIn(el.matchesList);
    return;
  }

  if (state.sortMode === "time") {
    renderMatchesByTime(matches);
    return;
  }

  el.matchesList.innerHTML = "";

  const featuredMatches = pickFeaturedMatches(matches, []);
  // 예전엔 주요 경기 캐러셀에 뽑힌 경기를 아래 리그별 목록에서 뺐는데, 그러면 캐러셀 밖에서는 그
  // 경기를 아예 못 찾아서 "아래 리그에도 경기는 표기해줘" 요청(2026-12-31) - 캐러셀은 "눈에 띄게
  // 한 번 더 보여주는 요약"일 뿐 아래 목록에서 뺄 이유가 없어서 그대로 둔다.
  const rest = matches;

  if (featuredMatches.length) {
    const section = document.createElement("div");
    section.className = "featured-section";

    const header = document.createElement("div");
    header.className = "section-header-row";
    header.innerHTML = '<div class="section-subtitle">🏆 주요 경기</div>';
    if (rest.length) {
      const link = document.createElement("button");
      link.className = "section-link";
      link.textContent = "전체 보기 ›";
      link.addEventListener("click", () => {
        el.matchesList.querySelector(".competition-group")?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      header.appendChild(link);
    }
    section.appendChild(header);

    section.appendChild(renderFeaturedCarousel(featuredMatches));
    el.matchesList.appendChild(section);
  }

  if (!rest.length) return;

  const groups = new Map();
  rest.forEach((m) => {
    const key = m.competition.code || m.competition.name;
    if (!groups.has(key)) groups.set(key, { info: m.competition, matches: [] });
    groups.get(key).matches.push(m);
  });

  // 코드에 없는(=/competitions에 없는) 변방 리그는 기본적으로 접어서 숨긴다 - 단, 즐겨찾기한 팀이나
  // 🔔로 개별 지정한 경기가 그 리그에 있으면 사용자가 실제로 원해서 보는 경기이니 숨기지 않는다.
  // curatedCodes가 아직 안 왔으면(null, 최초 프리페치 실패 등) 필터링 없이 예전처럼 전부 보여준다.
  // "다른 리그 보기" 패널은 선택을 껐다 켰다 할 수 있어야 하므로, 변방 리그는 선택 여부와 무관하게
  // 전부 pickerCandidates에 넣어두고(체크박스 상태만 선택 여부를 반영), 실제 목록에 보일지는
  // visibleGroups에서 따로 판단한다.
  const alwaysShow = (m) => isFavorite(m.homeTeam.id) || isFavorite(m.awayTeam.id) || isWatched(m.id);
  const pickerCandidates = [];
  const visibleGroups = [];
  for (const group of groups.values()) {
    const isCurated = !curatedCodes || curatedCodes.has(group.info.code);
    if (isCurated) {
      visibleGroups.push(group);
      continue;
    }
    pickerCandidates.push(group);
    if (state.extraLeagueCodes.has(group.info.code) || group.matches.some(alwaysShow)) {
      visibleGroups.push(group);
    }
  }

  // 친선경기는 대회가 아니라 부가적인 목록이라 순서와 상관없이 항상 맨 아래, 그 위로는
  // K리그 -> 챔스 -> 5대리그 -> 컵대회 순으로 그룹을 재배열한다(Array.sort는 안정 정렬이라
  // 같은 우선순위 안에서는 기존 순서를 유지한다).
  const orderedGroups = visibleGroups.sort((a, b) => {
    const aFriendly = a.info.code === "FRIENDLY" ? 1 : 0;
    const bFriendly = b.info.code === "FRIENDLY" ? 1 : 0;
    if (aFriendly !== bFriendly) return aFriendly - bFriendly;
    return matchListRank(a.info.code) - matchListRank(b.info.code);
  });

  orderedGroups.forEach((group) => {
    const groupEl = document.createElement("div");
    groupEl.className = "competition-group";

    const header = document.createElement("div");
    header.className = "competition-header";
    // 헤더 대부분(엠블럼+이름)을 누르면 그 리그 순위로 넘어가고, 화살표만 따로 눌러야 목록을
    // 접었다 펼 수 있게 나눴다(둘 다 같은 영역이면 "순위 보기"와 "접기"가 서로 충돌함). 알림 종
    // 버튼도 같은 이유로 따로 뗀다 - 누르면 이 대회에서 오늘 뛰는 팀들 중 원하는 팀만 골라 알림을
    // 켤 수 있다(2026-11-24 요청 - 리그 전체를 통째로 구독시키지 말고 고를 수 있게 해달라는 피드백).
    // 벨 아이콘을 항상 🔔(켜짐처럼 보이는 색)로 고정해두면, 정작 이 리그 경기들의 알림이 다 꺼져
    // 있어도 "리그는 켜져있는데 경기는 안 켜져있다"처럼 보여 혼란을 준다(2026-12-07 제보, 스크린샷로
    // 확인). 실제로 이 리그 경기 중 하나라도(개별 지정 또는 즐겨찾기 팀 경기로) 알림이 켜져있을
    // 때만 🔔로, 하나도 없으면 다른 경기 행과 똑같이 🔕로 보여준다.
    const groupHasActiveNotify = group.matches.some(
      (m) => isWatched(m.id) || isFavorite(m.homeTeam.id) || isFavorite(m.awayTeam.id)
    );
    header.innerHTML = `<span class="competition-header-link">${emblemImg(group.info, "competition-emblem")}<span class="competition-header-name">${group.info.name}</span></span><span class="competition-header-count">${group.matches.length}</span><button type="button" class="competition-header-notify-btn${groupHasActiveNotify ? " active" : ""}" aria-label="알림 설정">${groupHasActiveNotify ? "🔔" : "🔕"}</button><span class="competition-header-arrow">▾</span>`;
    groupEl.appendChild(header);

    // 개별 행 벨을 누르거나 picker 모달에서 체크를 바꿀 때마다 호출돼서, 헤더 아이콘을 그 즉시
    // 최신 상태로 다시 그린다(새로고침 없이도 리그 헤더와 경기 행이 항상 같은 걸 보여주게).
    const refreshGroupNotifyBtn = () => {
      const btn = header.querySelector(".competition-header-notify-btn");
      if (!btn) return;
      const active = group.matches.some(
        (m) => isWatched(m.id) || isFavorite(m.homeTeam.id) || isFavorite(m.awayTeam.id)
      );
      btn.classList.toggle("active", active);
      btn.textContent = active ? "🔔" : "🔕";
    };

    const body = document.createElement("div");
    body.className = "competition-body";
    group.matches
      .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))
      .forEach((m) => body.appendChild(renderMatchRow(m, { onToggle: refreshGroupNotifyBtn })));
    groupEl.appendChild(body);

    header.querySelector(".competition-header-link").addEventListener("click", () => openLeagueStandings(group.info.code));

    header.querySelector(".competition-header-notify-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      openNotifyMatchesPicker(group.info.name, group.matches, refreshGroupNotifyBtn);
    });

    // 화살표를 눌러서 그 안의 경기 목록을 접었다 펼 수 있게(리그 많은 날 스크롤 부담을 줄임).
    header.querySelector(".competition-header-arrow").addEventListener("click", (e) => {
      e.stopPropagation();
      const collapsed = groupEl.classList.toggle("collapsed");
      body.style.display = collapsed ? "none" : "";
    });

    el.matchesList.appendChild(groupEl);
  });

  if (pickerCandidates.length) el.matchesList.appendChild(renderLeaguePicker(pickerCandidates));
}

// "시간순" 모드(2026-08-29 사용자 요청) - 대회로 묶지 않고, 오늘 경기 전부를 킥오프 시각 하나로만
// 정렬해서 쭉 보여준다. 대회 그룹이 없어지니 각 행에 어느 대회 경기인지 작게 태그를 붙인다(안 그러면
// 어느 리그 경기인지 알 방법이 없어짐) - renderMatchRow에 옵션으로 얹는다.
function renderMatchesByTime(matches) {
  el.matchesList.innerHTML = "";
  matches
    .slice()
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))
    .forEach((m) => el.matchesList.appendChild(renderMatchRow(m, { showCompetition: true })));
}

// 코드에 없는(변방) 리그 중 오늘 실제로 경기가 있는 것만 후보로 모아 "다른 리그 보기"에 체크박스로
// 보여준다 - 이미 선택해서 목록에 보이는 리그도 여기 그대로 남겨둬서 체크를 풀어 다시 숨길 수 있다.
function renderLeaguePicker(pickerCandidates) {
  const wrap = document.createElement("div");
  wrap.className = "league-picker";

  const toggle = document.createElement("button");
  toggle.className = `league-picker-toggle ${state.pickerOpen ? "open" : ""}`;
  toggle.innerHTML = `<span>+ 다른 리그 보기</span><span class="league-group-count">${pickerCandidates.length}</span><span class="league-group-toggle-arrow">▾</span>`;
  toggle.addEventListener("click", () => {
    state.pickerOpen = !state.pickerOpen;
    if (state.lastMatches) renderMatches(state.lastMatches);
  });
  wrap.appendChild(toggle);

  if (state.pickerOpen) {
    const body = document.createElement("div");
    body.className = "league-picker-body";
    pickerCandidates
      .slice()
      .sort((a, b) => b.matches.length - a.matches.length)
      .forEach((group) => {
        const checked = state.extraLeagueCodes.has(group.info.code);
        const row = document.createElement("label");
        row.className = "league-picker-row";
        row.innerHTML = `<input type="checkbox" data-league-code="${group.info.code}" ${checked ? "checked" : ""} />${emblemImg(group.info, "league-row-emblem")}<span class="league-row-name">${group.info.name}</span><span class="league-group-count">${group.matches.length}</span>`;
        body.appendChild(row);
      });
    wrap.appendChild(body);

    body.querySelectorAll("[data-league-code]").forEach((checkbox) => {
      checkbox.addEventListener("change", (e) => {
        const code = e.target.dataset.leagueCode;
        if (e.target.checked) state.extraLeagueCodes.add(code);
        else state.extraLeagueCodes.delete(code);
        saveExtraLeagueCodes();
        if (state.lastMatches) renderMatches(state.lastMatches);
      });
    });
  }

  return wrap;
}

// 경기별 알림 벨 - 이 경기 하나만 따로 지정한 건지(matchIds), 즐겨찾기로 이미 그 팀 알림이
// 켜져있는 건지(나의 팀) 둘 다 보고 "켜짐"으로 표시한다. 예전엔 전자만 봐서, 팀을 즐겨찾기해도
// 경기 목록의 벨은 그대로 🔕로 보여 "설정이 안 먹혔나" 혼란을 줬다(2026-11-27 제보 - "팀별 알림
// 추가했는데 경기일정 종모양은 활성화가 안되어있어").
// notifyTeams.js(리그 전체 팀을 한 번에 추가하던 예전 기능)는 이미 오래전에 추가 수단 자체가
// 사라져서 isNotifyTeam이 항상 false만 돌려주는 죽은 체크였다 - 혼란만 더해서 빼낸다(2026-12-07).
function watchBellHtml(m) {
  const matchWatched = isWatched(m.id);
  const homeFavorite = isFavorite(m.homeTeam.id);
  const awayFavorite = isFavorite(m.awayTeam.id);
  const teamWatched = homeFavorite || awayFavorite;
  const active = matchWatched || teamWatched;
  // 즐겨찾기로 이미 켜진 경우, 예전엔 "나의 팀에서 꺼주세요" 안내만 하고 끝이었는데(여기선 못 끔)
  // "경기 탭에서도 알림을 끌 수 있게 해달라"는 요청(2026-12-07)으로, 눌렀을 때 바로 그 팀 즐겨찾기를
  // 해제하도록 바꿨다 - 어느 팀을 해제해야 하는지(홈/원정 중 즐겨찾기된 쪽) data 속성에 실어 보낸다.
  if (teamWatched && !matchWatched) {
    const favTeams = [homeFavorite ? m.homeTeam : null, awayFavorite ? m.awayTeam : null].filter(Boolean);
    return `<button class="watch-bell active team-watched" data-watch-id="${m.id}" data-fav-teams="${escapeHtml(
      JSON.stringify(favTeams)
    )}" aria-label="즐겨찾기한 팀 알림 - 눌러서 끄기" title="즐겨찾기한 팀이라 알림이 가요. 눌러서 즐겨찾기를 해제하면 꺼져요.">🔔</button>`;
  }
  return `<button class="watch-bell ${active ? "active" : ""}" data-watch-id="${m.id}" aria-label="경기 알림 설정" title="경기 알림 설정">${active ? "🔔" : "🔕"}</button>`;
}

// onToggle: 이 벨의 켜짐/꺼짐이 바뀔 때마다 호출된다(선택) - 대회 헤더의 🔔/🔕 아이콘이 그 대회
// 경기들 중 하나라도 켜져있는지를 보여주는데, 행 단위로 벨을 눌러도 그 자리에서 헤더까지 같이
// 갱신되게 하려고 추가했다(2026-12-07).
function attachWatchBells(root, onToggle) {
  root.querySelectorAll("[data-watch-id]").forEach((bellEl) => {
    bellEl.addEventListener("click", async (e) => {
      e.stopPropagation();
      // 즐겨찾기 때문에 켜진 벨은 매치별 watchlist가 아니라 "나의 팀"을 직접 해제해야 꺼진다 - 되돌릴
      // 수 있는 즐겨찾기 해제이긴 하지만 최대 2개뿐인 소중한 목록이라, 실수로 지우지 않게 확인한다.
      if (bellEl.classList.contains("team-watched")) {
        const favTeams = JSON.parse(bellEl.dataset.favTeams || "[]");
        const names = favTeams.map((t) => t.shortName || t.name).join(", ");
        if (!confirm(`'${names}'을(를) 나의 팀 즐겨찾기에서 해제하고 알림을 끌까요?`)) return;
        favTeams.forEach((t) => toggleFavorite(t));
        bellEl.classList.remove("active", "team-watched");
        bellEl.textContent = "🔕";
        bellEl.title = "경기 알림 설정";
        onToggle?.();
        return;
      }
      const matchId = bellEl.dataset.watchId;
      const nowWatched = toggleWatch(matchId);
      bellEl.classList.toggle("active", nowWatched);
      bellEl.textContent = nowWatched ? "🔔" : "🔕";
      onToggle?.();

      // setMatchWatch 내부에서 네트워크 에러 등으로 예외가 던져져도(예: 오프라인) 벨 상태는 반드시
      // 되돌려야 한다 - 그냥 await만 하면 못 잡은 예외가 벨을 "켜짐" 상태로 어긋난 채 남겨둔다.
      const ok = await setMatchWatch(matchId, nowWatched).catch(() => false);
      if (!ok) {
        const reverted = toggleWatch(matchId);
        bellEl.classList.toggle("active", reverted);
        bellEl.textContent = reverted ? "🔔" : "🔕";
        onToggle?.();
        explainWatchFailure();
      }
    });
  });
}

// 목록 단계(매치 리스트 응답)에는 실제 슈팅맵 데이터가 없어서(상세 진입 시에만 365scores를 조회해
// 채움 - src/routes/matchDetail.js) 같은 지원 대회 코드만 그대로 맞춰 "지원 경기인지" 휴리스틱으로
// 추정한다. 두 쪽이 어긋나면 존재하지도 않는 슈팅맵으로 링크를 보여주게 되니, 저쪽이 바뀌면 여기도 맞춰야 한다.
const SHOT_MAP_SUPPORTED_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "DED", "J1"]);

function renderHeroCard(m) {
  const card = document.createElement("div");
  card.className = "hero-match-card";

  // dataStale: 킥오프 후 넉넉한 경기 지속시간이 지나도록 여전히 IN_PLAY/PAUSED면 크론 갱신이
  // 멈춘 것(API 쿼터 소진 등) - "지금도 라이브"라고 착각하게 두지 않고 지연 안내로 대체한다.
  const isLive = LIVE_STATUSES.has(m.status) && !m.dataStale;
  const isFinished = m.status === "FINISHED";
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  const hasScore = home !== null && home !== undefined;
  card.classList.toggle("is-live", isLive);

  const statusText = m.dataStale
    ? "업데이트 지연"
    : isLive
    ? liveMinuteLabel(m.status, getDisplayElapsed(m.id, m.elapsed, m.extraElapsed), m.extraElapsed)
    : isFinished
    ? "종료"
    : m.status === "TIME_TBD"
    ? STATUS_KO.TIME_TBD
    : formatKickoff(m.utcDate);
  const statusClass = m.dataStale ? "stale" : isLive ? "live" : isFinished ? "finished" : "scheduled";

  // 상단 바 우측 - 라이브면 LIVE 배지, 아니면 예정/종료 시각을 수수하게 텍스트로만 보여준다
  // (기존엔 이 상태 표시가 스코어 아래 가운데에 있었는데, 리디자인 지시서대로 상단 바로 옮긴다).
  const topRightStatusHtml = isLive
    ? `<span class="hero-live-badge"><span class="live-dot"></span>LIVE ${statusText}</span>`
    : `<span class="hero-match-top-status ${statusClass}">${statusText}</span>`;

  const shotMapSupported = SHOT_MAP_SUPPORTED_CODES.has(m.competition.code) && (isLive || isFinished);

  card.innerHTML = `
    <div class="hero-match-top">
      <div class="hero-match-top-info">
        ${emblemImg(m.competition, "hero-match-comp-emblem")}
        <span class="hero-match-comp-name">${m.competition.name} · 주요 경기</span>
      </div>
      <div class="hero-match-top-right">
        ${topRightStatusHtml}
        <div class="match-row-actions">${watchBellHtml(m)}</div>
      </div>
    </div>
    <div class="hero-match-teams">
      <div class="hero-match-team" data-team-id="${m.homeTeam.id}">
        ${crestImg(m.homeTeam, "hero-match-crest")}
        <span>${m.homeTeam.shortName || m.homeTeam.name}</span>
        ${heroXgHtml(m, m.homeTeam.id)}
        ${redCardBadgeHtml(m, m.homeTeam.id)}
      </div>
      <div class="hero-match-center">
        <div class="hero-match-score">${hasScore ? `${home} - ${away}` : "vs"}</div>
      </div>
      <div class="hero-match-team" data-team-id="${m.awayTeam.id}">
        ${crestImg(m.awayTeam, "hero-match-crest")}
        <span>${m.awayTeam.shortName || m.awayTeam.name}</span>
        ${heroXgHtml(m, m.awayTeam.id)}
        ${redCardBadgeHtml(m, m.awayTeam.id)}
      </div>
    </div>
    ${heroBottomBarHtml(m, shotMapSupported)}
  `;

  // 팀 엠블럼/이름을 눌러도 팀 정보가 아니라 이 경기 상세로 가야 한다(2026-08-25 피드백 - 카드
  // 아무 데나 눌러도 경기 정보가 나와야 하는데, 엠블럼만 따로 팀 페이지로 새는 게 헷갈림).
  attachWatchBells(card);

  if (shotMapSupported) {
    card.querySelector(".hero-shotmap-link")?.addEventListener("click", (e) => {
      e.stopPropagation();
      loadMatchDetail(m.id, m, "stats");
    });
  }

  card.addEventListener("click", () => loadMatchDetail(m.id, m));
  return card;
}

// xG 보조 텍스트 - 목록 단계 응답엔 아직 m.statistics가 없어(상세 진입해야 채워짐) 지금은 항상
// 비어있지만, 나중에 목록에서도 내려주게 되면 코드 변경 없이 바로 뜨도록 자리만 만들어둔다.
function heroXgHtml(m, teamId) {
  const stat = m.statistics?.find?.((s) => s.teamId === String(teamId));
  const xg = stat?.stats?.xg;
  if (xg === undefined || xg === null || xg === "") return "";
  return `<span class="hero-match-xg">xG ${Number(xg).toFixed(2)}</span>`;
}

// 히어로 카드 하단 바 - 득점자 요약(시간순 한 줄, 기존 goalSummaryHtml의 홈/원정 2단 구성과 달리
// 히어로 카드 전용으로 새로 만든다 - 아래 리그별 목록 행의 goalSummaryHtml은 그대로 둔다) + 슈팅맵 링크.
// 둘 다 없으면 테두리만 남은 빈 바가 보이지 않도록 바 자체를 렌더링하지 않는다.
function heroBottomBarHtml(m, shotMapSupported) {
  const scorersText = heroScorersText(m);
  if (!scorersText && !shotMapSupported) return "";
  return `
    <div class="hero-match-bottom">
      <div class="hero-match-scorers">${scorersText}</div>
      ${shotMapSupported ? '<button type="button" class="hero-shotmap-link">슈팅맵 보기 →</button>' : ""}
    </div>
  `;
}

function heroScorersText(m) {
  const goals = m.goalEvents;
  if (!goals?.length) return "";
  return goals
    .slice()
    .sort((a, b) => parseInt(a.minute, 10) - parseInt(b.minute, 10))
    .map((g) => `${g.minute}' ${g.scorer}${g.ownGoal ? "(OG)" : ""}`)
    .join(" · ");
}

// 경기 목록(메인 화면)에서 퇴장당한 선수가 있는 팀 옆에 표기한다 - detectCardsAndNotify.js가
// 구독자 있는 라이브 경기에서 이미 조회하던 이벤트를 재사용해 채워둔 값이라(2026-09-06), API 호출이
// 추가로 들지 않는다. 대신 아무도 구독 안 한 라이브 경기는 값 자체가 안 채워질 수 있음(의도된 제한).
function redCardBadgeHtml(m, teamId) {
  return m.redCardTeamIds?.includes(String(teamId)) ? '<span class="red-card-badge" title="퇴장 있음">🟥</span>' : "";
}

// 경기 목록(메인 화면)에서 바로 득점자를 보여준다(2026-11-12 사용자 피드백 - "경기를 다 챙겨보진
// 않아서 결과+득점자 정도만 목록에서 바로 보고 싶다"). 서버가 K리그·5대리그·UEFA 클럽대항전 한정으로
// 채워주는 m.goalEvents가 있을 때만 나온다(scheduled/enrichGoalScorers.js) - 그 외 대회는 비용
// 문제로 비어있어서 조용히 생략된다.
function goalSummaryHtml(m) {
  const goals = m.goalEvents;
  if (!goals?.length) return "";
  const names = (teamId) =>
    goals
      .filter((g) => g.teamId === String(teamId))
      .map((g) => `${g.scorer}${g.ownGoal ? "(OG)" : ""} ${g.minute}'`)
      .join(" · ");
  const homeNames = names(m.homeTeam.id);
  const awayNames = names(m.awayTeam.id);
  if (!homeNames && !awayNames) return "";
  return `
    <div class="match-row-goals">
      <div class="match-row-goals-side home">${homeNames ? `⚽ ${homeNames}` : ""}</div>
      <div class="match-row-goals-side away">${awayNames ? `⚽ ${awayNames}` : ""}</div>
    </div>
  `;
}

function renderMatchRow(m, opts = {}) {
  const row = document.createElement("div");
  row.className = "match-row";
  if (opts.showCompetition) row.classList.add("with-comp-tag");

  const isLive = LIVE_STATUSES.has(m.status) && !m.dataStale;
  const isFinished = m.status === "FINISHED";
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  const hasScore = home !== null && home !== undefined;
  row.classList.toggle("is-live", isLive);

  let statusHtml;
  if (m.dataStale) {
    statusHtml = `<div class="match-status stale" title="실시간 정보 갱신이 지연되고 있습니다">⏱ 지연</div>`;
  } else if (isLive) {
    statusHtml = `<div class="match-status live"><span class="live-dot"></span>${liveMinuteLabel(m.status, getDisplayElapsed(m.id, m.elapsed, m.extraElapsed), m.extraElapsed)}</div>`;
  } else if (isFinished) {
    statusHtml = `<div class="match-status finished">종료</div>`;
  } else if (["POSTPONED", "SUSPENDED", "CANCELLED"].includes(m.status)) {
    statusHtml = `<div class="match-status finished">${STATUS_KO[m.status]}</div>`;
  } else if (m.status === "TIME_TBD") {
    statusHtml = `<div class="match-status scheduled">${STATUS_KO.TIME_TBD}</div>`;
  } else {
    statusHtml = `<div class="match-status scheduled">${formatKickoff(m.utcDate)}</div>`;
  }

  // 시간순 모드는 대회 그룹 헤더가 없어서, 행 하나하나에 이 경기가 어느 대회인지 작게 태그를
  // 붙여줘야 한다(안 그러면 팀 이름만 보고 어떤 대회 경기인지 알 방법이 없다).
  const compTagHtml = opts.showCompetition
    ? `<div class="match-row-comp-tag">${emblemImg(m.competition, "match-row-comp-emblem")}<span>${m.competition.name}</span></div>`
    : "";

  // 홈 화면 매트 리디자인(2027-01) - 팀명 2줄/스코어 2줄을 나란히 쌓는 표 형태로 바꾼다(예전엔
  // 상태|홈팀|스코어박스|원정팀|액션 5열을 한 줄로 늘어놓았다). 알림벨은 그 자리가 없어져서 행
  // 우상단에 겹쳐 띄운다(.match-row가 이미 position:relative라 별도 wrapper 없이 바로 된다).
  row.innerHTML = `
    ${compTagHtml}
    ${statusHtml}
    <div class="mrow-teams">
      <div class="mrow-team" data-team-id="${m.homeTeam.id}">
        ${crestImg(m.homeTeam, "team-crest")}
        <span class="team-name">${m.homeTeam.shortName || m.homeTeam.name}</span>
        ${redCardBadgeHtml(m, m.homeTeam.id)}
      </div>
      <div class="mrow-team" data-team-id="${m.awayTeam.id}">
        ${crestImg(m.awayTeam, "team-crest")}
        <span class="team-name">${m.awayTeam.shortName || m.awayTeam.name}</span>
        ${redCardBadgeHtml(m, m.awayTeam.id)}
      </div>
    </div>
    <div class="mrow-scores">
      <div class="mrow-score ${isLive ? "live" : ""}">${hasScore ? home : "-"}</div>
      <div class="mrow-score ${isLive ? "live" : ""}">${hasScore ? away : "-"}</div>
    </div>
    <div class="match-row-actions">
      ${watchBellHtml(m)}
    </div>
    ${goalSummaryHtml(m)}
  `;

  attachWatchBells(row, opts.onToggle);

  row.addEventListener("click", () => {
    if (m.kl2PlayoffRuleLines) openKl2PlayoffRulePopup(m);
    else loadMatchDetail(m.id, m);
  });
  return row;
}

// 알림 배너를 눌러서 들어온 경우(골 알림 -> 정보 탭, 라인업 알림 -> 라인업 탭 등) 강제로 열어줄
// 탭 - loadMatchDetail 진입 시점에 한 번만 정해두고, renderMatchDetail이 여기 값을 읽기만 한다
// (아래에서 지우지 않는 이유: knownMatch로 먼저 한 번, 네트워크 응답으로 또 한 번 renderMatchDetail이
// 두 번 불릴 수 있는데 그 사이에 값이 사라지면 두 번째 렌더에서 다시 "정보" 탭으로 튕긴다 - 다음
// loadMatchDetail 호출(어떤 경로로든) 맨 앞에서 항상 새로 정해지므로 여기서 안 지워도 stale 값이 남지 않는다).
let pendingDetailTab = null;

// knownMatch가 있으면(목록에서 이미 갖고 있던 경기 정보) 네트워크 응답을 기다리지 않고 스코어보드부터
// 바로 그려서 "뚝뚝 끊기는" 느낌 없이 전환되게 하고, 득점자/스탯/라인업처럼 상세 전용 데이터만 뒤이어 채운다.
export async function loadMatchDetail(matchId, knownMatch, targetTab) {
  pendingDetailTab = targetTab || null;
  pushDetail("detail");
  saveViewState({ view: "detail", matchId });
  if (knownMatch) {
    renderMatchDetail(knownMatch);
    fadeIn(el.detailContent);
  } else {
    el.detailContent.innerHTML = skeletonList(6);
  }

  try {
    const data = await fetchJSON(`/matches/${matchId}`);
    const m = data.match || data;
    renderMatchDetail(m);
    if (!knownMatch) fadeIn(el.detailContent);

    // 상대전적은 별도 엔드포인트라 메인 정보가 먼저 뜬 뒤 이어서 채운다.
    fetchJSON(`/head2head?a=${m.homeTeam.id}&b=${m.awayTeam.id}`)
      .then((h2h) => renderHeadToHead(h2h, m))
      .catch(() => {});

    // 소속 리그 순위도 마찬가지로 별도 엔드포인트라 이어서 채운다(2026-09-14 요청).
    fetchJSON(`/standings/${m.competition.code}`)
      .then((standings) => renderMatchStandings(standings, m))
      .catch(() => {});

    // 승부예측(2026-11-10)은 로그인한 사용자 전용(집관인증과 같은 패턴) - 비로그인 상태면 아예 호출하지 않는다.
    if (isLoggedIn()) {
      authFetch(`/predict/${m.id}`)
        .then((status) => renderPrediction(status, m))
        .catch(() => {});
    }
  } catch (err) {
    if (!knownMatch) {
      el.detailContent.innerHTML = `<div class="error-state">경기 상세 정보를 불러오지 못했습니다.<br>${err.message}</div>`;
    }
  }
}

function statRow(label, home, away, statsHome, statsAway, key, colors) {
  const h = statsHome[key];
  const a = statsAway[key];
  if (h === undefined && a === undefined) return "";
  const hNum = parseFloat(h) || 0;
  const aNum = parseFloat(a) || 0;
  const total = hNum + aNum || 1;
  const hPct = Math.round((hNum / total) * 100);
  const aPct = 100 - hPct;
  return `
    <div class="stat-row">
      <div class="stat-value home">${h ?? "-"}</div>
      <div class="stat-label">${label}</div>
      <div class="stat-value away">${a ?? "-"}</div>
    </div>
    <div class="stat-bar">
      <div class="stat-bar-fill home" data-team="home" style="width:${hPct}%;background:${colors.home}"></div>
      <div class="stat-bar-fill away" data-team="away" style="width:${aPct}%;background:${colors.away}"></div>
    </div>
  `;
}

// "매치 도미넌스" - API가 이 지표를 그대로 주진 않아서, 이미 갖고 있는 스탯(점유율/슈팅/유효슈팅/
// xG/코너킥)의 홈-원정 비율을 가중 평균해 "누가 경기를 지배했는지"를 하나의 막대로 압축해 보여준다.
// 슈팅/xG처럼 실제 득점 기회에 가까운 지표에 점유율보다 더 큰 비중을 둔다(단순 볼 소유보다 위협적인
// 공격 지표가 "지배력"에 가깝다는 통념을 반영).
const DOMINANCE_WEIGHTS = [
  ["possession", 0.2],
  ["shotsTotal", 0.15],
  ["shotsOnGoal", 0.2],
  ["xg", 0.3],
  ["corners", 0.15],
];

function computeDominance(statsHome, statsAway) {
  let weightedSum = 0;
  let weightTotal = 0;
  for (const [key, weight] of DOMINANCE_WEIGHTS) {
    const h = parseFloat(statsHome[key]) || 0;
    const a = parseFloat(statsAway[key]) || 0;
    const total = h + a;
    if (!total) continue;
    weightedSum += (h / total) * weight;
    weightTotal += weight;
  }
  if (!weightTotal) return null;
  const home = Math.round((weightedSum / weightTotal) * 100);
  return { home, away: 100 - home };
}

// 시간대별 도미넌스 구간 - API가 분 단위 슈팅/점유율 추이를 안 줘서(있는 건 경기 전체 누적 스탯뿐)
// 매 구간을 처음부터 다시 계산할 순 없다. 대신 "전체 도미넌스 비율"을 각 구간의 기본값으로 깔아두고,
// 그 구간 안에서 실제로 있었던 골/카드 이벤트(둘 다 분 단위 타임스탬프가 이미 있음)만큼 그 구간의
// 비율을 밀어준다 - 데이터가 없는 구간은 억지로 굴곡을 만들지 않고 "전체 평균과 비슷했다"로 남긴다.
// mid는 그래프 x축에 그 구간을 대표하는 점을 찍을 위치(분).
const DOMINANCE_SEGMENTS = [
  { label: "1-15'", start: 1, end: 15, mid: 8 },
  { label: "16-30'", start: 16, end: 30, mid: 23 },
  { label: "31-45'", start: 31, end: 45, mid: 38 },
  { label: "46-60'", start: 46, end: 60, mid: 53 },
  { label: "61-75'", start: 61, end: 75, mid: 68 },
  { label: "76-90'+", start: 76, end: 999, mid: 83 },
];
const DOMINANCE_MATCH_END_MINUTE = 96; // 추가시간까지 감안해 넉넉히 잡은 그래프 x축 끝
const GOAL_SWING = 22; // 골 하나가 그 구간 도미넌스에 주는 영향
const RED_CARD_SWING = 12;
const YELLOW_CARD_SWING = 4;

function eventMinute(ev) {
  return parseInt(ev.minute, 10) || 0;
}

function segmentEvents(events, segment) {
  return (events || []).filter((ev) => {
    const minute = eventMinute(ev);
    return minute >= segment.start && minute <= segment.end;
  });
}

function computeSegmentDominance(baseHomePct, segment, homeTeamId, goalEvents, cardEvents) {
  const goalSwing = segmentEvents(goalEvents, segment).reduce((sum, g) => sum + (g.teamId === homeTeamId ? GOAL_SWING : -GOAL_SWING), 0);
  const cardSwing = segmentEvents(cardEvents, segment).reduce((sum, c) => {
    const weight = c.red ? RED_CARD_SWING : YELLOW_CARD_SWING;
    // 카드를 받은 팀이 불리해지니, 상대 팀 쪽 도미넌스가 올라간다.
    return sum + (c.teamId === homeTeamId ? -weight : weight);
  }, 0);
  const home = Math.round(Math.min(92, Math.max(8, baseHomePct + goalSwing + cardSwing)));
  return { home, away: 100 - home };
}

// ---- 팀 색상을 차트에서 잘 보이는 명도/채도로 보정 ----
// 저지 색을 그대로 쓰면 너무 어둡거나(예: 진초록 유니폼) 채도가 낮아 차트 배경 위에서 거의 안 보이고,
// 색약 사용자에게는 구분이 더 어려워지는 경우가 많다. 색상(hue)은 유지한 채 명도/채도만 다크/라이트
// 배경 각각에서 잘 읽히는 범위로 당겨온다(dataviz 스킬의 validate_palette.js로 실측 확인한 범위).
function hexToHsl(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255,
    g = parseInt(hex.slice(3, 5), 16) / 255,
    b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  let h,
    s,
    l = (max + min) / 2;
  if (max === min) {
    h = s = 0;
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hslToHex(h, s, l) {
  h /= 360;
  s /= 100;
  l /= 100;
  let r, g, b;
  if (s === 0) {
    r = g = b = l;
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (x) => Math.round(x * 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function chartSafeColor(hex, theme) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  const [h, s, l] = hexToHsl(hex);
  const targetL = theme === "light" ? clampNum(l, 34, 46) : clampNum(l, 46, 60);
  const targetS = clampNum(Math.max(s, 45), 45, 90);
  return hslToHex(h, targetS, targetL);
}

// 이번 경기 라인업에 실린 실제 유니폼 색(renderPitch의 피치 틴트와 같은 소스)을 우선 쓰고, 라인업이
// 아직 없으면(킥오프 전, 라인업 미제공 대회) 앱 기본 홈/원정 색으로 대체한다.
function dominanceTeamColors(m) {
  const home = m.lineups?.find((l) => l.teamId === m.homeTeam.id);
  const away = m.lineups?.find((l) => l.teamId === m.awayTeam.id);
  const theme = getTheme();
  return {
    home: chartSafeColor(home?.colors?.player, theme) || "var(--accent)",
    away: chartSafeColor(away?.colors?.player, theme) || "var(--accent-2)",
  };
}

// API-Football이 유니폼 색을 안 줄 때(라인업 미제공 대회, 특정 리그 등) 통계 막대/매치 도미넌스가
// 앱 기본 accent(초록)/accent-2(시안)로 그려지던 걸, 엠블럼에서 뽑은 실제 팀 색으로 사후 보정한다
// (2026-12-20 사용자 요청 - "앞으로는 초록파랑인데 그 팀 색상을 적용해줘"). 렌더 시점엔 색 추출이
// 비동기라 기다릴 수 없으니, 일단 fallback 색으로 그려둔 뒤(dominanceTeamColors) DOM에 붙고 나서
// [data-team="home"/"away"]로 표시해둔 요소들을 찾아 배경/글자색/SVG fill·stroke를 바꿔 끼운다.
async function patchFallbackTeamColors(root, m) {
  const homeLineup = m.lineups?.find((l) => l.teamId === m.homeTeam.id);
  const awayLineup = m.lineups?.find((l) => l.teamId === m.awayTeam.id);
  const needHome = !homeLineup?.colors?.player;
  const needAway = !awayLineup?.colors?.player;
  if (!needHome && !needAway) return;

  const theme = getTheme();
  const [homeRaw, awayRaw] = await Promise.all([
    needHome ? extractCrestColor(m.homeTeam.crest) : null,
    needAway ? extractCrestColor(m.awayTeam.crest) : null,
  ]);
  const colors = {
    home: needHome ? chartSafeColor(homeRaw, theme) : null,
    away: needAway ? chartSafeColor(awayRaw, theme) : null,
  };
  if (!colors.home && !colors.away) return;

  ["home", "away"].forEach((side) => {
    const color = colors[side];
    if (!color) return;
    root.querySelectorAll(`[data-team="${side}"]`).forEach((elx) => {
      if (elx.hasAttribute("fill") && elx.getAttribute("fill") !== "none") elx.setAttribute("fill", color);
      if (elx.hasAttribute("stroke")) elx.setAttribute("stroke", color);
      if (elx.style.background) elx.style.background = color;
      if (elx.style.color) elx.style.color = color;
    });
  });
}

const DOMINANCE_CHART_W = 620;
const DOMINANCE_BASELINE_Y = 110;
const DOMINANCE_AMPLITUDE = 1.6;
const DOMINANCE_EVENT_ICON = { goal: "⚽", yellow: "🟨", red: "🟥" };

function dominanceX(minute) {
  return (minute / DOMINANCE_MATCH_END_MINUTE) * DOMINANCE_CHART_W;
}
function dominanceY(pct) {
  return DOMINANCE_BASELINE_Y - (pct - 50) * DOMINANCE_AMPLITUDE;
}

// 시간대별 흐름 그래프 - 기준선(50%) 위는 홈 우세, 아래는 원정 우세. 각 구간 값 사이를 직선으로
// 이어서 "그래프"로 보이게 하되, 실제로는 여전히 6개 구간 표본이라는 걸 숨기지 않도록(가짜 매끈한
// 곡선 대신) 있는 그대로의 꺾은선만 그린다. 골/카드 아이콘은 구간 중앙이 아니라 실제 발생 분에
// 정확히 찍는다.
// idSuffix: 이 그래프가 "정보"/"통계" 두 탭에 동시에 렌더될 수 있어(2026-12-20, renderMatchMomentum)
// clipPath id가 같은 경기 id로 중복되면 브라우저가 먼저 나온 id로만 클리핑해 뒤쪽 그래프가 깨진다 -
// 호출부에서 서로 다른 접미사를 넘겨 id를 분리한다.
function renderDominanceChart(m, baseDominance, colors, idSuffix = "") {
  if (!m.goalEvents?.length && !m.cardEvents?.length) return "";
  const homeTeamId = m.homeTeam.id;
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;

  const series = DOMINANCE_SEGMENTS.map((segment) => ({
    ...segment,
    ...computeSegmentDominance(baseDominance.home, segment, homeTeamId, m.goalEvents, m.cardEvents),
  }));

  const points = [
    { x: 0, y: dominanceY(series[0].home) },
    ...series.map((s) => ({ x: dominanceX(s.mid), y: dominanceY(s.home) })),
    { x: DOMINANCE_CHART_W, y: dominanceY(series[series.length - 1].home) },
  ];
  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${DOMINANCE_CHART_W},${DOMINANCE_BASELINE_Y} L0,${DOMINANCE_BASELINE_Y} Z`;

  const gridlines = [0, 15, 30, 45, 60, 75, 90]
    .map((min) => `<line class="dominance-gridline" x1="${dominanceX(min).toFixed(1)}" x2="${dominanceX(min).toFixed(1)}" y1="6" y2="200" />`)
    .join("");
  const axisLabels = [0, 15, 30, 45, 60, 75, 90]
    .map((min) => {
      const x = dominanceX(min).toFixed(1);
      const label = min === 45 ? "HT" : min === 0 ? "0'" : `${min}'`;
      return `<text class="${min === 45 ? "dominance-ht-label" : "dominance-axis-label"}" x="${x}" y="216" text-anchor="middle">${label}</text>`;
    })
    .join("");

  const events = [
    ...(m.goalEvents || []).map((g) => ({ minute: eventMinute(g), teamId: g.teamId, icon: DOMINANCE_EVENT_ICON.goal, title: `${g.scorer} ${g.minute}'` })),
    ...(m.cardEvents || []).map((c) => ({
      minute: eventMinute(c),
      teamId: c.teamId,
      icon: c.red ? DOMINANCE_EVENT_ICON.red : DOMINANCE_EVENT_ICON.yellow,
      title: `${c.player} ${c.minute}'`,
    })),
  ];
  const eventIconsHtml = events
    .map((ev) => {
      const x = dominanceX(ev.minute).toFixed(1);
      const y = ev.teamId === homeTeamId ? 18 : 202;
      return `<text class="dominance-event-icon" x="${x}" y="${y}" text-anchor="middle">${ev.icon}</text>`;
    })
    .join("");

  // JSON을 <script> 태그 안에 그대로 넣을 거라, 선수 이름 등에 "</script"가 우연히 들어있어도 태그가
  // 조기 종료되지 않도록 "<"를 이스케이프해둔다.
  const dataPayload = JSON.stringify({ series, events, homeName, awayName, colors }).replace(/</g, "\\u003c");

  return `
    <div class="dominance-timeline">
      <div class="dominance-timeline-title">시간대별 흐름</div>
      <div class="legend">
        <span class="legend-item">${crestImg(m.homeTeam, "dominance-legend-crest")}<span class="legend-line" data-team="home" style="background:${colors.home}"></span>${homeName}</span>
        <span class="legend-item">${crestImg(m.awayTeam, "dominance-legend-crest")}<span class="legend-line" data-team="away" style="background:${colors.away}"></span>${awayName}</span>
      </div>
      <div class="dominance-chart-wrap" data-dominance-chart>
        <script type="application/json" data-dominance-data>${dataPayload}<\/script>
        <svg viewBox="0 0 ${DOMINANCE_CHART_W} 230" class="dominance-svg" preserveAspectRatio="none">
          <defs>
            <clipPath id="dominanceClipAbove-${m.id}${idSuffix}"><rect x="0" y="0" width="${DOMINANCE_CHART_W}" height="${DOMINANCE_BASELINE_Y}" /></clipPath>
            <clipPath id="dominanceClipBelow-${m.id}${idSuffix}"><rect x="0" y="${DOMINANCE_BASELINE_Y}" width="${DOMINANCE_CHART_W}" height="120" /></clipPath>
          </defs>
          ${gridlines}
          <line class="dominance-baseline" x1="0" y1="${DOMINANCE_BASELINE_Y}" x2="${DOMINANCE_CHART_W}" y2="${DOMINANCE_BASELINE_Y}" />
          <path d="${areaPath}" data-team="home" fill="${colors.home}" opacity="0.14" clip-path="url(#dominanceClipAbove-${m.id}${idSuffix})" />
          <path d="${areaPath}" data-team="away" fill="${colors.away}" opacity="0.14" clip-path="url(#dominanceClipBelow-${m.id}${idSuffix})" />
          <path d="${linePath}" data-team="home" fill="none" stroke="${colors.home}" stroke-width="2" stroke-linejoin="round" clip-path="url(#dominanceClipAbove-${m.id}${idSuffix})" />
          <path d="${linePath}" data-team="away" fill="none" stroke="${colors.away}" stroke-width="2" stroke-linejoin="round" clip-path="url(#dominanceClipBelow-${m.id}${idSuffix})" />
          ${eventIconsHtml}
          ${axisLabels}
          <line class="dominance-crosshair" x1="0" y1="10" x2="0" y2="200" data-dominance-crosshair />
          <circle class="dominance-hover-dot" style="fill:${colors.home}" data-dominance-dot r="4" />
          <rect x="0" y="0" width="${DOMINANCE_CHART_W}" height="230" fill="transparent" data-dominance-hitrect />
        </svg>
        <div class="dominance-tooltip" data-dominance-tooltip></div>
      </div>
      <div class="foot-note dominance-foot-note">기준선 위는 ${homeName} 우세, 아래는 ${awayName} 우세 - 그래프 위에 손가락/마우스를 올리면 구간별 수치가 나옵니다.</div>
    </div>
  `;
}

// 차트 렌더링 이후(renderMatchDetail의 DOM 삽입 뒤) 호출 - 호버 시 크로스헤어/점/툴팁을 갱신한다.
function wireDominanceChart(wrap) {
  const dataEl = wrap.querySelector("[data-dominance-data]");
  const svg = wrap.querySelector(".dominance-svg");
  const hitRect = wrap.querySelector("[data-dominance-hitrect]");
  const crosshair = wrap.querySelector("[data-dominance-crosshair]");
  const dot = wrap.querySelector("[data-dominance-dot]");
  const tooltip = wrap.querySelector("[data-dominance-tooltip]");
  if (!dataEl || !svg || !hitRect || !crosshair || !dot || !tooltip) return;

  let data;
  try {
    data = JSON.parse(dataEl.textContent);
  } catch {
    return;
  }

  function nearestSegment(minute) {
    let best = data.series[0];
    let bestDist = Infinity;
    for (const s of data.series) {
      const d = Math.abs(s.mid - minute);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  function showAt(clientX) {
    const rect = svg.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * DOMINANCE_CHART_W;
    const minute = clampNum((relX / DOMINANCE_CHART_W) * DOMINANCE_MATCH_END_MINUTE, 0, DOMINANCE_MATCH_END_MINUTE);
    const seg = nearestSegment(minute);
    const x = dominanceX(seg.mid);
    const y = dominanceY(seg.home);

    crosshair.setAttribute("x1", x);
    crosshair.setAttribute("x2", x);
    crosshair.style.opacity = 1;
    dot.setAttribute("cx", x);
    dot.setAttribute("cy", y);
    dot.style.opacity = 1;

    const evs = data.events.filter((e) => e.minute >= seg.start && e.minute <= seg.end);
    const evHtml = evs.length ? `<div class="dominance-tooltip-events">${evs.map((e) => `${e.icon} ${e.title}`).join(" · ")}</div>` : "";
    tooltip.innerHTML = `<strong>${seg.label}</strong><br><span style="color:${data.colors.home};font-weight:700">${data.homeName} ${seg.home}%</span> · <span style="color:${data.colors.away};font-weight:700">${data.awayName} ${seg.away}%</span>${evHtml}`;
    tooltip.style.opacity = 1;
    const leftPct = (x / DOMINANCE_CHART_W) * 100;
    tooltip.style.left = `clamp(0px, ${leftPct}% - 60px, calc(100% - 190px))`;
  }
  function hide() {
    crosshair.style.opacity = 0;
    dot.style.opacity = 0;
    tooltip.style.opacity = 0;
  }
  hitRect.addEventListener("pointermove", (e) => showAt(e.clientX));
  hitRect.addEventListener("pointerleave", hide);
  hitRect.addEventListener("touchstart", (e) => showAt(e.touches[0].clientX), { passive: true });
}

// 경기 상세 "정보" 탭 킥오프 카운트다운(2026-12-20 요청 - "오후 11시 경기면 06:51:10 이런식으로
// 카운팅"). renderMatchDetail이 호출될 때마다(다른 경기로 이동/탭 재진입) 이전 타이머를 반드시
// 먼저 지워야 한다 - 안 그러면 과거 경기 엘리먼트를 계속 찾다 못 찾는 타이머가 쌓인다. 엘리먼트가
// DOM에서 사라지면(다른 화면으로 이동 등) 그걸 감지해 스스로 멈춘다(별도 네비게이션 훅 없이도
// 누수 없이 정리됨).
let kickoffCountdownTimer = null;

function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, "0");
  const clock = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return days > 0 ? `${days}일 ${clock}` : clock;
}

function wireKickoffCountdown(elx) {
  if (kickoffCountdownTimer) {
    clearInterval(kickoffCountdownTimer);
    kickoffCountdownTimer = null;
  }
  if (!elx) return;
  const kickoff = new Date(elx.dataset.kickoff).getTime();
  if (Number.isNaN(kickoff)) return;

  const tick = () => {
    if (!elx.isConnected) {
      clearInterval(kickoffCountdownTimer);
      kickoffCountdownTimer = null;
      return;
    }
    const remaining = kickoff - Date.now();
    if (remaining <= 0) {
      elx.textContent = "⏱ 곧 시작";
      clearInterval(kickoffCountdownTimer);
      kickoffCountdownTimer = null;
      return;
    }
    elx.textContent = `⏱ 킥오프까지 ${formatCountdown(remaining)}`;
  };
  tick();
  kickoffCountdownTimer = setInterval(tick, 1000);
}

function renderDominance(m, statsHome, statsAway) {
  const dominance = computeDominance(statsHome, statsAway);
  if (!dominance) return "";
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const colors = dominanceTeamColors(m);
  return `
    <div class="dominance-section">
      <div class="dominance-title">매치 도미넌스</div>
      <div class="dominance-bar">
        <div class="dominance-fill" data-team="home" style="width:${dominance.home}%;background:${colors.home}"></div>
        <div class="dominance-fill" data-team="away" style="width:${dominance.away}%;background:${colors.away}"></div>
      </div>
      <div class="dominance-labels">
        <span class="dominance-label" data-team="home" style="color:${colors.home}">${homeName} ${dominance.home}%</span>
        <span class="dominance-label" data-team="away" style="color:${colors.away}">${dominance.away}% ${awayName}</span>
      </div>
      ${renderDominanceChart(m, dominance, colors)}
    </div>
  `;
}

// "정보" 탭에 경기 모멘텀 그래프만 따로 보여준다(2026-12-20 요청 - SofaScore 스타일로 정보 탭을
// 리디자인해달라는 요청). "통계" 탭의 매치 도미넌스(점유율/슈팅/xG 종합 % 바)는 중복이라 빼고,
// 시간대별 흐름 그래프만 재사용한다 - 이벤트가 하나도 없으면(아직 득점/카드가 안 나온 경기) 조용히 생략.
function renderMatchMomentum(m) {
  if (!m.statistics || m.statistics.length < 2) return "";
  const statsHome = m.statistics.find((s) => s.teamId === m.homeTeam.id)?.stats || {};
  const statsAway = m.statistics.find((s) => s.teamId === m.awayTeam.id)?.stats || {};
  const dominance = computeDominance(statsHome, statsAway);
  if (!dominance) return "";
  const colors = dominanceTeamColors(m);
  const chartHtml = renderDominanceChart(m, dominance, colors, "-info");
  return chartHtml ? `<div class="team-section">${chartHtml}</div>` : "";
}

// "정보" 탭 최상단에 이 경기 베스트 평점 선수를 카드로 보여준다(2026-12-20 요청 - SofaScore처럼
// "Player of the Match"를 정보 탭에서 바로 보이게). 선수 자체는 matchDetail.js가 이미 양 팀
// 선발+교체 전원 중 최고 평점에 motm:true를 붙여줘서, 그걸 그대로 찾아 쓰기만 하면 된다.
function motmCardHtml(m) {
  if (!m.lineups?.length) return "";
  const lineup = m.lineups.find((l) => [...l.startXI, ...l.substitutes].some((p) => p.motm));
  if (!lineup) return "";
  const player = [...lineup.startXI, ...lineup.substitutes].find((p) => p.motm);
  if (!player || typeof player.rating !== "number") return "";
  const team = lineup.teamId === m.homeTeam.id ? m.homeTeam : m.awayTeam;
  return `
    <div class="team-section">
      <h3 class="team-section-title">이 경기 베스트 선수</h3>
      <div class="motm-card">
        ${playerAvatarImg(player, team.id, "motm-photo")}
        <div class="motm-info">
          <div class="motm-name">👑 ${player.name}</div>
          <div class="motm-team">${crestImg(team, "motm-team-crest")}${team.shortName || team.name}</div>
        </div>
        <div class="motm-rating ${ratingClass(player.rating)}">${player.rating.toFixed(1)}</div>
      </div>
    </div>
  `;
}

// 경기 종료 후 "정보" 탭을 열자마자 바로 보이는 2~3문장 요약(2026-11-24 요청 - "경기 종료 후 분석").
// 통계 탭까지 직접 넘어가서 표를 읽어야 알 수 있던 결과/지배력/슈팅 수를 맨 위에서 바로 알려준다.
// 실제 스탯 수치만 그대로 문장으로 바꿔 보여줄 뿐, 전술 평가처럼 없는 데이터를 지어내지는 않는다.
function matchSummaryText(m) {
  if (m.status !== "FINISHED" || !m.statistics || m.statistics.length < 2) return "";
  const statsHome = m.statistics.find((s) => s.teamId === m.homeTeam.id)?.stats || {};
  const statsAway = m.statistics.find((s) => s.teamId === m.awayTeam.id)?.stats || {};
  const dominance = computeDominance(statsHome, statsAway);
  if (!dominance) return "";

  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  if (home == null || away == null) return "";

  const resultLine =
    home > away
      ? `${homeName}이(가) ${home}-${away}로 승리했어요.`
      : away > home
        ? `${awayName}이(가) ${away}-${home}로 승리했어요.`
        : `${home}-${away} 무승부로 끝났어요.`;

  const leadSide = dominance.home >= 55 ? homeName : dominance.away >= 55 ? awayName : null;
  const dominanceLine = leadSide
    ? `${leadSide}이(가) 경기 지배력(점유율·슈팅·xG 종합) ${Math.max(dominance.home, dominance.away)}%로 경기를 주도했어요.`
    : `지배력 수치는 ${dominance.home}% : ${dominance.away}%로 팽팽했어요.`;

  const shotsHome = parseFloat(statsHome.shotsTotal) || 0;
  const shotsAway = parseFloat(statsAway.shotsTotal) || 0;
  const shotsLine = shotsHome || shotsAway ? `슈팅은 ${homeName} ${shotsHome}회 : ${awayName} ${shotsAway}회였어요.` : "";

  return [resultLine, dominanceLine, shotsLine].filter(Boolean).join(" ");
}

// "통계"와 "분석"은 원래 따로 있던 탭이었는데(2026-11-24 "경기 분석 탭 하나 만들고" 요청으로 분석
// 탭이 생김), 둘 다 결국 같은 m.statistics 데이터를 보는 화면이라 renderDominance(매치 도미넌스
// 지수/그래프)가 양쪽 탭에 똑같이 중복으로 떠 있었다 - 사용자 요청(2026-12-21 "분석이랑 통계랑
// 합치자")으로 한 탭에 합친다. 막대 스탯 다음에 경기 종료 후에만 의미 있는 서술형 분석(전술 운영/
// 전후반 흐름/경기 흐름 타임라인)을 이어 붙이고, renderDominance는 한 번만 호출한다.
// 슈팅맵 - 365scores.com 경기 상세의 chartEvents.events(2026-12-21 발견, matchDetail.js의
// fillFromShotMap)가 유일하게 주는 실제 피치 좌표 데이터다. x는 "공격 방향 기준" 0~100을 백엔드에서
// 이미 홈/원정 각자 다른 골대 쪽으로 보이게(원정은 100-side) 변환해서 내려주므로 여기선 그대로
// lp2 피치 좌표계(0~105 길이 x 0~68 폭)로 스케일만 맞춘다. "진짜 축구장처럼 + 선수 사진이 나오는
// 슈팅 하나씩 보는 화면도 안 되냐"는 요청(2026-12-21, 365scores 공식 사이트 스크린샷 참고)으로
// lp2(앱 테마의 추상적인 다크 피치)를 그대로 쓰지 않고 이 섹션 전용 초록 잔디 피치를 새로 그리고,
// 골문 미니뷰·선수 사진·이전/다음 버튼이 있는 슈팅 카드를 추가했다.
const SHOT_OUTCOME_STYLE = {
  goal: { radius: 2.6, cls: "goal", label: "골" },
  saved: { radius: 1.8, cls: "saved", label: "선방" },
  blocked: { radius: 1.6, cls: "blocked", label: "막힘" },
  post: { radius: 1.8, cls: "post", label: "골대" },
  miss: { radius: 1.6, cls: "miss", label: "빗나감" },
  other: { radius: 1.6, cls: "miss", label: "빗나감" },
};

// "45+2'"처럼 추가시간이 붙은 분 표기도 자연스러운 순서로 정렬하려고 숫자로 바꾼다.
function parseShotMinute(raw) {
  const match = /^(\d+)(?:\s*\+\s*(\d+))?/.exec(raw || "");
  if (!match) return 999;
  return Number(match[1]) + (match[2] ? Number(match[2]) * 0.1 : 0);
}

// 렌더링(dot 순서)과 이전/다음 버튼(인덱스)이 항상 같은 순서를 봐야 해서 공용 함수로 뺐다.
function sortedShots(shotMap) {
  return [...shotMap].sort((a, b) => parseShotMinute(a.minute) - parseShotMinute(b.minute));
}

// 슈팅맵 Pro 업그레이드(2027-01 지시서) - "전반/후반" 구분은 추가시간(45+2')도 그 반에 속한 걸로
// 본다(실제 축구 규칙과 동일) - parseShotMinute의 소수점 보정값(0.x)까지 반영해 ≤45로 끊으면 45+2'가
// 46.2로 계산돼 후반으로 잘못 분류되니, 정수 본대(+ 앞쪽) 분만 따로 뽑아서 비교한다.
function shotHalf(raw) {
  const match = /^(\d+)/.exec(raw || "");
  const base = match ? Number(match[1]) : 999;
  return base <= 45 ? "first" : "second";
}

function shotMatchesFilter(s, filter) {
  if (filter.half !== "all" && shotHalf(s.minute) !== filter.half) return false;
  if (filter.outcome === "goal" && s.outcome !== "goal") return false;
  if (filter.outcome === "onTarget" && s.outcome !== "goal" && s.outcome !== "saved") return false;
  return true;
}

// 365scores 공식 CDN - 실측으로 확인(athleteId만 있으면 버전 번호 없이도 200으로 응답, 없는
// 선수는 404). 깨지면 onerror로 이니셜 아이콘으로 대체한다.
function athletePhotoUrl(athleteId) {
  return `https://imagecache.365scores.com/image/upload/f_png,w_160,h_160,c_limit,q_auto:eco,dpr_2,r_max,c_thumb,g_face,z_0.65,q_auto:eco/Athletes/${athleteId}`;
}

// 실제 축구장 느낌을 내는 초록 줄무늬 잔디 + 흰 라인 피치(경기예측 탭의 lp2 다크 피치와는 별개).
function shotPitchLinesSvg() {
  return `
    <defs>
      <pattern id="shotPitchStripes" width="10.5" height="68" patternUnits="userSpaceOnUse">
        <rect width="10.5" height="68" fill="#2d7a4d" />
        <rect x="5.25" width="5.25" height="68" fill="#2a7248" />
      </pattern>
    </defs>
    <rect x="0" y="0" width="105" height="68" fill="url(#shotPitchStripes)" />
    <rect x="0.3" y="0.3" width="104.4" height="67.4" class="shot-pitch-line" />
    <line x1="52.5" y1="0.3" x2="52.5" y2="67.7" class="shot-pitch-line" />
    <circle cx="52.5" cy="34" r="9.15" class="shot-pitch-line" />
    <circle cx="52.5" cy="34" r="0.5" class="shot-pitch-mark" />
    <rect x="0.3" y="13.84" width="16.5" height="40.32" class="shot-pitch-line" />
    <rect x="0.3" y="24.84" width="5.5" height="18.32" class="shot-pitch-line" />
    <rect x="88.2" y="13.84" width="16.5" height="40.32" class="shot-pitch-line" />
    <rect x="94.2" y="24.84" width="5.5" height="18.32" class="shot-pitch-line" />
    <rect x="0.3" y="30.34" width="1.2" height="7.32" class="shot-pitch-line" />
    <rect x="103.5" y="30.34" width="1.2" height="7.32" class="shot-pitch-line" />
  `;
}

function shotDotSvg(s, i, colors, m) {
  const isHome = s.teamId === m.homeTeam.id;
  const side = isHome ? "home" : "away";
  const style = SHOT_OUTCOME_STYLE[s.outcome] || SHOT_OUTCOME_STYLE.other;
  // 백엔드가 내려주는 x는 "홈=100쪽/원정=0쪽"인데, 앱 다른 곳(경기예측 탭 lp2 피치)은 전부
  // "홈=왼쪽/원정=오른쪽" 배치라 그대로 쓰면 위아래 탭끼리 좌우가 뒤집혀 보인다 - 전체를 한 번
  // 뒤집어서(105-x) 통일한다.
  const x = (105 - s.x * 1.05).toFixed(1);
  const y = (s.y * 0.68).toFixed(1);
  const who = s.playerName || (isHome ? m.homeTeam.name : m.awayTeam.name);
  const title = `${who} ${s.minute || ""} · ${style.label} · xG ${s.xg.toFixed(2)}`;
  return `
    <g class="shot-dot-g ${style.cls}" data-shot-index="${i}" transform="translate(${x} ${y})">
      <circle class="shot-dot-ring" data-team="${side}" r="${(style.radius + 0.9).toFixed(1)}" fill="none" stroke="${colors[side]}" />
      <circle class="shot-dot" r="${style.radius}" />
      <title>${escapeHtml(title)}</title>
    </g>
  `;
}

// 슈팅 하나가 골문 어디로 향했는지 보여주는 미니뷰(365scores 공식 화면 참고) - goalZ가 없으면
// (막힌 슈팅처럼 애초에 골문 평면까지 못 간 경우) 그려봐야 의미가 없어서 호출하지 않는다.
function shotGoalMouthSvg(s) {
  const gx = Math.max(0, Math.min(100, s.goalY ?? 50));
  const gz = Math.max(0, s.goalZ ?? 0);
  const dotX = (5 + (gx / 100) * 90).toFixed(1);
  const dotY = Math.max(2, 40 - (gz / 33) * 30).toFixed(1);
  return `
    <svg viewBox="0 0 100 45" class="shot-goal-svg">
      <rect x="5" y="10" width="90" height="30" class="shot-goal-frame" />
      <line x1="2" y1="40" x2="98" y2="40" class="shot-goal-ground" />
      <circle cx="${dotX}" cy="${dotY}" r="3.2" class="shot-goal-dot" />
    </svg>
  `;
}

function renderShotMap(m) {
  if (!m.shotMap || !m.shotMap.length) return "";
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const legend = Object.entries(SHOT_OUTCOME_STYLE)
    .filter(([key]) => key !== "other")
    .map(([key, s]) => `<span class="shot-map-legend-item ${s.cls}"><i></i>${s.label}</span>`)
    .join("");

  // 슈팅맵 Pro 레이아웃 개편(2027-01-02 지시서) - 피치/범례는 좌측 칼럼, 슈팅 상세 카드는 우측
  // 칼럼으로 나란히 두고(.shot-map-grid, PC에서만 2열 - 모바일은 style.css에서 1열로 쌓임),
  // 상단엔 득점·실점 스코어까지 보여주는 3열 xG 배너(.xg-banner)를 둔다. 이 섹션은 여전히 "통계"
  // 탭 안(renderStatistics의 combined = statsBlock + shotMapBlock + ...)에 그대로 붙는다 - 별도
  // 탭을 만들지 않는다.
  return `
    <div class="team-section shot-map-section">
      <h3 class="team-section-title">슈팅맵</h3>
      <p class="shot-map-desc">두 팀이 실제로 슈팅한 위치를 피치에 모아서 표시해요. <b>테두리 색</b>은 팀(아래 선수단 이름 참고), <b>안쪽 색</b>은 슈팅 결과(아래 범례)예요. 점을 눌러보면 그 슈팅만 자세히 볼 수 있어요.</p>
      <div class="xg-banner" data-shot-summary></div>
      <div class="filter-chip-row" data-shot-half-filter>
        <button type="button" class="filter-chip active" data-half="all">전 경기</button>
        <button type="button" class="filter-chip" data-half="first">전반</button>
        <button type="button" class="filter-chip" data-half="second">후반</button>
      </div>
      <div class="filter-chip-row" data-shot-outcome-filter>
        <button type="button" class="filter-chip active" data-outcome="all">전체 슈팅</button>
        <button type="button" class="filter-chip" data-outcome="goal">득점만</button>
        <button type="button" class="filter-chip" data-outcome="onTarget">유효슈팅만</button>
      </div>
      <div class="shot-map-grid">
        <div class="shot-map-pitch-col">
          <div class="lp2-pitch-tags">
            <span class="lp2-pitch-tag home">${crestImg(m.homeTeam, "team-crest")}${escapeHtml(homeName)}</span>
            <span class="lp2-pitch-tag away">${escapeHtml(awayName)}${crestImg(m.awayTeam, "team-crest")}</span>
          </div>
          <svg viewBox="0 0 105 68" class="shot-map-svg" preserveAspectRatio="xMidYMid meet">
            ${shotPitchLinesSvg()}
            <g data-shot-dots></g>
          </svg>
          <div class="shot-map-legend">${legend}</div>
        </div>
        <div class="shot-detail" data-shot-detail>
          <button type="button" class="shot-detail-nav shot-detail-prev" aria-label="이전 슈팅">‹</button>
          <div class="shot-detail-body">
            <div class="shot-detail-top">
              <div class="shot-detail-photo"></div>
              <div class="shot-detail-info">
                <div class="shot-detail-name"></div>
                <div class="shot-detail-outcome"></div>
              </div>
            </div>
            <div class="shot-detail-goal"></div>
            <div class="shot-detail-boxes">
              <div class="shot-detail-box">
                <span class="shot-detail-box-label">기대득점 xG</span>
                <span class="shot-detail-box-value shot-detail-box-xg"></span>
              </div>
              <div class="shot-detail-box">
                <span class="shot-detail-box-label">부위</span>
                <span class="shot-detail-box-value shot-detail-box-part"></span>
              </div>
              <div class="shot-detail-box">
                <span class="shot-detail-box-label">결과</span>
                <span class="shot-detail-box-value shot-detail-box-outcome"></span>
              </div>
            </div>
          </div>
          <button type="button" class="shot-detail-nav shot-detail-next" aria-label="다음 슈팅">›</button>
        </div>
      </div>
      <p class="shot-map-note">⚠ 365scores.com 제공 데이터로 그렸으며 공식 수치와 약간 다를 수 있습니다.</p>
    </div>
  `;
}

// 필터 결과에 맞춰 실시간으로 갱신되는 3열 xG 배너(2027-01-02 지시서로 .shot-map-summary를 대체) -
// 좌측 홈팀명+xG(초록)+슈팅 수, 중앙 "xG 기대득점" 라벨+현재 스코어, 우측 원정팀명+xG(하늘색)+슈팅 수.
// xG는 위 threeSixtyFiveMatchCenter.js fetch365ShotMap이 항상 숫자(없으면 0)로 채워서 내려주므로
// 따로 "데이터 있을 때만" 분기할 필요가 없다 - 데이터가 원래 부실한 리그는 그냥 전부 0으로 합산된다.
function xgBannerHtml(shots, m) {
  const homeShots = shots.filter((s) => s.teamId === m.homeTeam.id);
  const awayShots = shots.filter((s) => s.teamId === m.awayTeam.id);
  const homeXg = homeShots.reduce((sum, s) => sum + (s.xg || 0), 0);
  const awayXg = awayShots.reduce((sum, s) => sum + (s.xg || 0), 0);
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  const hasScore = home !== null && home !== undefined;
  return `
    <div class="xg-banner-side home">
      <span class="xg-banner-team">${escapeHtml(homeName)}</span>
      <span class="xg-banner-xg home">${homeXg.toFixed(2)}</span>
      <span class="xg-banner-shots">슈팅 ${homeShots.length}</span>
    </div>
    <div class="xg-banner-center">
      <span class="xg-banner-label">xG 기대득점</span>
      ${hasScore ? `<span class="xg-banner-score">${home} - ${away}</span>` : ""}
    </div>
    <div class="xg-banner-side away">
      <span class="xg-banner-team">${escapeHtml(awayName)}</span>
      <span class="xg-banner-xg away">${awayXg.toFixed(2)}</span>
      <span class="xg-banner-shots">슈팅 ${awayShots.length}</span>
    </div>
  `;
}

// 슈팅맵은 피치 위 점(data-shot-index)과 아래 상세 카드(선수 사진/골문 미니뷰/이전·다음 버튼)가
// 서로 연동돼야 해서, 다른 DOM 패치 함수들(patchFallbackTeamColors 등)과 같은 자리에서 마운트 후
// 호출한다. m.shotMap이 없으면(비지원 리그 등) 섹션 자체가 안 그려지니 조용히 리턴.
//
// 슈팅맵 Pro 업그레이드(2027-01 지시서) - 전반/후반·전체/득점만/유효슈팅만 필터 칩이 추가되면서
// "지금 화면에 보이는 슈팅 목록"(shots)이 필터가 바뀔 때마다 통째로 달라진다. data-shot-index는
// 항상 "이번에 필터링된 목록 안에서의 위치"를 가리키므로, dot을 다시 그릴 때마다 이전/다음 버튼이
// 보는 shots 변수도 같이 교체한다(클로저 변수를 재할당하는 방식 - 매번 wireShotMap을 다시 부르지
// 않고도 필터만 바꿔 다시 그릴 수 있게).
function wireShotMap(root, m) {
  if (!m.shotMap || !m.shotMap.length) return;
  const section = root.querySelector(".shot-map-section");
  const detailEl = section?.querySelector("[data-shot-detail]");
  const dotsLayer = section?.querySelector("[data-shot-dots]");
  const summaryEl = section?.querySelector("[data-shot-summary]");
  if (!section || !detailEl || !dotsLayer || !summaryEl) return;

  const colors = dominanceTeamColors(m);
  const allShots = sortedShots(m.shotMap);
  const filterState = { half: "all", outcome: "all" };
  let shots = allShots;
  let current = 0;

  function show(idx) {
    if (!shots.length) return;
    current = ((idx % shots.length) + shots.length) % shots.length;
    const s = shots[current];
    const isHome = s.teamId === m.homeTeam.id;
    const teamName = isHome ? m.homeTeam.shortName || m.homeTeam.name : m.awayTeam.shortName || m.awayTeam.name;
    const style = SHOT_OUTCOME_STYLE[s.outcome] || SHOT_OUTCOME_STYLE.other;

    const photoEl = detailEl.querySelector(".shot-detail-photo");
    photoEl.innerHTML = playerAvatarImg(
      { id: s.athleteId, name: s.playerName, photo: s.athleteId ? athletePhotoUrl(s.athleteId) : null },
      s.athleteId || s.playerName || teamName,
      "shot-detail-photo-img"
    );

    detailEl.querySelector(".shot-detail-name").textContent = s.playerName || teamName;
    detailEl.querySelector(".shot-detail-outcome").textContent = `${teamName} · ${s.minute || ""} · ${style.label}`;
    detailEl.querySelector(".shot-detail-box-xg").textContent = s.xg.toFixed(2);
    detailEl.querySelector(".shot-detail-box-part").textContent = s.bodyPart || "-";
    detailEl.querySelector(".shot-detail-box-outcome").textContent = style.label;

    const goalEl = detailEl.querySelector(".shot-detail-goal");
    goalEl.innerHTML =
      s.goalZ != null
        ? shotGoalMouthSvg(s)
        : `<div class="shot-detail-goal-empty">${escapeHtml(s.goalDescription || style.label)}</div>`;

    dotsLayer.querySelectorAll(".shot-dot-g").forEach((g) => {
      g.classList.toggle("selected", Number(g.dataset.shotIndex) === current);
    });
  }

  // 필터 칩을 누를 때마다 dot/요약 배너를 통째로 다시 그린다 - 개수가 많아야 수십 개라 매번 innerHTML을
  // 갈아끼워도 체감 지연이 없다.
  function renderDots() {
    shots = allShots.filter((s) => shotMatchesFilter(s, filterState));
    dotsLayer.innerHTML = shots.map((s, i) => shotDotSvg(s, i, colors, m)).join("");
    summaryEl.innerHTML = xgBannerHtml(shots, m);
    dotsLayer.querySelectorAll(".shot-dot-g").forEach((g) => {
      g.addEventListener("click", () => show(Number(g.dataset.shotIndex)));
    });
    detailEl.style.display = shots.length ? "" : "none";
    if (shots.length) show(0);
  }

  section.querySelectorAll("[data-shot-half-filter] [data-half]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterState.half = btn.dataset.half;
      section.querySelectorAll("[data-shot-half-filter] [data-half]").forEach((b) => b.classList.toggle("active", b === btn));
      renderDots();
    });
  });
  section.querySelectorAll("[data-shot-outcome-filter] [data-outcome]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterState.outcome = btn.dataset.outcome;
      section.querySelectorAll("[data-shot-outcome-filter] [data-outcome]").forEach((b) => b.classList.toggle("active", b === btn));
      renderDots();
    });
  });

  detailEl.querySelector(".shot-detail-prev").addEventListener("click", () => show(current - 1));
  detailEl.querySelector(".shot-detail-next").addEventListener("click", () => show(current + 1));

  renderDots();
}

function renderStatistics(m) {
  const hasStats = m.statistics && m.statistics.length >= 2;
  const statsHome = hasStats ? m.statistics.find((s) => s.teamId === m.homeTeam.id)?.stats || {} : {};
  const statsAway = hasStats ? m.statistics.find((s) => s.teamId === m.awayTeam.id)?.stats || {} : {};
  const colors = dominanceTeamColors(m);

  // 항목이 늘어나면서(Flashscore/Goal.com 보강분 포함 37개) 한 줄로 쭉 나열하면 뭐가 뭔지 찾기
  // 힘들어져서(2026-12-21 "항목별로 구분해주자" 요청), SofaScore류 앱처럼 슈팅/공격/패스/경합·수비/
  // 골키핑/기타로 소제목을 나눠 묶는다. xGOT/빅찬스/박스 안 터치/스루패스/롱패스 정확도/최전방 패스/
  // xA/경합 승리/태클 성공률/슈팅 유발 실책/실점 차단은 빅5리그/에레디비지에/J1리그에 한해
  // Flashscore(livescore.in, matchDetail.js의 fillFromFlashscoreRich)로 채운 값이고, 거길 못 찾은
  // 경기는 역습/공중볼 경합만 Goal.com(fillFromGoalStats)으로 대신 채운다 - 값이 없으면 statRow가
  // 알아서 그 행을 생략하니 그룹 제목만 떠 있는 일은 없다(그룹 전체가 비면 그룹째로 안 보임).
  const STAT_GROUPS = [
    [
      "슈팅",
      [
        ["점유율", "possession"],
        ["xG", "xg"],
        ["xGOT", "xgot"],
        ["슈팅", "shotsTotal"],
        ["유효 슈팅", "shotsOnGoal"],
        ["빗나간 슈팅", "shotsOffGoal"],
        ["막힌 슈팅", "blockedShots"],
        ["박스 안 슈팅", "shotsInsideBox"],
        ["박스 밖 슈팅", "shotsOutsideBox"],
        ["골대", "hitWoodwork"],
      ],
    ],
    [
      "공격",
      [
        ["빅찬스", "bigChances"],
        ["상대 박스 안 터치", "touchesInBox"],
        ["역습", "counterAttacks"],
        ["코너킥", "corners"],
        ["오프사이드", "offsides"],
      ],
    ],
    [
      "패스",
      [
        ["총 패스", "totalPasses"],
        ["정확한 패스", "passesAccurate"],
        ["패스 성공률", "passAccuracy"],
        ["롱패스 정확도", "longBallAccuracy"],
        ["최전방 패스", "finalThirdEntries"],
        ["크로스", "crosses"],
        ["스로인", "throwIns"],
        ["스루패스", "throughBalls"],
        ["기대도움(xA)", "xa"],
      ],
    ],
    [
      "경합·수비",
      [
        ["경합 승리", "duelsWon"],
        ["공중볼 경합 승", "aerialDuelsWon"],
        ["태클 성공률", "tackleSuccess"],
        ["클리어런스", "clearances"],
        ["인터셉트", "interceptions"],
        ["슈팅 유발 실책", "errorsLeadingToShot"],
        ["수비 실책", "defensiveErrors"],
      ],
    ],
    ["골키핑", [["선방", "saves"], ["실점 차단", "goalsPrevented"], ["골킥", "goalKicks"]]],
    [
      "기타",
      [
        ["파울", "fouls"],
        ["프리킥", "freeKicks"],
        ["경고", "yellowCards"],
        ["퇴장", "redCards"],
      ],
    ],
  ];

  const groupsHtml = STAT_GROUPS.map(([title, items]) => {
    const groupRows = items.map(([label, key]) => statRow(label, m.homeTeam, m.awayTeam, statsHome, statsAway, key, colors)).join("");
    if (!groupRows.trim()) return "";
    return `<div class="stat-group"><h4 class="stat-group-title">${title}</h4>${groupRows}</div>`;
  }).join("");

  const statsBlock = groupsHtml.trim()
    ? `<div class="team-section"><h3 class="team-section-title">경기 스탯</h3>${groupsHtml}${renderDominance(m, statsHome, statsAway)}</div>`
    : "";
  const shotMapBlock = renderShotMap(m);
  const analysisBlock = m.status === "FINISHED" ? renderMatchAnalysisSections(m, statsHome, statsAway) : "";

  const combined = statsBlock + shotMapBlock + analysisBlock;
  return combined.trim() ? combined : "";
}

// ---------- 경기 분석 섹션 (2026-11-24 요청 - "경기 분석 탭 하나 만들고 전체적으로 꼼꼼하고
// 상세하게 분석해줘", 2026-12-21 "분석이랑 통계랑 합치자" 요청으로 통계 탭 안으로 흡수됨) ----------
// 여기 있는 모든 문장은 이미 실제로 받아온 값(통계/골·카드·교체 이벤트 분/전후반 스코어/포메이션/
// 선수 평점)을 그대로 서술로 바꾼 것뿐이다 - API-Football이 안 주는 압박강도·점유 구역 등은
// renderStatistics 위쪽 주석(STAT_KEY_MAP)에 이미 적어뒀듯 재현 불가라 지어내지 않는다. 특히
// "전반에 어디가 점유율을 지배했는지"는 API가 전후반을 나눠서 점유율을 주지 않아 사실 그대로는 알
// 수 없다 - 대신 실제로 전후반이 나뉘어 있는 유일한 데이터인 "전후반 스코어"로 득점 흐름만 사실대로
// 보여준다(추측 섞인 점유율 숫자를 지어내지 않는다).

function teamAverageRating(lineup) {
  const ratings = (lineup?.startXI || []).map((p) => p.rating).filter((r) => typeof r === "number");
  if (!ratings.length) return null;
  return ratings.reduce((a, b) => a + b, 0) / ratings.length;
}

// 통계 탭의 "매치 도미넌스" 종합 지수 하나만으론 "슈팅은 어디가 많았는지" 같은 구체적인 질문에
// 답이 안 된다 - 항목별로 누가 앞섰는지 한 줄씩 풀어서 보여준다.
const STAT_COMPARE_DEFS = [
  ["점유율", "possession", "%"],
  ["슈팅", "shotsTotal", "회"],
  ["유효 슈팅", "shotsOnGoal", "회"],
  ["코너킥", "corners", "회"],
  ["패스 성공률", "passAccuracy", "%"],
  ["xG(기대득점)", "xg", ""],
];

function statComparisonNarrative(statsHome, statsAway, homeName, awayName) {
  const lines = [];
  for (const [label, key, unit] of STAT_COMPARE_DEFS) {
    const h = parseFloat(statsHome[key]);
    const a = parseFloat(statsAway[key]);
    if (!Number.isFinite(h) && !Number.isFinite(a)) continue;
    const hv = Number.isFinite(h) ? h : 0;
    const av = Number.isFinite(a) ? a : 0;
    if (hv === av) {
      lines.push(`${label}은(는) ${hv}${unit}로 동일했어요.`);
      continue;
    }
    const leaderName = hv > av ? homeName : awayName;
    lines.push(`${label}: ${homeName} ${hv}${unit} : ${awayName} ${av}${unit} — ${leaderName}이(가) 앞섰어요.`);
  }
  return lines;
}

const MATCH_FLOW_ICON = { goal: "⚽", yellow: "🟨", red: "🟥", sub: "🔄" };

// 골·카드·교체를 분 순서로 합쳐서 하나의 타임라인으로 보여준다 - "경기 전체 판도"를 추측성 문장
// 없이도 실제로 일어난 순서 그대로 보여주는 방식.
function matchFlowTimelineHtml(m) {
  const homeId = m.homeTeam.id;
  const teamTag = (teamId) => (teamId === homeId ? m.homeTeam.shortName || m.homeTeam.name : m.awayTeam.shortName || m.awayTeam.name);
  const events = [
    ...(m.goalEvents || []).map((g) => ({
      minute: eventMinute(g),
      teamId: g.teamId,
      icon: MATCH_FLOW_ICON.goal,
      text: `[${teamTag(g.teamId)}] ${g.scorer} 득점${g.penalty ? " (PK)" : ""}${g.ownGoal ? " (자책골)" : ""}${g.assist ? ` · 도움 ${g.assist}` : ""}`,
    })),
    ...(m.cardEvents || []).map((c) => ({
      minute: eventMinute(c),
      teamId: c.teamId,
      icon: c.red ? MATCH_FLOW_ICON.red : MATCH_FLOW_ICON.yellow,
      text: `[${teamTag(c.teamId)}] ${c.player} ${c.red ? "퇴장" : "경고"}`,
    })),
    ...(m.substitutions || []).map((s) => ({
      minute: eventMinute(s),
      teamId: s.teamId,
      icon: MATCH_FLOW_ICON.sub,
      text: `[${teamTag(s.teamId)}] ${s.playerOut} → ${s.playerIn} 교체`,
    })),
  ].sort((a, b) => a.minute - b.minute);

  if (!events.length) return "";
  return `
    <div class="match-flow-list">
      ${events
        .map(
          (ev) => `
        <div class="match-flow-row ${ev.teamId === homeId ? "home" : "away"}">
          <span class="match-flow-minute">${ev.minute}'</span>
          <span class="match-flow-icon">${ev.icon}</span>
          <span class="match-flow-text">${ev.text}</span>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

const PREDICTION_POS_ORDER = ["G", "D", "M", "F"];
const PREDICTION_POS_LABEL = { G: "GK", D: "DF", M: "MF", F: "FW" };

function predictionPlayerRows(players) {
  return PREDICTION_POS_ORDER.flatMap((pos) =>
    players
      .filter((p) => p.position === pos)
      .map(
        (p) => `
          <div class="lineup-pred-row">
            <span class="lineup-pred-pos">${PREDICTION_POS_LABEL[pos]}</span>
            <span class="lineup-pred-number">${p.number ?? ""}</span>
            <span class="lineup-pred-name">${escapeHtml(p.name)}</span>
            <span class="lineup-pred-rating">${p.rating}</span>
          </div>
        `
      )
  ).join("");
}

// 경기예측 탭의 읽기 전용 폴백(구버전 캐시 응답 등 m.lineupPrediction.pool이 없을 때만 씀) -
// 2026-12-18에 좌우 분할 피치+포메이션/전술 시뮬레이터로 확장되기 전의 원래 구현.
function renderLineupPredictionReadOnly(m) {
  const pred = m.lineupPrediction;
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const { home, away, winProb, expectedGoals, topScorelines } = pred;

  return `
    <div class="ai-section ai-prediction">
      <div class="ai-section-title">🔮 승부예측</div>
      <div class="prediction-bar">
        <div class="prediction-seg home" style="width:${winProb.home}%">${winProb.home}%</div>
        <div class="prediction-seg draw" style="width:${winProb.draw}%">${winProb.draw}%</div>
        <div class="prediction-seg away" style="width:${winProb.away}%">${winProb.away}%</div>
      </div>
      <p class="match-analysis-text">예상 스코어 ${expectedGoals.home.toFixed(1)} - ${expectedGoals.away.toFixed(1)} (${escapeHtml(homeName)} vs ${escapeHtml(awayName)})</p>
      <p class="match-analysis-text">가장 유력한 스코어: ${topScorelines.map((s) => `${s.home}-${s.away} (${s.pct}%)`).join(", ")}</p>
    </div>
    <div class="team-section">
      <h3 class="team-section-title">👤 선수 능력치 (100점 만점, 참고용)</h3>
      <div class="lineup-pred-teams">
        <div class="lineup-pred-team">
          <div class="lineup-pred-team-title">${escapeHtml(homeName)}${home.formation ? ` (${escapeHtml(home.formation)})` : ""}</div>
          ${predictionPlayerRows(home.players)}
        </div>
        <div class="lineup-pred-team">
          <div class="lineup-pred-team-title">${escapeHtml(awayName)}${away.formation ? ` (${escapeHtml(away.formation)})` : ""}</div>
          ${predictionPlayerRows(away.players)}
        </div>
      </div>
      <p class="match-analysis-text">※ 선수 능력치는 팀 시즌 기록과 개인 득점/도움 기여도로 추정한 참고용 수치이며, 실제 스카우팅 데이터가 아닙니다.</p>
    </div>
  `;
}

const LP2_FORMATION_KEYS = Object.keys(FORMATIONS);
const LP2_SLIDER_DEFS = [
  ["line", "라인 높이", "올리면 공격 ↑, 대신 뒷공간 허용 ↑"],
  ["press", "압박 강도", "올리면 공격·수비 모두 소폭 ↑"],
  ["width", "공격 폭", "적당히 넓힐 때 가장 효과적"],
  ["tempo", "템포", "올리면 공격 ↑"],
];

// 경기예측 탭(2026-12-19 최초 구현, 2026-12-18 좌우 분할 피치+포메이션/전술 슬라이더+선수 교체
// 시뮬레이터로 확장) - 라인업 발표 후에만 의미가 있고(lib/lineupPrediction.js가 백엔드에서 이미
// ready 여부를 판단해 보내줌), 바텀탭 AI분석의 승부예측 바(.prediction-bar/.prediction-seg)와
// 톤앤매너를 맞추려고 같은 CSS 클래스를 재사용한다. 실제 "발표된 라인업"은 초기 상태일 뿐, 사용자가
// 포메이션/전술/선수를 바꿔보면 그 자리에서(frontend/js/lineupPredictionSim.js, 전부 클라이언트
// 계산) 다시 계산된다 - 서버에 저장되지 않고 탭을 벗어나면 초기화된다.
function renderLineupPrediction(m) {
  const pred = m.lineupPrediction;
  if (!pred?.ready) {
    return '<div class="empty-state">라인업이 발표되면 선수 능력치 기반 예측을 볼 수 있어요.</div>';
  }
  if (!pred.pool) return renderLineupPredictionReadOnly(m);

  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;

  const sideControls = (side, name) => `
    <div class="lineup-pred-team" data-lp2-side="${side}">
      <div class="lineup-pred-team-title">${escapeHtml(name)}</div>
      <div class="lp2-formation-row" data-lp2-side="${side}">
        ${LP2_FORMATION_KEYS.map((f) => `<button type="button" class="lp2-formation-btn" data-side="${side}" data-formation="${f}">${f}</button>`).join("")}
      </div>
      <div class="lp2-sliders">
        ${LP2_SLIDER_DEFS.map(
          ([key, label, hint]) => `
          <div class="lp2-slider-row">
            <label>${label}</label>
            <input type="range" min="0" max="100" step="5" value="50" data-side="${side}" data-slider="${key}" aria-label="${label}" />
            <output data-side="${side}" data-slider-output="${key}">50</output>
          </div>
          <small class="lp2-slider-hint">${hint}</small>
        `
        ).join("")}
      </div>
      <div class="lp2-slot-table" id="lp2-slots-${side}"></div>
    </div>
  `;

  return `
    <div id="lp2-root">
      <div class="ai-section ai-prediction">
        <div class="ai-section-title">🔮 승부예측</div>
        <div class="prediction-bar">
          <div class="prediction-seg home" id="lp2-seg-home"></div>
          <div class="prediction-seg draw" id="lp2-seg-draw"></div>
          <div class="prediction-seg away" id="lp2-seg-away"></div>
        </div>
        <p class="match-analysis-text" id="lp2-xg-text"></p>
        <p class="match-analysis-text" id="lp2-scorelines-text"></p>
      </div>

      <div class="lp2-pitch-wrap">
        <div class="lp2-pitch-tags">
          <span class="lp2-pitch-tag home">${crestImg(m.homeTeam, "team-crest")}${escapeHtml(homeName)}</span>
          <span class="lp2-pitch-tag away">${escapeHtml(awayName)}${crestImg(m.awayTeam, "team-crest")}</span>
        </div>
        <svg id="lp2-pitch-svg" class="lp2-pitch-svg" viewBox="0 0 105 68" preserveAspectRatio="xMidYMid meet"></svg>
      </div>

      <div class="lineup-pred-teams lp2-controls">
        ${sideControls("home", homeName)}
        ${sideControls("away", awayName)}
      </div>

      <p class="match-analysis-text lp2-disclaimer">⚠ 포메이션/전술/선수 교체는 가상의 시뮬레이션이며 실제 경기 예측이 아니에요 - 탭을 벗어나면 초기화돼요. 선수 능력치는 팀 시즌 기록과 개인 득점/도움 기여도로 추정한 참고용 수치입니다.</p>
    </div>
  `;
}

function lp2PitchLinesSvg() {
  return `
    <rect x="0.3" y="0.3" width="104.4" height="67.4" class="lp2-pitch-line-rect" />
    <line x1="52.5" y1="0.3" x2="52.5" y2="67.7" class="lp2-pitch-line" />
    <circle cx="52.5" cy="34" r="9.15" class="lp2-pitch-line" />
    <rect x="0.3" y="13.84" width="16.5" height="40.32" class="lp2-pitch-line" />
    <rect x="88.2" y="13.84" width="16.5" height="40.32" class="lp2-pitch-line" />
  `;
}

function lp2TokenSvg(p, mirror) {
  const x = mirror ? 105 - p.x : p.x;
  const y = p.y;
  const lastName = p.name.split(" ").slice(-1)[0];
  const cls = mirror ? "away" : "home";
  return `
    <g class="lp2-tok ${cls}${p.makeshift ? " makeshift" : ""}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})">
      <path d="M -3.2,-1.4 L -2.1,-2.6 L -1.0,-2.9 L 0,-2.3 L 1.0,-2.9 L 2.1,-2.6 L 3.2,-1.4 L 2.5,-0.5 L 2.6,2.9 L -2.6,2.9 L -2.5,-0.5 Z" class="lp2-tok-circle" />
      <text y="1.3" class="lp2-tok-number">${p.number ?? ""}</text>
      <text y="-3.7" class="lp2-tok-rating">${p.rating}</text>
      <rect x="-7.6" y="3.7" width="15.2" height="3.4" rx="1.6" class="lp2-tok-name-bg" />
      <text y="6.1" class="lp2-tok-name">${escapeHtml(lastName)}</text>
    </g>
  `;
}

function lp2BuildPitchSvgInner(homeXI, awayXI) {
  return lp2PitchLinesSvg() + homeXI.map((p) => lp2TokenSvg(p, false)).join("") + awayXI.map((p) => lp2TokenSvg(p, true)).join("");
}

function lp2BuildSlotRowsHtml(xi, allPlayers) {
  return xi
    .map((p, i) => {
      const bucket = p.position;
      const options = allPlayers
        .filter((q) => q.position === bucket || String(q.id) === String(p.id))
        .slice()
        .sort((a, b) => b.rating - a.rating);
      const optionsHtml = options
        .map(
          (q) =>
            `<option value="${q.id}" ${String(q.id) === String(p.id) ? "selected" : ""}>${q.inStartXI ? "" : "(벤치) "}${q.number ?? ""} ${escapeHtml(q.name)} · ${q.rating}</option>`
        )
        .join("");
      return `
        <div class="lineup-pred-row">
          <span class="lineup-pred-pos">${PREDICTION_POS_LABEL[bucket] || bucket}</span>
          <select class="lp2-slot-select" data-slot-index="${i}">${optionsHtml}</select>
          <span class="lineup-pred-rating">${p.rating}</span>
        </div>
      `;
    })
    .join("");
}

// 백엔드가 알려준 발표된 라인업의 실제 포지션 구성(G/D/M/F 인원수)과 정확히 일치하는 포메이션 프리셋을
// 찾아 초기 상태로 쓴다 - 못 찾으면(아주 드문 구성) "4-3-3"으로 시작(이후 assignFormation이 소집
// 명단에서 알아서 채운다).
function lp2MatchFormationKey(sidePool) {
  const counts = { G: 0, D: 0, M: 0, F: 0 };
  sidePool.players.filter((p) => p.inStartXI).forEach((p) => (counts[p.position] = (counts[p.position] || 0) + 1));
  for (const [key, cols] of Object.entries(FORMATIONS)) {
    const need = { G: 0, D: 0, M: 0, F: 0 };
    cols.forEach(([b, c]) => (need[b] += c));
    if (need.G === counts.G && need.D === counts.D && need.M === counts.M && need.F === counts.F) return key;
  }
  return "4-3-3";
}

// renderLineupPrediction(m)이 그린 정적 뼈대(포메이션 버튼/슬라이더/빈 피치·표 컨테이너)에 실제
// 상호작용을 붙인다 - 상태(포메이션/슬라이더/선수 교체)는 이 함수의 클로저 안에만 있고 어디에도
// 저장되지 않아, 탭을 벗어났다 다시 들어오면(renderMatchDetail이 다시 호출되며) 발표된 라인업
// 그대로 리셋된다.
function initLineupPredictionSim(container, m) {
  const rootEl = container.querySelector("#lp2-root");
  if (!rootEl) return;
  const pool = m.lineupPrediction?.pool;
  if (!pool) return;

  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;

  const state = {
    home: { formation: lp2MatchFormationKey(pool.home), sliders: { ...DEFAULT_SLIDERS } },
    away: { formation: lp2MatchFormationKey(pool.away), sliders: { ...DEFAULT_SLIDERS } },
  };
  const startIds = (side) => pool[side].players.filter((p) => p.inStartXI).map((p) => p.id);
  state.home.xi = assignFormation(pool.home.players, startIds("home"), state.home.formation);
  state.away.xi = assignFormation(pool.away.players, startIds("away"), state.away.formation);

  function renderPitch() {
    rootEl.querySelector("#lp2-pitch-svg").innerHTML = lp2BuildPitchSvgInner(state.home.xi, state.away.xi);
  }

  function renderSlots(side) {
    const containerEl = rootEl.querySelector(`#lp2-slots-${side}`);
    containerEl.innerHTML = lp2BuildSlotRowsHtml(state[side].xi, pool[side].players);
    containerEl.querySelectorAll("select[data-slot-index]").forEach((sel) => {
      sel.addEventListener("change", () => onSlotChange(side, Number(sel.dataset.slotIndex), sel.value));
    });
  }

  function renderResult() {
    const result = recompute({
      homeXI: state.home.xi,
      awayXI: state.away.xi,
      homeTeamStrength: pool.home.strength,
      awayTeamStrength: pool.away.strength,
      avgFor: pool.avgFor,
      homeSliders: state.home.sliders,
      awaySliders: state.away.sliders,
    });
    const segHome = rootEl.querySelector("#lp2-seg-home");
    const segDraw = rootEl.querySelector("#lp2-seg-draw");
    const segAway = rootEl.querySelector("#lp2-seg-away");
    segHome.style.width = `${result.winProb.home}%`;
    segHome.textContent = `${result.winProb.home}%`;
    segDraw.style.width = `${result.winProb.draw}%`;
    segDraw.textContent = `${result.winProb.draw}%`;
    segAway.style.width = `${result.winProb.away}%`;
    segAway.textContent = `${result.winProb.away}%`;
    rootEl.querySelector("#lp2-xg-text").textContent =
      `예상 스코어 ${result.expectedGoals.home.toFixed(1)} - ${result.expectedGoals.away.toFixed(1)} (${homeName} vs ${awayName})`;
    rootEl.querySelector("#lp2-scorelines-text").textContent =
      `가장 유력한 스코어: ${result.topScorelines.map((s) => `${s.home}-${s.away} (${s.pct}%)`).join(", ")}`;
  }

  function onFormationChange(side, formationKey) {
    state[side].formation = formationKey;
    state[side].xi = assignFormation(pool[side].players, state[side].xi.map((p) => p.id), formationKey);
    rootEl.querySelectorAll(`.lp2-formation-btn[data-side="${side}"]`).forEach((b) => {
      b.classList.toggle("active", b.dataset.formation === formationKey);
    });
    renderPitch();
    renderSlots(side);
    renderResult();
  }

  function onSlotChange(side, slotIndex, newPlayerId) {
    const newPlayer = pool[side].players.find((p) => String(p.id) === String(newPlayerId));
    if (!newPlayer) return;
    const xi = state[side].xi;
    const oldSlot = xi[slotIndex];
    const swapIndex = xi.findIndex((p, i) => i !== slotIndex && String(p.id) === String(newPlayerId));
    if (swapIndex > -1) {
      xi[swapIndex] = { ...oldSlot, x: xi[swapIndex].x, y: xi[swapIndex].y, position: xi[swapIndex].position };
    }
    xi[slotIndex] = { ...newPlayer, x: oldSlot.x, y: oldSlot.y, position: oldSlot.position };
    renderPitch();
    renderSlots(side);
    renderResult();
  }

  function onSliderChange(side, key, value) {
    state[side].sliders[key] = Number(value);
    rootEl.querySelector(`output[data-side="${side}"][data-slider-output="${key}"]`).textContent = value;
    renderResult();
  }

  rootEl.querySelectorAll(".lp2-formation-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.formation === state[btn.dataset.side].formation);
    btn.addEventListener("click", () => onFormationChange(btn.dataset.side, btn.dataset.formation));
  });
  rootEl.querySelectorAll("input[data-slider]").forEach((inp) => {
    inp.addEventListener("input", () => onSliderChange(inp.dataset.side, inp.dataset.slider, inp.value));
  });

  renderPitch();
  renderSlots("home");
  renderSlots("away");
  renderResult();
}

// statsHome/statsAway는 호출부(renderStatistics)가 이미 계산해둔 걸 그대로 받는다 - 중복 조회 방지.
function renderMatchAnalysisSections(m, statsHome, statsAway) {
  const homeName = m.homeTeam.shortName || m.homeTeam.name;
  const awayName = m.awayTeam.shortName || m.awayTeam.name;
  const sections = [];

  // 1) 전술 운영 - 포메이션(tacticalNote), 교체 횟수, 선발 평균 평점. 전부 실제로 받아온 값이고,
  // "왜" 그런 교체를 했는지 같은 의도 해석은 하지 않는다(API에 없는 정보).
  const homeLineup = m.lineups?.find((l) => l.teamId === m.homeTeam.id);
  const awayLineup = m.lineups?.find((l) => l.teamId === m.awayTeam.id);
  const homeSubs = (m.substitutions || []).filter((s) => s.teamId === m.homeTeam.id).length;
  const awaySubs = (m.substitutions || []).filter((s) => s.teamId === m.awayTeam.id).length;
  const homeAvgRating = teamAverageRating(homeLineup);
  const awayAvgRating = teamAverageRating(awayLineup);

  const tacticsLines = [];
  if (m.tacticalNote) tacticsLines.push(m.tacticalNote);
  if (homeSubs || awaySubs) tacticsLines.push(`선수 교체는 ${homeName} ${homeSubs}회, ${awayName} ${awaySubs}회 있었어요.`);
  if (homeAvgRating != null && awayAvgRating != null) {
    tacticsLines.push(`선발 평균 평점은 ${homeName} ${homeAvgRating.toFixed(1)} : ${awayName} ${awayAvgRating.toFixed(1)}이었어요.`);
  }
  if (tacticsLines.length) {
    sections.push(
      `<div class="team-section"><h3 class="team-section-title">🧩 전술 운영</h3><p class="match-analysis-text">${tacticsLines.join(" ")}</p></div>`
    );
  }

  // 2) 전후반 득점 흐름 - API가 전후반 점유율/슈팅을 따로 안 줘서, 실제로 전후반이 나뉘어 있는
  // 유일한 수치인 스코어로만 흐름을 짚는다.
  const ht = m.score.halfTime;
  const ft = m.score.fullTime;
  if (ht && ht.home != null && ft.home != null) {
    const homeSecond = ft.home - ht.home;
    const awaySecond = ft.away - ht.away;
    sections.push(`
      <div class="team-section">
        <h3 class="team-section-title">⏱ 전후반 득점 흐름</h3>
        <p class="match-analysis-text">전반 ${ht.home}-${ht.away}, 후반 ${homeSecond}-${awaySecond}로 마무리됐어요(최종 ${ft.home}-${ft.away}).</p>
      </div>
    `);
  }

  // 3) 경기 지배력 - 항목별 비교 문장만 서술한다. "매치 도미넌스" 종합 지수/시간대 그래프
  // (renderDominance)는 바로 위 통계 막대 블록에서 이미 한 번 보여줬으니 여기서 또 그리지 않는다
  // (2026-12-21 "분석이랑 통계랑 합치자" 요청 전까진 서로 다른 탭이라 중복이 안 보였다).
  if (Object.keys(statsHome).length || Object.keys(statsAway).length) {
    const narrative = statComparisonNarrative(statsHome, statsAway, homeName, awayName);
    if (narrative.length) {
      sections.push(`
        <div class="team-section">
          <h3 class="team-section-title">📊 경기 지배력</h3>
          ${narrative.map((l) => `<p class="match-analysis-text">${l}</p>`).join("")}
        </div>
      `);
    }
  }

  // 4) 경기 흐름 타임라인
  const timelineHtml = matchFlowTimelineHtml(m);
  if (timelineHtml) {
    sections.push(`<div class="team-section"><h3 class="team-section-title">📈 경기 흐름</h3>${timelineHtml}</div>`);
  }

  return sections.join("");
}

// grid는 API-Football이 주는 "row:col" 좌표. 팀별로 자기 진영 골라인 쪽에서 하프라인 쪽으로
// row가 커지도록 배치하고, 같은 row 안에서는 col 순서대로 좌우 균등 배치한다.
function layoutSide(startXI) {
  const rows = new Map();
  startXI.forEach((p) => {
    if (!p.grid) return;
    const [row] = p.grid.split(":").map(Number);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(p);
  });
  return rows;
}

// 한 화면 공유 피치(양 팀이 하프라인을 두고 마주보는 모양) 배경 라인. 팀 크레스트 이미지와 달리
// 우리가 직접 그린 벡터라 투명 배경이 100% 보장돼서 예전처럼 얼룩이 생길 걱정이 없다.
const PITCH_LINES_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<g fill="none" stroke="#ffffff" stroke-width="0.7" opacity="0.14">` +
    `<rect x="2" y="2" width="96" height="96"/>` +
    `<path d="M22 98 L22 85 L78 85 L78 98"/>` +
    `<path d="M38 98 L38 92 L62 92 L62 98"/>` +
    `<path d="M22 2 L22 15 L78 15 L78 2"/>` +
    `<path d="M38 2 L38 8 L62 8 L62 2"/>` +
    `<line x1="2" y1="50" x2="98" y2="50"/>` +
    `<circle cx="50" cy="50" r="9"/>` +
    `</g>` +
    `</svg>`
);
const PITCH_LINES_BG = `url("data:image/svg+xml,${PITCH_LINES_SVG}")`;

function ratingClass(rating) {
  if (rating >= 7.5) return "great";
  if (rating >= 6.5) return "ok";
  return "poor";
}

function averageAge(startXI) {
  const ages = startXI.map((p) => p.age).filter((a) => typeof a === "number");
  if (!ages.length) return null;
  return (ages.reduce((sum, a) => sum + a, 0) / ages.length).toFixed(1);
}

// 골 이벤트엔 선수 id가 없어(API-Football 이벤트 응답 자체가 이름만 줌, adapters/apiFootballAdapter.js
// normalizeGoalEvents 참고) 이름으로 대조한다 - 같은 경기 안에서 라인업과 골 이벤트가 같은 소스(API-Football
// 또는 KFA 스크랩 하나)에서 나오므로 이름 표기가 서로 어긋날 일은 없다. 자책골은 상대팀 골이라 득점
// 표시에서 제외한다(scorer 이름은 자책골 넣은 선수 본인이라 헷갈릴 수 있어서).
function playerGoalAssistCounts(playerName, goalEvents) {
  if (!playerName || !goalEvents?.length) return { goals: 0, assists: 0 };
  const goals = goalEvents.filter((g) => g.scorer === playerName && !g.ownGoal).length;
  const assists = goalEvents.filter((g) => g.assist === playerName).length;
  return { goals, assists };
}

function playerEventBadgesHtml(playerName, goalEvents) {
  const { goals, assists } = playerGoalAssistCounts(playerName, goalEvents);
  if (!goals && !assists) return "";
  const goalHtml = goals ? `<span class="lineup-event-icon goal" title="골 ${goals}개">⚽${goals > 1 ? `×${goals}` : ""}</span>` : "";
  const assistHtml = assists ? `<span class="lineup-event-icon assist" title="어시스트 ${assists}개">👟${assists > 1 ? `×${assists}` : ""}</span>` : "";
  return `<span class="lineup-event-badges">${goalHtml}${assistHtml}</span>`;
}

function pitchPlayerDot(p, x, y, ringColor, teamId, goalEvents) {
  const lastName = p.name.split(" ").slice(-1)[0];
  const ratingHtml =
    typeof p.rating === "number"
      ? `<div class="pitch-rating ${ratingClass(p.rating)}">${p.rating.toFixed(1)}</div>`
      : "";
  const subOffHtml = p.subbedOffMinute ? `<div class="pitch-sub-off">${p.subbedOffMinute}'</div>` : "";
  // 골/평점/교체시간이 사진 테두리 네 귀퉁이 중 위쪽 두 곳(평점=우상, 교체시간=좌상)을 이미 쓰고
  // 있어서, 골/어시스트 배지는 아래쪽(좌하)에 겹치지 않게 배치한다.
  const { goals, assists } = playerGoalAssistCounts(p.name, goalEvents);
  const eventBadgeHtml =
    goals || assists
      ? `<div class="pitch-event-badge" title="${goals ? `골 ${goals}개 ` : ""}${assists ? `어시스트 ${assists}개` : ""}">${goals ? "⚽" : ""}${assists ? "👟" : ""}</div>`
      : "";
  return `
    <div class="pitch-player-abs" style="left:${x}%; top:${y}%;">
      <div class="pitch-photo-wrap">
        ${subOffHtml}
        <div class="pitch-photo-ring ${p.motm ? "motm" : ""}" style="border-color:${p.motm ? "" : ringColor};" data-player-id="${p.id}">
          ${playerAvatarImg(p, teamId, "pitch-photo")}
        </div>
        ${ratingHtml}
        ${eventBadgeHtml}
      </div>
      <div class="pitch-player-name">${p.motm ? `<span class="motm-crown" title="이 경기 베스트 평점">👑</span>` : ""}${lastName}</div>
    </div>
  `;
}

// isHome이면 자기 골문(하단)에서 하프라인 쪽(위)으로, 원정이면 자기 골문(상단)에서 하프라인 쪽(아래)으로.
function renderSidePlayers(startXI, isHome, jerseyColor, gkColor, teamId, goalEvents) {
  const rows = layoutSide(startXI);
  const maxRow = Math.max(...rows.keys(), 1);
  const dots = [];

  rows.forEach((players, row) => {
    const sorted = players.slice().sort((a, b) => Number(a.grid.split(":")[1]) - Number(b.grid.split(":")[1]));
    sorted.forEach((p, i) => {
      const x = ((i + 1) / (sorted.length + 1)) * 100;
      // 하프라인 쪽 여유 공간을 넉넉히 남겨야(42~58%) 두 팀 최전방 줄 선수 사진이 겹치지 않는다.
      const y = isHome
        ? 92 - ((row - 1) / Math.max(maxRow - 1, 1)) * 34
        : 8 + ((row - 1) / Math.max(maxRow - 1, 1)) * 34;
      const color = row === 1 ? gkColor || "#f2c230" : jerseyColor || (isHome ? "#24e583" : "#5a8bff");
      dots.push(pitchPlayerDot(p, x, y, color, teamId, goalEvents));
    });
  });

  return dots.join("");
}

function benchColumn(lineup, side, goalEvents) {
  const avgAge = lineup ? averageAge(lineup.startXI) : null;
  const subs = lineup?.substitutes || [];
  return `
    <div class="pitch-bench-col ${side}">
      ${
        subs.length
          ? subs
              .map((p) => `<div class="pitch-bench-player" data-player-id="${p.id}">${p.number ?? ""} ${p.name}${playerEventBadgesHtml(p.name, goalEvents)}</div>`)
              .join("")
          : '<div class="empty-state">교체 명단 없음</div>'
      }
      <div class="pitch-side-footer">
        ${avgAge ? `<div class="pitch-stat"><b>${avgAge}세</b><span>평균 나이</span></div>` : ""}
        ${lineup?.coach ? `<div class="pitch-stat"><b>${lineup.coach}</b><span>감독</span></div>` : ""}
      </div>
    </div>
  `;
}

function renderPitch(home, away, homeTeam, awayTeam, goalEvents) {
  if (!home?.startXI?.some((p) => p.grid) && !away?.startXI?.some((p) => p.grid)) return "";

  const homeTint = home?.colors?.player || "#24e583";
  const awayTint = away?.colors?.player || "#5a8bff";
  const bgStyle =
    `background-image: radial-gradient(circle at 50% 78%, ${homeTint}1f, transparent 45%), ` +
    `radial-gradient(circle at 50% 22%, ${awayTint}1f, transparent 45%), ${PITCH_LINES_BG}; ` +
    `background-size: auto, auto, 100% 100%; background-repeat: no-repeat, no-repeat, no-repeat;`;

  return `
    <div class="pitch-shared" style="${bgStyle}">
      <div class="pitch-team-tag home">
        ${homeTeam ? crestImg(homeTeam, "team-crest") : ""}
        <span>${homeTeam?.shortName || homeTeam?.name || ""}</span>
        ${home?.formation ? `<span class="pitch-formation-tag">${home.formation}</span>` : ""}
      </div>
      <div class="pitch-team-tag away">
        ${away?.formation ? `<span class="pitch-formation-tag">${away.formation}</span>` : ""}
        <span>${awayTeam?.shortName || awayTeam?.name || ""}</span>
        ${awayTeam ? crestImg(awayTeam, "team-crest") : ""}
      </div>
      ${home ? renderSidePlayers(home.startXI, true, home.colors?.player, home.colors?.goalkeeper, homeTeam?.id, goalEvents) : ""}
      ${away ? renderSidePlayers(away.startXI, false, away.colors?.player, away.colors?.goalkeeper, awayTeam?.id, goalEvents) : ""}
    </div>
    <div class="pitch-bench-row">
      ${benchColumn(home, "home", goalEvents)}
      ${benchColumn(away, "away", goalEvents)}
    </div>
  `;
}

const POSITION_ORDER = { GK: 0, DF: 1, MF: 2, FW: 3 };

// kleague.com 폴백 라인업은 API-Football처럼 grid(row:col) 좌표가 없어서(pitchPosition은 있지만
// 좌표계가 달라 기존 세로 피치 UI로 바로 변환하기 어렵다), 피치 다이어그램 대신 포지션별로 묶은
// 간단한 리스트로 보여준다 - "라인업이 아예 안 나오는" 것보단 훨씬 낫다.
function renderSimpleLineupList(lineup, team, goalEvents) {
  if (!lineup?.startXI?.length) return "";
  const sorted = lineup.startXI.slice().sort((a, b) => (POSITION_ORDER[a.position] ?? 9) - (POSITION_ORDER[b.position] ?? 9));
  const subs = lineup.substitutes || [];
  return `
    <div class="lineup-simple-team">
      <div class="lineup-simple-header">
        ${team ? crestImg(team, "team-crest") : ""}
        <span>${team?.shortName || team?.name || ""}</span>
        ${lineup.formation ? `<span class="pitch-formation-tag">${lineup.formation}</span>` : ""}
      </div>
      <div class="lineup-simple-list">
        ${sorted
          .map(
            (p) => `
          <div class="lineup-simple-row" data-player-id="${p.id}">
            <span class="lineup-simple-num">${p.number ?? ""}</span>
            ${playerAvatarImg(p, team?.id, "lineup-simple-photo")}
            <span class="lineup-simple-name">${p.motm ? `<span class="motm-crown" title="이 경기 베스트 평점">👑</span>` : ""}${p.name}</span>
            ${playerEventBadgesHtml(p.name, goalEvents)}
            <span class="lineup-simple-pos">${p.position ?? ""}</span>
          </div>
        `
          )
          .join("")}
      </div>
      ${
        subs.length
          ? `<div class="lineup-simple-subs">${subs
              .map((p) => `<span data-player-id="${p.id}">${p.motm ? "👑 " : ""}${p.number ?? ""} ${p.name}${playerEventBadgesHtml(p.name, goalEvents)}</span>`)
              .join("")}</div>`
          : ""
      }
      ${lineup.coach ? `<div class="lineup-simple-coach">감독: ${lineup.coach}</div>` : ""}
    </div>
  `;
}

function renderLineups(m) {
  if (!m.lineups || m.lineups.length < 2) return "";
  const home = m.lineups.find((l) => l.teamId === m.homeTeam.id);
  const away = m.lineups.find((l) => l.teamId === m.awayTeam.id);
  const pitchHtml = renderPitch(home, away, m.homeTeam, m.awayTeam, m.goalEvents);
  const simpleListHtml = pitchHtml ? "" : renderSimpleLineupList(home, m.homeTeam, m.goalEvents) + renderSimpleLineupList(away, m.awayTeam, m.goalEvents);

  return `
    <div class="team-section">
      <h3 class="team-section-title">라인업</h3>
      ${pitchHtml || simpleListHtml || '<div class="empty-state">라인업 정보가 없습니다.</div>'}
      ${m.tacticalNote ? `<p class="tactical-note">💡 ${m.tacticalNote}</p>` : ""}
    </div>
  `;
}

function renderHeadToHead(h2h, m) {
  const wrap = document.getElementById("h2h-section");
  if (!wrap) return;

  if (!h2h.matches || !h2h.matches.length) {
    wrap.innerHTML = '<h3 class="team-section-title">상대전적</h3><div class="empty-state">상대전적 정보가 없습니다.</div>';
    return;
  }

  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  h2h.matches.forEach((match) => {
    const home = match.score.fullTime.home;
    const away = match.score.fullTime.away;
    if (home === null || home === undefined) return;
    const homeWasHome = match.homeTeam.id === m.homeTeam.id;
    const homeGoals = homeWasHome ? home : away;
    const awayGoals = homeWasHome ? away : home;
    if (homeGoals > awayGoals) homeWins++;
    else if (homeGoals < awayGoals) awayWins++;
    else draws++;
  });

  wrap.innerHTML = `
    <h3 class="team-section-title">상대전적</h3>
    <div class="h2h-summary">${m.homeTeam.shortName || m.homeTeam.name} ${homeWins}승 ${draws}무 ${awayWins}패 ${m.awayTeam.shortName || m.awayTeam.name}</div>
    ${h2h.matches
      .slice(0, 5)
      .map((match) => {
        const home = match.score.fullTime.home;
        const away = match.score.fullTime.away;
        const hasScore = home !== null && home !== undefined;
        return `
          <div class="mini-match-row">
            <div class="mini-status">${new Date(match.utcDate).toLocaleDateString("ko-KR", { timeZone: KST_TIME_ZONE, year: "numeric", month: "short", day: "numeric" })}</div>
            <div class="mini-team">${crestImg(match.homeTeam, "team-crest")}<span>${match.homeTeam.shortName || match.homeTeam.name}</span></div>
            <div class="mini-score">${hasScore ? `${home}:${away}` : "vs"}</div>
            <div class="mini-team">${crestImg(match.awayTeam, "team-crest")}<span>${match.awayTeam.shortName || match.awayTeam.name}</span></div>
          </div>
        `;
      })
      .join("")}
  `;
}

// 경기 상세에서 소속 리그 순위를 바로 보여준다(2026-09-14 요청) - 표 자체는 리그 탭과 공유하는
// format.js의 standingsTablesHtml을 그대로 쓴다. 승격/강등 규정 안내 같은 리그 탭 전용 꾸밈은 뺀
// 간단한 버전 - 자세히 보고 싶으면 아래 "전체 순위 보기" 링크로 리그 탭 상세로 넘어가면 된다.
function renderMatchStandings(data, m) {
  const wrap = document.getElementById("match-standings-section");
  if (!wrap) return;

  const tablesHtml = standingsTablesHtml(data.standings || [], null, [m.homeTeam.id, m.awayTeam.id]);
  if (!tablesHtml) {
    wrap.innerHTML = '<h3 class="team-section-title">순위</h3><div class="empty-state">순위 정보가 없습니다.</div>';
    return;
  }

  wrap.innerHTML = `
    <h3 class="team-section-title">${m.competition.name} 순위</h3>
    ${tablesHtml}
    <button type="button" class="detail-action-btn" id="match-full-standings-btn">전체 순위 보기</button>
  `;
  wrap.querySelectorAll("[data-team-id]").forEach((cell) => {
    cell.addEventListener("click", () => goToTeam(cell.dataset.teamId, teamHintFromElement(cell)));
  });
  document.getElementById("match-full-standings-btn")?.addEventListener("click", () => openLeagueStandings(m.competition.code));
}

// ---------- 승부예측 (2026-11-10) ----------
// 킥오프 전까지만 제출/수정 가능 - 경기가 시작되면 서버가 거부하니(prediction.js) 프론트에서도
// 같은 기준(m.utcDate 지남 여부)으로 미리 입력창을 잠가서 헛된 제출 시도를 막는다.
function predictionInputsHtml(existing) {
  return `
    <div class="prediction-form">
      <input type="number" min="0" max="20" inputmode="numeric" class="prediction-input" id="prediction-home" value="${existing?.homeGuess ?? ""}" placeholder="-" />
      <span class="prediction-sep">:</span>
      <input type="number" min="0" max="20" inputmode="numeric" class="prediction-input" id="prediction-away" value="${existing?.awayGuess ?? ""}" placeholder="-" />
      <button type="button" class="prediction-submit-btn" id="prediction-submit-btn">${existing ? "수정하기" : "예측하기"}</button>
    </div>
  `;
}

function wirePredictionSubmit(matchId) {
  document.getElementById("prediction-submit-btn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const homeGuess = Number(document.getElementById("prediction-home").value);
    const awayGuess = Number(document.getElementById("prediction-away").value);
    if (!Number.isInteger(homeGuess) || !Number.isInteger(awayGuess) || homeGuess < 0 || awayGuess < 0) {
      alert("0 이상의 스코어를 입력해주세요.");
      return;
    }
    btn.disabled = true;
    btn.textContent = "제출 중...";
    try {
      await authFetch("/predict", { method: "POST", body: { matchId, homeGuess, awayGuess } });
      trackEvent("prediction");
      const wrap = document.getElementById("prediction-widget");
      if (wrap) {
        wrap.innerHTML = `<h3 class="team-section-title">🔮 승부예측</h3><div class="prediction-done">✅ 예측 완료: ${homeGuess} - ${awayGuess}</div>${predictionInputsHtml({ homeGuess, awayGuess })}`;
        wirePredictionSubmit(matchId);
      }
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "예측하기";
      alert(err.message);
    }
  });
}

function renderPrediction(status, m) {
  const wrap = document.getElementById("prediction-widget");
  if (!wrap) return;

  if (status.resolved) {
    const points = status.finalPoints ?? 0;
    const outcome = points >= 15 ? "🎯 정확히 적중!" : points > 0 ? "✅ 결과 적중" : "❌ 빗나감";
    wrap.innerHTML = `
      <h3 class="team-section-title">🔮 승부예측</h3>
      <div class="prediction-done">내 예측 ${status.prediction.homeGuess} - ${status.prediction.awayGuess} · ${outcome}${points > 0 ? ` (+${points}P)` : ""}</div>
    `;
    return;
  }

  if (status.state === "closed") {
    wrap.innerHTML = `
      <h3 class="team-section-title">🔮 승부예측</h3>
      <div class="prediction-done">${status.prediction ? `내 예측 ${status.prediction.homeGuess} - ${status.prediction.awayGuess} · 결과 기다리는 중` : "⏱ 예측 시간이 지났어요"}</div>
    `;
    return;
  }

  wrap.innerHTML = `<h3 class="team-section-title">🔮 승부예측</h3>${predictionInputsHtml(status.prediction)}`;
  wirePredictionSubmit(m.id);
}

// ---------- 공유용 결과 카드 (2026-11-10) ----------
// 서버(routes/shareImage.js)가 satori로 그려주는 PNG를 받아서, 가능하면 OS 공유 시트(navigator.share)로
// 바로 블로그/SNS에 보낼 수 있게 하고, 지원 안 하는 환경(대부분의 데스크톱 브라우저)에서는 새 탭에
// 열어서 길게 눌러 저장/공유하게 한다. 로그인했으면 토큰을 같이 보내 내 예측 결과도 카드에 얹는다
// (<img> 태그로는 Authorization 헤더를 못 보내서 fetch로 받아와 blob으로 바꾼 뒤 보여준다).
async function shareMatchCard(matchId, btn, mode = "post") {
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "카드 만드는 중...";
  try {
    const token = getToken();
    const res = await fetch(`${API}/share/match/${matchId}.png?mode=${mode}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error("아직 결과 카드를 만들 수 없는 경기예요.");
    const blob = await res.blob();
    trackEvent("share_match_card");

    const file = new File([blob], `pitchpro-${matchId}.png`, { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "PITCH PRO" });
    } else {
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (err) {
    if (err?.name !== "AbortError") alert(err.message || "결과 카드를 만들지 못했어요.");
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

// "45+2"처럼 추가시간 표기가 섞여 있어도 실제 시간 순으로 정렬되도록, 추가시간은 소수점으로 얹는다
// (본 시간 45분 골보다 45+2분 골이 항상 뒤로 오게).
function parseMinuteValue(minute) {
  const [base, extra] = String(minute).split("+").map(Number);
  return (base || 0) + (extra ? extra / 100 : 0);
}

// 리그별로 라인업/스탯 데이터 형태가 들쭉날쭉해서(K리그2 일부 경기는 포메이션은 있는데 선수 좌표가
// 없는 등) 특정 경기에서 렌더링이 예외를 던지면, 그게 전체 상세 페이지 렌더링(템플릿 리터럴 하나로
// 이어져 있음)을 통째로 실패시켜서 화면이 "튕기는" 것처럼 보일 수 있었다. 섹션별로 감싸서 하나가
// 실패해도 나머지는 정상적으로 보이게 한다.
function safeRender(fn, fallback) {
  try {
    return fn();
  } catch (err) {
    console.error("section render failed:", err);
    return fallback;
  }
}

// 국가대표 경기는 FIFA 랭킹, 클럽 경기는 소속 리그 순위를 스코어보드 팀 이름 아래 같은 자리에
// 보여준다(2026-10-11 사용자 요청). 둘 다 없으면(순수 토너먼트 등) 아무것도 안 보여준다. 리그
// 순위는 지난 갱신 대비 등락(positionChange, src/scheduled/refreshApiFootballStandings.js가 계산)이
// 있으면 ▲▼로 같이 표시한다.
function scoreboardRankBadgeHtml(team) {
  if (team.fifaRanking) return `<div class="scoreboard-fifa-rank">FIFA ${team.fifaRanking}위</div>`;
  if (!team.leaguePosition) return "";
  const change = team.leaguePositionChange;
  const changeHtml =
    change > 0
      ? `<span class="scoreboard-rank-change up">▲${change}</span>`
      : change < 0
      ? `<span class="scoreboard-rank-change down">▼${Math.abs(change)}</span>`
      : "";
  return `<div class="scoreboard-fifa-rank">리그 ${team.leaguePosition}위 ${changeHtml}</div>`;
}

function renderMatchDetail(m) {
  // 목록 캐시로 먼저 그린 뒤(라인업/스탯 없음) 전체 조회가 끝나 다시 그릴 때, 그 사이 사용자가
  // "라인업"/"통계" 등으로 탭을 옮겨놨으면 그대로 유지한다 - 예전엔 매번 무조건 "정보" 탭으로
  // 리셋돼서, 로딩 딜레이 동안 라인업 탭을 눌러도 데이터가 도착하는 순간 정보 탭으로 튕겨나갔다.
  // 다른 경기로 넘어온 경우(id가 다름)는 지금처럼 "정보"부터 보여주는 게 맞다.
  const isSameMatch = state.detailMatchId === m.id;
  const previousActiveTab = pendingDetailTab || (isSameMatch ? el.detailContent.querySelector(".team-tab-btn.active")?.dataset.detailTab : null);
  state.detailMatchId = m.id;

  // 리그 탭(leagues.js의 LEAGUE_GROUPS.theme)과 같은 매핑 - 경기 상세도 그 리그 경기면 같은 테마
  // 배경이 자동으로 켜진다(2026-08-28/29 사용자 요청, 버튼 없이 "보고 있는 리그" 기준 자동 적용).
  // match-detail-content는 매 렌더마다 innerHTML이 통째로 갈리니, data-theme는 그 밖의 뷰 루트
  // (#view-detail)에 얹어야 렌더할 때마다 사라지지 않는다 - el.detailView/el.themeEmblem 참고.
  const leagueTheme = LEAGUE_THEME_BY_CODE.get(m.competition.code) || null;
  if (el.detailView) {
    if (leagueTheme) el.detailView.dataset.theme = leagueTheme;
    else delete el.detailView.dataset.theme;
  }
  if (el.themeEmblem) {
    if (leagueTheme && m.competition.emblem) el.themeEmblem.src = m.competition.emblem;
    else el.themeEmblem.removeAttribute("src");
  }

  const isLive = LIVE_STATUSES.has(m.status) && !m.dataStale;
  const isFinished = m.status === "FINISHED";
  const home = m.score.fullTime.home;
  const away = m.score.fullTime.away;
  const hasScore = home !== null && home !== undefined;

  // 킥오프 전 경기는 "몇시 예정" 대신 실시간으로 줄어드는 카운트다운을 보여준다(2026-12-20 요청 -
  // "오후 11시 경기면 06:51:10 이런식으로 카운팅"). 시각 자체는 그대로 두고 그 옆/아래에 덧붙이며,
  // 실제 초 단위 갱신은 renderMatchDetail 맨 아래 wireKickoffCountdown()이 DOM 삽입 후 담당한다.
  const isUpcoming = !m.dataStale && !isLive && !isFinished && m.status !== "TIME_TBD";
  const statusClass = m.dataStale ? "stale" : isLive ? "live" : isFinished ? "finished" : "";
  const statusText = m.dataStale
    ? "⏱ 업데이트 지연"
    : isLive
    ? `🟢 ${liveMinuteLabel(m.status, getDisplayElapsed(m.id, m.elapsed, m.extraElapsed), m.extraElapsed)}`
    : isFinished
    ? "경기 종료"
    : m.status === "TIME_TBD"
    ? STATUS_KO.TIME_TBD
    : `${new Date(m.utcDate).toLocaleString("ko-KR", { timeZone: KST_TIME_ZONE })} 예정`;

  const ht = m.score.halfTime;
  const htHtml =
    ht && ht.home !== null && ht.home !== undefined
      ? `<div class="detail-halftime">전반전 ${ht.home} : ${ht.away}</div>`
      : "";

  const goalsHtml = (m.goalEvents || []).length
    ? `<div class="team-section">
        <h3 class="team-section-title">득점자</h3>
        ${m.goalEvents
          .slice()
          .sort((a, b) => parseMinuteValue(a.minute) - parseMinuteValue(b.minute))
          .map((g) => {
            const isHome = g.teamId === m.homeTeam.id;
            const line = `⚽ ${g.scorer} ${g.minute}'${g.penalty ? " (PK)" : ""}${g.ownGoal ? " (OG)" : ""}${g.assist ? ` <span class="goal-assist">(도움: ${g.assist})</span>` : ""}`;
            return `<div class="goal-scorer-row ${isHome ? "home" : "away"}">${line}</div>`;
          })
          .join("")}
      </div>`
    : "";

  const subsHtml = (m.substitutions || []).length
    ? `<div class="team-section">
        <h3 class="team-section-title">선수 교체</h3>
        ${m.substitutions
          .map((s) => {
            const isHome = s.teamId === m.homeTeam.id;
            const line = `⇄ ${s.minute}' <span class="sub-out">${s.playerOut}</span> → <span class="sub-in">${s.playerIn}</span>`;
            return `<div class="goal-scorer-row ${isHome ? "home" : "away"}">${line}</div>`;
          })
          .join("")}
      </div>`
    : "";

  const summaryText = matchSummaryText(m);
  const summaryHtml = summaryText ? `<div class="match-summary-box">📝 ${summaryText}</div>` : "";

  const momentumHtml = renderMatchMomentum(m);
  const motmHtml = motmCardHtml(m);

  const infoHtml = `
    ${summaryHtml}
    ${goalsHtml}
    ${subsHtml}
    ${momentumHtml}
    ${motmHtml}
    <div class="detail-info-grid">
      <div class="detail-info-item">
        <div class="detail-info-label">경기장</div>
        <div class="detail-info-value">${m.venue || "정보 없음"}</div>
      </div>
      <div class="detail-info-item">
        <div class="detail-info-label">대회</div>
        <div class="detail-info-value">${m.competition?.name || "-"}</div>
      </div>
      <div class="detail-info-item">
        <div class="detail-info-label">심판</div>
        <div class="detail-info-value">${(m.referees || []).map((r) => r.name).join(", ") || "정보 없음"}</div>
      </div>
    </div>
  `;

  el.detailContent.innerHTML = `
    <div class="scoreboard-card">
      <div class="scoreboard-competition">${m.competition?.name || ""}${m.matchday ? ` · ${m.matchday}` : ""}</div>
      <div class="scoreboard-teams">
        <div class="scoreboard-team" data-team-id="${m.homeTeam.id}">
          ${crestImg(m.homeTeam, "scoreboard-crest")}
          <div class="scoreboard-team-name">${m.homeTeam.name}</div>
          ${scoreboardRankBadgeHtml(m.homeTeam)}
        </div>
        <div class="scoreboard-score">${hasScore ? `${home} : ${away}` : "vs"}</div>
        <div class="scoreboard-team" data-team-id="${m.awayTeam.id}">
          ${crestImg(m.awayTeam, "scoreboard-crest")}
          <div class="scoreboard-team-name">${m.awayTeam.name}</div>
          ${scoreboardRankBadgeHtml(m.awayTeam)}
        </div>
      </div>
      <div class="scoreboard-status ${statusClass}">${statusText}</div>
      ${isUpcoming ? `<div class="scoreboard-countdown" data-kickoff-countdown data-kickoff="${m.utcDate}">--:--:--</div>` : ""}
      ${htHtml}
    </div>

    <div class="team-section prediction-widget" id="prediction-widget"></div>

    ${
      m.broadcastUrl || m.ticketUrl || hasScore || isUpcoming
        ? `
      <div class="detail-actions">
        ${m.broadcastUrl ? `<a class="detail-action-btn" href="${m.broadcastUrl}" target="_blank" rel="noopener">📺 ${m.broadcastProvider}에서 중계 보기</a>` : ""}
        ${m.ticketUrl ? `<a class="detail-action-btn" href="${m.ticketUrl}" target="_blank" rel="noopener"><img class="detail-action-icon" src="/img/ticket-icon.png" alt="" />티켓 예매하기</a>` : ""}
        ${
          hasScore
            ? `<button type="button" class="detail-action-btn" id="match-share-btn" data-share-mode="post">📤 결과 카드 공유하기</button>`
            : isUpcoming
            ? `<button type="button" class="detail-action-btn" id="match-share-btn" data-share-mode="pre">📤 경기 카드 공유하기</button>`
            : ""
        }
      </div>
    `
        : ""
    }

    <div class="team-tabs">
      <button class="team-tab-btn active" data-detail-tab="info">정보</button>
      <button class="team-tab-btn" data-detail-tab="lineup">라인업</button>
      <button class="team-tab-btn" data-detail-tab="prediction">경기예측</button>
      <button class="team-tab-btn" data-detail-tab="stats">통계</button>
      <button class="team-tab-btn" data-detail-tab="h2h">상대전적</button>
      <button class="team-tab-btn" data-detail-tab="standings">순위</button>
    </div>

    <div class="detail-tab-panels">
      <div class="detail-tab-panel" data-detail-panel="info">${infoHtml}</div>
      <div class="detail-tab-panel" data-detail-panel="lineup" style="display: none;">${safeRender(() => renderLineups(m), '<div class="empty-state">라인업 정보를 표시할 수 없습니다.</div>')}</div>
      <div class="detail-tab-panel" data-detail-panel="prediction" style="display: none;">${safeRender(() => renderLineupPrediction(m), '<div class="empty-state">예측 정보를 표시할 수 없습니다.</div>')}</div>
      <div class="detail-tab-panel" data-detail-panel="stats" style="display: none;">${safeRender(() => renderStatistics(m), "") || '<div class="empty-state">스탯 정보가 없습니다.</div>'}</div>
      <div class="detail-tab-panel" data-detail-panel="h2h" style="display: none;">
        <div class="team-section" id="h2h-section">
          <div class="loading">상대전적 불러오는 중...</div>
        </div>
      </div>
      <div class="detail-tab-panel" data-detail-panel="standings" style="display: none;">
        <div class="team-section" id="match-standings-section">
          <div class="loading">순위 불러오는 중...</div>
        </div>
      </div>
    </div>
  `;

  el.detailContent.querySelectorAll("[data-team-id]").forEach((teamEl) => {
    teamEl.style.cursor = "pointer";
    teamEl.addEventListener("click", () => goToTeam(teamEl.dataset.teamId, teamHintFromElement(teamEl)));
  });

  document
    .getElementById("match-share-btn")
    ?.addEventListener("click", (e) => shareMatchCard(m.id, e.currentTarget, e.currentTarget.dataset.shareMode));

  el.detailContent.querySelectorAll(".pitch-photo-ring[data-player-id], .pitch-bench-player[data-player-id]").forEach((dotEl) => {
    dotEl.addEventListener("click", () => goToPlayer(dotEl.dataset.playerId, playerHintFromElement(dotEl)));
  });

  el.detailContent.querySelectorAll("[data-dominance-chart]").forEach((wrap) => wireDominanceChart(wrap));
  patchFallbackTeamColors(el.detailContent, m);
  wireShotMap(el.detailContent, m);
  wireKickoffCountdown(el.detailContent.querySelector("[data-kickoff-countdown]"));

  initLineupPredictionSim(el.detailContent, m);

  const DETAIL_TAB_ORDER = ["info", "lineup", "prediction", "stats", "h2h", "standings"];

  function activateDetailTab(tabName) {
    el.detailContent.querySelectorAll(".team-tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.detailTab === tabName));
    el.detailContent.querySelectorAll(".detail-tab-panel").forEach((panel) => {
      panel.style.display = panel.dataset.detailPanel === tabName ? "block" : "none";
    });
  }

  el.detailContent.querySelectorAll(".team-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => activateDetailTab(btn.dataset.detailTab));
  });

  if (previousActiveTab && previousActiveTab !== "info") activateDetailTab(previousActiveTab);

  // 홈 히어로 카드의 "슈팅맵 보기 →"가 loadMatchDetail(id, m, "stats")로 넘어온 경우(2027-01-02
  // 지시서) - 통계 탭만 열어주는 걸로는 부족하고, 탭 안에서도 스탯 표 아래 슈팅맵 섹션까지 바로
  // 스크롤해줘야 한다. 목록 캐시로 먼저 그린 1차 렌더는 아직 m.shotMap이 없어 섹션 자체가 없을 수
  // 있으니(위 renderShotMap이 빈 문자열 리턴), 전체 조회 완료 후 2차 렌더에서 다시 시도해도 안전하게
  // 옵셔널 체이닝으로만 처리한다.
  if (pendingDetailTab === "stats") {
    requestAnimationFrame(() => {
      el.detailContent.querySelector(".shot-map-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  // 탭을 좌우 스와이프로도 넘길 수 있게(fotmob처럼). 세로 스크롤과 헷갈리지 않도록 수평 이동이
  // 수직 이동보다 충분히 클 때만 탭을 전환한다.
  const panelsEl = el.detailContent.querySelector(".detail-tab-panels");
  let touchStartX = 0;
  let touchStartY = 0;
  panelsEl.addEventListener(
    "touchstart",
    (e) => {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true }
  );
  panelsEl.addEventListener(
    "touchend",
    (e) => {
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const activeBtn = el.detailContent.querySelector(".team-tab-btn.active");
      const currentIndex = DETAIL_TAB_ORDER.indexOf(activeBtn?.dataset.detailTab);
      if (currentIndex === -1) return;
      const nextIndex = dx < 0 ? Math.min(currentIndex + 1, DETAIL_TAB_ORDER.length - 1) : Math.max(currentIndex - 1, 0);
      if (nextIndex !== currentIndex) activateDetailTab(DETAIL_TAB_ORDER[nextIndex]);
    },
    { passive: true }
  );
}

el.prevDay.addEventListener("click", () => {
  state.dayOffset -= 1;
  loadMatches();
});
el.nextDay.addEventListener("click", () => {
  state.dayOffset += 1;
  loadMatches();
});

// 경기 목록을 좌우로 스와이프해도 이전/다음 날짜로 넘어가게(fotmob처럼). 세로 스크롤과 헷갈리지
// 않도록 수평 이동이 수직 이동보다 충분히 클 때만 날짜를 바꾼다.
let matchesTouchStartX = 0;
let matchesTouchStartY = 0;
el.matchesList.addEventListener(
  "touchstart",
  (e) => {
    matchesTouchStartX = e.touches[0].clientX;
    matchesTouchStartY = e.touches[0].clientY;
  },
  { passive: true }
);
el.matchesList.addEventListener(
  "touchend",
  (e) => {
    const dx = e.changedTouches[0].clientX - matchesTouchStartX;
    const dy = e.changedTouches[0].clientY - matchesTouchStartY;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    state.dayOffset += dx < 0 ? 1 : -1;
    loadMatches();
  },
  { passive: true }
);
el.refreshBtn.addEventListener("click", () => {
  el.refreshBtn.classList.add("spinning");
  loadMatches().finally(() => {
    setTimeout(() => el.refreshBtn.classList.remove("spinning"), 600);
  });
});

el.timeSortBtn?.addEventListener("click", () => {
  state.sortMode = state.sortMode === "time" ? "league" : "time";
  el.timeSortBtn.classList.toggle("active", state.sortMode === "time");
  if (state.lastMatches) renderMatches(state.lastMatches);
});

// ---------- 날짜 선택 캘린더 (2026-11-12 사용자 피드백, 같은 날 주 단위로 재구성) ----------
// 네이티브 <input type="date">는 날짜별 경기 유무 표시를 커스터마이징할 수 없어서, /matches/calendar
// (기존 캐시만 읽는 가벼운 집계 엔드포인트)를 불러와 직접 그린다. 처음엔 월 단위(7x6칸)로 만들었는데
// 모바일 폭에서 칸이 너무 좁아져 엠블럼/팀명이 깨진다는 피드백으로 주 단위(7x1칸)로 바꿨다 - 칸 수가
// 줄어든 만큼 칸마다 세로 공간을 훨씬 넉넉하게 쓸 수 있다. 작은 팝업이 아니라 다른 상세 화면과 같은
// 전체화면 뷰로 연다.
let calendarWeekStart = null; // 그 주의 일요일 - dateWithOffset()과 같은 방식("Date.now()+9시간"을
// 그대로 들고 있는 타임스탬프)이라 getUTC*/setUTCDate로만 읽고 써야 한국 시간 기준 날짜가 맞는다
// (로컬 게터를 쓰면 기기 시간대가 다시 섞여 들어가 날짜가 어긋난다 - 2026-11-12 "날짜는 한국시간
// 기준이야" 제보로 발견).

function startOfWeek(date) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d;
}

function openCalendarView() {
  calendarWeekStart = startOfWeek(dateWithOffset(state.dayOffset));
  pushDetail("calendar");
  loadCalendarWeek();
}

async function loadCalendarWeek() {
  const from = toISODate(calendarWeekStart);
  const weekEnd = new Date(calendarWeekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 6);
  const to = toISODate(weekEnd);
  document.getElementById("calendar-week-label").textContent = `${calendarWeekStart.getUTCMonth() + 1}월 ${calendarWeekStart.getUTCDate()}일 - ${
    weekEnd.getUTCMonth() + 1
  }월 ${weekEnd.getUTCDate()}일`;

  // 로딩 중엔 빈 데이터로 그리지 않는다 - 빈 칸(day 없음)은 "경기 없음" 확정 표시로 쓰고 있어서,
  // 로딩 중을 그걸로 그리면 아직 안 받아왔을 뿐인데 "경기 없음"으로 잘못 보인다(2026-11-12 확인).
  document.getElementById("calendar-grid").innerHTML = skeletonList(3);
  try {
    const data = await fetchJSON(`/matches/calendar?from=${from}&to=${to}`);
    renderCalendarGrid(data.days || {});
  } catch (err) {
    document.getElementById("calendar-grid").innerHTML = `<div class="error-state">일정을 불러오지 못했습니다.<br>${err.message}</div>`;
  }
}

// 하루에 많게는 80~90경기까지 몰려서(전세계 경기를 다 세므로) 칸 안에 전부 보여줄 수 없다 - 서버가
// 이미 주요 대회(K리그1/2·5대리그·UEFA 클럽대항전) 위주로 최대 6개만 추려서 보내준다(routes/matches.js
// 참고). 7칸짜리 좁은 폭에 양팀 엠블럼+약어 이름까지 한 줄에 넣으면 줄바꿈이 꼬여서 깨진다는 피드백
// (2026-11-12) - 이름은 빼고 엠블럼만 가로로 "vs" 사이에 두는 걸로 바꿨다. 로고만으로도 어느
// 팀인지 알아보기 쉽고, 폭이 훨씬 덜 빠듯하다(alt 텍스트로 팀명은 여전히 접근성에 남아있음).
function calendarCellPreviewHtml(day) {
  // 경기가 0건인 날은 day 자체가 안 내려온다(서버가 실제로 경기 있는 날짜만 키를 만듦) - 빈 칸만
  // 덩그러니 있으면 "아직 로딩 중"인지 "진짜로 경기가 없는"건지 구분이 안 된다는 제보(2026-11-12)로
  // 안내 문구를 넣는다.
  if (!day) return '<div class="calendar-cell-empty">경기 없음</div>';
  const lines = day.preview
    .map(
      (m) => `
    <div class="calendar-cell-match" data-match-id="${m.id}">
      ${crestImg({ crest: m.homeCrest, shortName: m.homeTeam }, "calendar-cell-crest")}
      <span class="calendar-cell-vs">vs</span>
      ${crestImg({ crest: m.awayCrest, shortName: m.awayTeam }, "calendar-cell-crest")}
    </div>
  `
    )
    .join("");
  const extra = day.count - day.preview.length;
  return `${lines}${extra > 0 ? `<div class="calendar-cell-more">+${extra}경기</div>` : ""}`;
}

const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

function renderCalendarGrid(days) {
  const todayStr = toISODate(dateWithOffset(0));
  const selectedStr = toISODate(dateWithOffset(state.dayOffset));

  const cells = [];
  for (let i = 0; i < 7; i++) {
    const cellDate = new Date(calendarWeekStart);
    cellDate.setUTCDate(cellDate.getUTCDate() + i);
    const dateStr = toISODate(cellDate);
    const day = days[dateStr];
    cells.push(`
      <button type="button" class="calendar-cell ${dateStr === todayStr ? "today" : ""} ${dateStr === selectedStr ? "selected" : ""}" data-date="${dateStr}">
        <span class="calendar-cell-day">${WEEKDAY_KO[cellDate.getUTCDay()]} ${cellDate.getUTCDate()}${day ? `<span class="calendar-cell-count">${day.count}</span>` : ""}</span>
        ${calendarCellPreviewHtml(day)}
      </button>
    `);
  }

  const grid = document.getElementById("calendar-grid");
  grid.innerHTML = cells.join("");
  grid.querySelectorAll("[data-date]").forEach((cell) => {
    cell.addEventListener("click", () => {
      const picked = new Date(`${cell.dataset.date}T00:00:00Z`);
      const today = new Date(`${toISODate(dateWithOffset(0))}T00:00:00Z`);
      state.dayOffset = Math.round((picked - today) / 86400000);
      history.back();
      loadMatches();
    });
  });
  // 경기 미리보기 한 줄을 누르면(2026-11-12 사용자 요청) 그 날짜 목록이 아니라 바로 그 경기 상세로
  // 간다 - 날짜 칸 버튼 안에 중첩돼 있어서 stopPropagation으로 위의 날짜 클릭을 막아야 한다.
  grid.querySelectorAll("[data-match-id]").forEach((row) => {
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      loadMatchDetail(row.dataset.matchId); // pushDetail("detail")은 loadMatchDetail 내부에서 처리됨
    });
  });
}

document.getElementById("calendar-prev-week")?.addEventListener("click", () => {
  calendarWeekStart.setUTCDate(calendarWeekStart.getUTCDate() - 7);
  loadCalendarWeek();
});
document.getElementById("calendar-next-week")?.addEventListener("click", () => {
  calendarWeekStart.setUTCDate(calendarWeekStart.getUTCDate() + 7);
  loadCalendarWeek();
});
// "오늘" 버튼(2026-11-12 사용자 요청) - 오늘이 속한 주로 돌아가고, 선택 중인 날짜도 오늘로 맞춘다.
document.getElementById("calendar-today-btn")?.addEventListener("click", () => {
  calendarWeekStart = startOfWeek(dateWithOffset(0));
  state.dayOffset = 0;
  loadCalendarWeek();
});

el.datePickerBtn.addEventListener("click", openCalendarView);

onTabChange("matches", loadMatches);

// ---------- 알림/사운드 데모(?demo=goals) ----------
// 실제 경기에서 골/하프타임/종료가 일어나길 기다리지 않고도 새 알림·세리모니를 눈으로 바로 확인할 수
// 있도록, URL에 ?demo=goals가 있으면 가짜 경기로 전체 시퀀스를 순서대로 재생한다. 일반 사용자는 이
// 쿼리 파라미터를 붙일 일이 없어 평소 사용에는 아무 영향이 없다.
function buildDemoMatch(homeScore, awayScore, status, elapsed) {
  return {
    id: "demo-match",
    utcDate: new Date().toISOString(),
    status,
    elapsed,
    competition: { code: "PL", name: "데모 리그", emblem: null },
    homeTeam: { id: "demo-home", name: "우리팀", shortName: "우리팀", crest: null },
    awayTeam: { id: "demo-away", name: "상대팀", shortName: "상대팀", crest: null },
    score: { fullTime: { home: homeScore, away: awayScore }, halfTime: { home: null, away: null } },
  };
}

function runNotificationDemo() {
  const steps = [
    () => showKickoffToast(buildDemoMatch(0, 0, "IN_PLAY", 1)),
    () => showHalftimeToast(buildDemoMatch(0, 0, "PAUSED", 45)),
    () => {
      // renderGoalCelebration은 화면만 그리고, 실제 골 감지 흐름에서는 showGoalCelebration이
      // 상세 조회 전에 소리부터 먼저 재생한다 - 데모도 같은 순서를 그대로 재현한다.
      playGoalSound();
      const m = buildDemoMatch(1, 0, "IN_PLAY", 55);
      renderGoalCelebration(m, m.homeTeam, "테스트 선수");
    },
    () => showConcedeToast(buildDemoMatch(1, 1, "IN_PLAY", 70), buildDemoMatch(1, 1, "IN_PLAY", 70).awayTeam),
    () => showFinishedToast(buildDemoMatch(1, 1, "FINISHED", 90)),
  ];
  steps.forEach((step, i) => setTimeout(step, 400 + i * 4000));
}

// "경기" 탭은 앱 시작 시 기본으로 이미 활성화돼 있어(onTabChange는 탭 버튼 클릭時에만 발동하므로 여기선
// 못 쓴다) 페이지 로드 후 바로 한 번 재생한다.
if (new URLSearchParams(window.location.search).get("demo") === "goals") {
  setTimeout(runNotificationDemo, 1200);
}
