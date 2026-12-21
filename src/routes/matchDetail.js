import { json } from "../lib/http.js";
import { getJSON, putJSON } from "../lib/kv.js";
import { KV_KEYS, DETAIL_CACHE_TTL_SECONDS, LIVE_DETAIL_CACHE_TTL_SECONDS, findBroadcastLink, NATIONAL_TEAM_COMPETITION_CODES } from "../lib/config.js";
import { findFifaRanking } from "../lib/fifaRanking.js";
import { findKLeagueVenue } from "../lib/kleagueVenues.js";
import * as apiFootball from "../sources/apiFootball.js";
import {
  normalizeFixture,
  normalizeGoalEvents,
  normalizeCardEvents,
  normalizeSubstitutionEvents,
  normalizeLineups,
  normalizeStatistics,
  normalizePlayerRatings,
  buildTacticalNote,
  applyPlayerPhotoOverride,
  koreanizeTeam,
} from "../adapters/apiFootballAdapter.js";
import { getKLeaguePlayerPhotoMap, lookupKLeaguePlayerPhoto } from "../lib/kleaguePlayerPhotos.js";
import {
  findKLeagueGameRef,
  fetchKLeagueMatchInfo,
  fetchKLeagueMatchRecord,
  fetchKLeagueMatchPageHtml,
  parseKLeagueLineups,
  normalizeKLeagueGoalEvents,
  normalizeKLeagueSubstitutions,
  normalizeKLeagueStatistics,
} from "../lib/kleagueMatchCenter.js";
import { findKfaGameRef, fetchKfaMatchDetail, parseKfaMatchDetail } from "../lib/kfaMatchCenter.js";
import {
  findMlsSportecId,
  fetchMlsMatchDetail,
  normalizeMlsLineups,
  fetchMlsKeyEvents,
  fetchMlsPossession,
  normalizeMlsStatistics,
} from "../lib/mlsMatchCenter.js";
import { findAiscoreMatchId, fetchAiscoreStatistics } from "../lib/aiscoreMatchCenter.js";
import { findScoremanMatchId, fetchScoremanStatistics } from "../lib/scoremanMatchCenter.js";
import { findFlashscoreMatchId, fetchFlashscoreStatistics } from "../lib/flashscoreMatchCenter.js";
import { fetchGoalLiveScores, findGoalMatchId, fetchGoalMatchStats, buildGoalStatsSupplement, GOAL_CODES } from "../lib/goalMatchCenter.js";
import { fetchGlobalGames, find365MatchId, fetch365ShotMap } from "../lib/threeSixtyFiveMatchCenter.js";
import { buildLineupPrediction, buildPlayerPool, matchAbilityRating } from "../lib/lineupPrediction.js";

const LIVE_STATUSES = new Set(["IN_PLAY", "PAUSED"]);
const SQUAD_PHOTO_CACHE_TTL_SECONDS = 6 * 60 * 60; // 스쿼드 사진은 자주 안 바뀌어 넉넉히 캐싱
const PLAYER_STATS_CACHE_TTL_SECONDS = 6 * 60 * 60; // 경기예측용 시즌 스탯 - 하루 안에 자주 안 바뀜
const PREDICTION_STATS_SEASONS = [2026, 2025]; // player.js의 STATS_SEASONS와 동일한 폴백
const KLEAGUE_CODES = new Set(["KL1", "KL2"]);
const KFA_CODES = new Set(["K3", "K4", "KFA"]); // KFA = 코리아컵(config.js 코드) - K3/K4와 같은 KFA 공식 사이트 폴백 대상

// 라인업(fixtures/lineups)에는 선수 사진/나이가 없어서, 팀 스쿼드 목록에서 id로 대조해 붙인다.
// 스쿼드 자체를 매번 새로 부르면 낭비라 별도 키로 6시간 캐싱한다.
async function getSquadInfoMap(env, teamId) {
  const cacheKey = `squadinfo:${teamId}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached;

  try {
    const raw = await apiFootball.getSquad(env, teamId);
    const map = {};
    for (const p of raw.response?.[0]?.players || []) {
      map[String(p.id)] = { photo: applyPlayerPhotoOverride(p.photo || null, p.id), age: p.age ?? null, number: p.number ?? null };
    }
    await putJSON(env, cacheKey, map, { expirationTtl: SQUAD_PHOTO_CACHE_TTL_SECONDS });
    return map;
  } catch {
    return {};
  }
}

// 경기예측 탭(2026-12-19)용 - 선발 선수 시즌 득점/도움/출전 합산치. 선수 상세 캐시(player:{id},
// 1시간)와는 별도로 6시간 캐싱한다(선발 전원 스탯을 경기마다 새로 긁으면 비용이 크다).
async function getCachedPlayerSeasonStats(env, playerId) {
  const cacheKey = `playerstats:${playerId}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached;

  try {
    const statsRes = await Promise.all(
      PREDICTION_STATS_SEASONS.map((season) => apiFootball.getPlayerStats(env, playerId, season).catch(() => null))
    );
    const allStatistics = statsRes.flatMap((r) => r?.response?.[0]?.statistics || []);
    const summed = allStatistics.reduce(
      (acc, s) => ({
        appearances: acc.appearances + (s.games?.appearences || 0),
        goals: acc.goals + (s.goals?.total || 0),
        assists: acc.assists + (s.goals?.assists || 0),
      }),
      { appearances: 0, goals: 0, assists: 0 }
    );
    await putJSON(env, cacheKey, summed, { expirationTtl: PLAYER_STATS_CACHE_TTL_SECONDS });
    return summed;
  } catch {
    return { appearances: 0, goals: 0, assists: 0 };
  }
}

// 선수능력치 PDF DB(2026-12-19) 이름 매칭용 - 라인업/스쿼드 양쪽 다 p.name이 "T. Yasui"식 약칭이라
// (실제 확인: API-Football이 비(非)빅5리그 선수는 name 필드 자체를 약칭으로 준다), 선수 프로필
// 엔드포인트의 firstname/lastname을 따로 모아 전체 이름("Takuya Yasui")을 만든다. 이름은 사실상
// 안 바뀌는 정적 데이터라 길게(30일) 캐싱한다.
const PLAYER_FULLNAME_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
async function getCachedPlayerFullName(env, playerId) {
  const cacheKey = `playerfullname:${playerId}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached.fullName;

  try {
    const res = await apiFootball.getPlayerProfile(env, playerId);
    const p = res.response?.[0]?.player;
    const fullName = p?.firstname && p?.lastname ? `${p.firstname} ${p.lastname}` : null;
    await putJSON(env, cacheKey, { fullName }, { expirationTtl: PLAYER_FULLNAME_CACHE_TTL_SECONDS });
    return fullName;
  } catch {
    return null;
  }
}

// API-Football이 실패하면(쿼터 소진 등) 경기 자체를 못 찾아 상세 페이지 전체가 죽는다 - 이미 목록
// 크론이 캐싱해둔 KV_KEYS.matches에서 같은 경기를 찾아 그걸로 대신한다(K리그는 kleague.com 폴백으로
// 이미 스코어/상태가 보정돼 있을 수 있음). 그래도 못 찾으면 그제서야 404를 낸다.
async function findFallbackMatch(env, id) {
  const blob = await getJSON(env, KV_KEYS.matches);
  const found = (blob?.matches || []).find((m) => String(m.id) === String(id));
  if (!found) return null;
  return { ...found, homeTeam: koreanizeTeam(found.homeTeam), awayTeam: koreanizeTeam(found.awayTeam) };
}

// kleague.com 사진 URL이 기본 플레이스홀더 파싱 중 도메인만 남고 끊기는 경우가 있어(사진 미보유
// 선수), 경로가 없는 값은 조용히 null로 처리한다(깨진 이미지 아이콘 노출 방지).
function safeKLeaguePhoto(url) {
  return url && url.length > "https://d2tfp74nsbbrkr.cloudfront.net".length ? url : null;
}

// K리그 매치센터(kleague.com) 폴백 - API-Football이 비어있는 부분만 채운다(이미 값이 있으면 손대지 않음).
async function fillFromKLeague(env, match) {
  if (!KLEAGUE_CODES.has(match.competition.code)) return;

  const ref = await findKLeagueGameRef(env, match.id);
  if (!ref) return;

  if (!match.goalEvents.length || !match.substitutions.length) {
    try {
      const matchInfo = await fetchKLeagueMatchInfo(ref);
      if (!match.goalEvents.length) match.goalEvents = normalizeKLeagueGoalEvents(matchInfo);
      if (!match.substitutions.length) match.substitutions = normalizeKLeagueSubstitutions(matchInfo);
    } catch (err) {
      console.error("kleague matchInfo fetch failed:", err);
    }
  }

  if (!match.statistics.length) {
    try {
      const matchRecord = await fetchKLeagueMatchRecord(ref);
      match.statistics = normalizeKLeagueStatistics(matchRecord, match.homeTeam.id, match.awayTeam.id);
    } catch (err) {
      console.error("kleague matchRecord fetch failed:", err);
    }
  }

  if (!match.lineups.length) {
    try {
      const html = await fetchKLeagueMatchPageHtml(ref);
      const lineups = parseKLeagueLineups(html, match.homeTeam.id, match.awayTeam.id);
      const subOffByPlayerName = new Map(match.substitutions.map((s) => [s.playerOut, s.minute]));
      lineups.forEach((lineup) => {
        [...lineup.startXI, ...lineup.substitutes].forEach((p) => {
          p.photo = safeKLeaguePhoto(p.photo);
          p.subbedOffMinute = subOffByPlayerName.get(p.name) || null;
        });
      });
      match.lineups = lineups;
      if (!match.tacticalNote) {
        match.tacticalNote = buildTacticalNote(lineups, match.homeTeam.id, match.homeTeam.name, match.awayTeam.name);
      }
    } catch (err) {
      console.error("kleague match.do lineup fetch failed:", err);
    }
  }
}

// KFA(대한축구협회) 공식 사이트 폴백 - K3/K4 전용(kleague.com과 무관한 별도 소스). API-Football은
// 이 리그들 라인업은 아예 안 주지만(config.js 주석 참고), 득점 이벤트는 가끔 채워져 있어도 선수명이
// 로마자로 깨져서 나온다(예: "지상욱"이 "Ji Sang-Wook"으로). KFA 쪽이 훨씬 정확한 공식 소스라서
// "비어있을 때만 채움"이 아니라 라인업/득점자/교체는 KFA 조회에 성공하면 항상 그걸로 덮어쓴다.
async function fillFromKfa(env, match) {
  if (!KFA_CODES.has(match.competition.code)) return;

  const ref = await findKfaGameRef(env, match.id);
  if (!ref) return;

  try {
    const html = await fetchKfaMatchDetail(ref);
    const parsed = parseKfaMatchDetail(html, match.homeTeam.id, match.awayTeam.id);
    if (parsed.lineups.length) match.lineups = parsed.lineups;
    if (parsed.goalEvents.length) match.goalEvents = parsed.goalEvents;
    if (parsed.substitutions.length) match.substitutions = parsed.substitutions;
  } catch (err) {
    console.error("kfa match detail fetch failed:", err);
  }
}

// MLS 폴백 - API-Football이 MLS 라인업/통계를 아예 안 준다(2026-08-23 확인, 종료된 경기도 항상
// 빈 배열). mlssoccer.com 자체 매치센터(mlsMatchCenter.js)에서 라인업/통계를 채운다 - 팀 약어
// 매핑이 아직 다 검증된 게 아니라(K3/K4 KFA 매핑 초기와 동일한 상황) 못 찾으면 조용히 건너뛴다.
const MLS_CODES = new Set(["MLS"]);
async function fillFromMls(env, match, isLive, isFinished) {
  if (!MLS_CODES.has(match.competition.code)) return;

  try {
    const sportecId = await findMlsSportecId(env, match);
    if (!sportecId) return;

    if (!match.lineups.length) {
      const data = await fetchMlsMatchDetail(sportecId);
      const lineups = normalizeMlsLineups(data, match);
      if (lineups.length) {
        match.lineups = lineups;
        if (!match.tacticalNote) {
          match.tacticalNote = buildTacticalNote(match.lineups, match.homeTeam.id, match.homeTeam.name, match.awayTeam.name);
        }
      }
    }

    // 통계(슈팅/코너/파울/점유율)는 킥오프 전엔 의미가 없어 라이브·종료 경기에서만 조회한다.
    if (!match.statistics.length && (isLive || isFinished)) {
      const [events, possession] = await Promise.all([
        fetchMlsKeyEvents(sportecId).catch((err) => {
          console.error("mls key_events fetch failed:", err);
          return [];
        }),
        fetchMlsPossession(sportecId).catch((err) => {
          console.error("mls possession fetch failed:", err);
          return [];
        }),
      ]);
      if (events.length) match.statistics = normalizeMlsStatistics(events, possession, match);
    }
  } catch (err) {
    console.error("mls match detail fetch failed:", err);
  }
}

// K3/K4는 KFA 공식 사이트가 경기 종료 후에만 상세(라인업/이벤트)를 열어줘서(fillFromKfa 참고) 라이브
// 중엔 항상 비어있었다(2026-08-23 확인 - KFA 사이트 구조의 한계, 우리 스크래퍼 버그 아님). 라이브
// 통계는 라이브스코어(flashscoreMatchCenter.js) -> scoreman123 -> AiScore 순으로 시도한다 - 라이브
// 스코어가 항목도 제일 많고(슈팅/유효슈팅/코너킥/반칙/점유율) 라벨도 한글 그대로라 가장 먼저 시도하고,
// 대회 일정 피드를 아직 등록 못 한 대회(K4 등)나 실패 시에만 그 아래로 넘어간다.
const FLASHSCORE_CODES = new Set(["K3", "K4"]);
export async function fillFromFlashscore(env, match, isLive, isFinished) {
  if (!FLASHSCORE_CODES.has(match.competition.code) || match.statistics.length || !(isLive || isFinished)) return;

  try {
    const eventId = await findFlashscoreMatchId(env, match);
    if (!eventId) return;
    const statistics = await fetchFlashscoreStatistics(eventId, match);
    if (statistics.length) match.statistics = statistics;
  } catch (err) {
    console.error("flashscore match detail fetch failed:", err);
  }
}

// scoreman123.com은 AiScore보다 라벨이 확실한 통계를 준다(scoremanMatchCenter.js 주석 참고) - 팀
// 매핑이 확인된 경기부터 먼저 이걸로 채우고, 못 찾으면(아직 매핑 안 된 팀 등) AiScore로 넘어간다.
const SCOREMAN_CODES = new Set(["K3", "K4"]);
export async function fillFromScoreman(env, match, isLive, isFinished) {
  if (!SCOREMAN_CODES.has(match.competition.code) || match.statistics.length || !(isLive || isFinished)) return;

  try {
    const scoremanId = await findScoremanMatchId(env, match);
    if (!scoremanId) return;
    const statistics = await fetchScoremanStatistics(scoremanId, match);
    if (statistics.length) match.statistics = statistics;
  } catch (err) {
    console.error("scoreman123 match detail fetch failed:", err);
  }
}

const AISCORE_CODES = new Set(["K3", "K4"]);
export async function fillFromAiscore(env, match, isLive, isFinished) {
  if (!AISCORE_CODES.has(match.competition.code) || match.statistics.length || !(isLive || isFinished)) return;

  try {
    const aiscoreId = await findAiscoreMatchId(env, match);
    if (!aiscoreId) return;
    const statistics = await fetchAiscoreStatistics(aiscoreId, match);
    if (statistics.length) match.statistics = statistics;
  } catch (err) {
    console.error("aiscore match detail fetch failed:", err);
  }
}

// 2026-12-21 - 사용자가 soccerway.com 경기 링크를 보여줘서 확인해보니 soccerway가 이제 Flashscore
// (Livesport)와 같은 백엔드를 쓴다 - K3/K4에 이미 쓰던 livescore.in 통계 피드(df_st_1_)가 빅5리그/
// 에레디비지에에서도 그대로 동작했다. 이 피드는 API-Football/Goal.com보다도 훨씬 풍부하다(xG뿐
// 아니라 xGOT, 빅찬스, 상대 박스 안 터치, 태클/경합 성공률, 실점 차단(goals prevented)까지 있음,
// flashscoreMatchCenter.js의 findFlashscoreMatchId 주석 참고) - K3/K4용 fillFromFlashscore와 달리
// API-Football 통계가 이미 있어도 더 풍부한 이쪽으로 통째로 교체한다.
const FLASHSCORE_RICH_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "DED", "J1"]);
export async function fillFromFlashscoreRich(env, match, isLive, isFinished) {
  if (!FLASHSCORE_RICH_CODES.has(match.competition.code) || !(isLive || isFinished)) return;

  try {
    const eventId = await findFlashscoreMatchId(env, match);
    if (!eventId) return;
    const statistics = await fetchFlashscoreStatistics(eventId, match);
    if (statistics.length) match.statistics = statistics;
  } catch (err) {
    console.error("flashscore rich stats fetch failed:", err);
  }
}

// 위 fillFromFlashscoreRich가 못 찾았거나 Flashscore에 없는 항목(역습/공중볼 경합처럼 Goal.com에만
// 있는 값)만 채우는 보강용이다 - 이미 값이 있는 키는 덮어쓰지 않는다(2026-12-21, "통계는 이렇게
// 바꾸고" 요청 - SofaScore 스크린샷 참고해서 실제로 재현 가능한 항목만 찾아 추가). 겹치는 지표
// (점유율/슈팅/카드 등)는 건드리지 않는다 - goalMatchCenter.js의 buildGoalStatsSupplement 주석 참고.
export async function fillFromGoalStats(env, match, isLive, isFinished) {
  if (!GOAL_CODES.has(match.competition.code) || match.statistics.length < 2 || !(isLive || isFinished)) return;

  try {
    const groups = await fetchGoalLiveScores();
    const goalMatchId = findGoalMatchId(groups, match);
    if (!goalMatchId) return;
    const goalMatch = await fetchGoalMatchStats(goalMatchId);
    const supplement = buildGoalStatsSupplement(match, goalMatch);
    if (!supplement) return;
    match.statistics.forEach((entry) => {
      const supp = supplement[entry.teamId] || {};
      for (const [k, v] of Object.entries(supp)) {
        if (entry.stats[k] === undefined) entry.stats[k] = v;
      }
    });
  } catch (err) {
    console.error("goal.com stats supplement fetch failed:", err);
  }
}

// 365scores.com은 WhoScored/SoccerStats/BeSoccer와 달리 봇 차단이 없고, 경기 상세에 슈팅별 실제
// 피치 좌표(xG/xGOT/부위/결과 포함)가 들어있다 - Goal.com/Flashscore에도 없는 유일한 "슈팅맵" 소스다
// (2026-12-21, 사용자가 WhoScored/SoccerStats/BeSoccer 링크를 차례로 보여주며 요청, 전부 막혀 있다가
// 365scores에서 확인됨). 대회ID 등록 없이 그날 전역 경기 목록에서 팀명+킥오프로 바로 찾는다.
const SHOT_MAP_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "DED", "J1"]);
export async function fillFromShotMap(env, match, isLive, isFinished) {
  if (!SHOT_MAP_CODES.has(match.competition.code) || !(isLive || isFinished)) return;

  try {
    const dateISO = match.utcDate.slice(0, 10);
    const games = await fetchGlobalGames(dateISO);
    const gameId = find365MatchId(games, match);
    if (!gameId) return;
    const shots = await fetch365ShotMap(gameId, match);
    if (shots) match.shotMap = shots;
  } catch (err) {
    console.error("365scores shot map fetch failed:", err);
  }
}

// handleMatchDetail(사용자 클릭 시점)과 captureK3K4Stats.js(라이브 중 사전 캐싱 크론) 둘 다 쓰는
// 핵심 조회 로직 - API-Football 원본 + 각종 폴백 소스를 다 채우고 캐시에 저장까지 한다. 못 찾으면 null.
export async function buildMatchDetail(env, id) {
  // 라인업 조회는 경기 상태와 무관하게 항상 하고, fixture 자체와 결과를 공유하지도 않으니 fixture
  // 조회를 기다렸다가 "그다음에" 시작할 이유가 없다 - 처음부터 같이 쏴서 왕복 시간을 겹치게 한다
  // ("팀/경기 정보 불러오는 속도가 느리다" 제보, 2026-09-02).
  const lineupsPromise = apiFootball.getFixtureLineups(env, id).catch((err) => {
    console.error("fixture lineups fetch failed:", err);
    return null;
  });

  let match;
  try {
    const raw = await apiFootball.getFixture(env, id);
    const fixture = raw.response?.[0];
    // API-Football이 에러 없이 200을 주면서도 response가 빈 배열일 때가 가끔 있다(레이트리밋과 무관한
    // 자체적인 순간 흔들림으로 보임 - 2026-09-02 제보: "랜덤으로 경기 눌러보면 안 나오는 경우가 있다,
    // 아침에 스완지 경기가 안 나왔다"). 이건 예외를 던지지 않아서 catch 블록의 캐시 폴백을 못 타고
    // 곧장 404가 나가고 있었다 - 예외 경로와 똑같이 캐시 폴백을 시도하도록 통일한다.
    if (!fixture) {
      console.error(`fixture fetch returned empty response for ${id}, K리그 캐시 폴백으로 시도`);
      match = await findFallbackMatch(env, id);
      if (!match) return null;
    } else {
      match = normalizeFixture(fixture);
    }
  } catch (err) {
    console.error("fixture fetch failed, K리그 캐시 폴백으로 시도:", err);
    match = await findFallbackMatch(env, id);
    if (!match) return null;
  }

  let isLive = LIVE_STATUSES.has(match.status);
  const isFinished = match.status === "FINISHED";

  // K3/K4는 API-Football 자체의 상태 판정이 가끔 흔들려서(라이브 중에도 순간 SCHEDULED로 되돌아감 -
  // refreshApiFootballMatches.js 주석 참고) 이 상세 조회(getFixture 단건)도 같은 흔들림을 그대로
  // 받으면 isLive가 잘못 false가 되어 scoreman123/AiScore 라이브 통계 보강까지 통째로 스킵됐다
  // (2026-08-29 제보: "경기 도중에 스탯/라인업이 안 불러와져"). 목록 크론이 이미 라이브로 캐싱해둔
  // KV_KEYS.matches(스코어 보호 로직이 적용돼 더 안정적)와 다르면 캐시 쪽을 믿는다.
  if (KFA_CODES.has(match.competition.code) && !isLive && !isFinished) {
    const cachedMatch = await findFallbackMatch(env, id);
    if (cachedMatch && LIVE_STATUSES.has(cachedMatch.status)) isLive = true;
  }

  match.goalEvents = [];
  match.substitutions = [];
  match.statistics = [];
  match.lineups = [];
  match.tacticalNote = null;
  match.shotMap = [];

  // 예전엔 이벤트/통계/평점/라인업을 하나씩 순서대로(각각 API-Football 왕복 1회) 기다려서, 상세
  // 화면을 여는 데 그 개수만큼 지연이 누적됐다("라인업이 유독 늦게 뜬다"는 제보 - 사실 이 넷 중
  // 마지막 순서라 그랬을 뿐, 서로 결과를 필요로 하지 않는 독립적인 조회라 병렬로 불러도 된다).
  // 동시에 불러서 가장 느린 호출 하나만큼만 기다리면 되게 바꿨다.
  let ratingsMap = {};
  let hadFetchError = false;

  const fetchTasks = [
    lineupsPromise.then((lineupsRaw) => {
      if (!lineupsRaw) {
        hadFetchError = true;
        return;
      }
      match.lineups = normalizeLineups(lineupsRaw.response);
      match.tacticalNote = buildTacticalNote(match.lineups, match.homeTeam.id, match.homeTeam.name, match.awayTeam.name);
    }),
  ];

  if (isLive || isFinished) {
    fetchTasks.push(
      apiFootball
        .getFixtureEvents(env, id)
        .then((eventsRaw) => {
          match.goalEvents = normalizeGoalEvents(eventsRaw.response);
          match.cardEvents = normalizeCardEvents(eventsRaw.response);
          match.substitutions = normalizeSubstitutionEvents(eventsRaw.response);
        })
        .catch((err) => {
          console.error("fixture events fetch failed:", err);
          hadFetchError = true;
        }),
      apiFootball
        .getFixtureStatistics(env, id)
        .then((statsRaw) => {
          match.statistics = normalizeStatistics(statsRaw.response);
        })
        .catch((err) => {
          console.error("fixture statistics fetch failed:", err);
          hadFetchError = true;
        }),
      apiFootball
        .getFixturePlayers(env, id)
        .then((playersRaw) => {
          ratingsMap = normalizePlayerRatings(playersRaw.response);
        })
        .catch((err) => {
          console.error("fixture player ratings fetch failed:", err);
          hadFetchError = true;
        })
    );
  }

  await Promise.all(fetchTasks);

  // 라인업은 킥오프 전(발표된 경우)/라이브/종료 모두에서 의미가 있어 상태와 무관하게 위에서 항상 시도했다.
  // 사진/평점 보강, 경기예측용 시즌 스탯, 선수능력치 DB 매칭 세 가지는 서로 의존 관계가 없는데도
  // 예전엔 순서대로(직렬로) await해서 상세 페이지가 느렸다(2026-12-20 "탭 클릭하면 반응이 느리다"
  // 제보) - 선수마다 업스트림 호출이 여러 건(스탯 시즌별 2회 등)이라 선발+교체 40명 기준 순서대로
  // 쌓이면 체감 지연이 컸다. 셋 다 Promise.all로 동시에 돌려서 가장 느린 것 하나만큼만 기다리게 한다.
  let playerStatsByPlayerId = {};
  let playerAbilityRatingById = {};
  if (match.lineups.length >= 2) {
    const allIds = [...new Set(match.lineups.flatMap((l) => [...l.startXI, ...l.substitutes].map((p) => p.id)))];

    const [, statsList, abilityResult] = await Promise.all([
      (async () => {
        try {
          const [homeMap, awayMap] = await Promise.all([
            getSquadInfoMap(env, match.homeTeam.id),
            getSquadInfoMap(env, match.awayTeam.id),
          ]);
          const infoMap = { ...awayMap, ...homeMap };
          const subOffByPlayerName = new Map(match.substitutions.map((s) => [s.playerOut, s.minute]));
          const kleaguePhotos = await getKLeaguePlayerPhotoMap(env);

          match.lineups.forEach((lineup) => {
            [...lineup.startXI, ...lineup.substitutes].forEach((p) => {
              const info = infoMap[p.id];
              const kleagueOverride = lookupKLeaguePlayerPhoto(kleaguePhotos, lineup.teamId, p.number);
              p.photo = kleagueOverride || info?.photo || null;
              p.age = info?.age ?? null;
              p.rating = ratingsMap[p.id]?.rating ?? null;
              p.subbedOffMinute = subOffByPlayerName.get(p.name) || null;
            });
          });
        } catch (err) {
          console.error("lineup player photo/rating enrichment failed:", err);
        }
      })(),
      // 경기예측 탭용 - 선발+교체 전원의 이번 시즌 득점/도움/출전 합산치를 모은다. 포메이션/선수 교체
      // 시뮬레이터(2026-12-18 확장)에서 교체 선수도 선택지로 보여주려면 교체 선수 스탯도 필요해서,
      // 평점 계산에서 제외했던 교체 명단도 포함시킨다.
      Promise.all(allIds.map((pid) => getCachedPlayerSeasonStats(env, pid))).catch((err) => {
        console.error("lineup prediction player stats fetch failed:", err);
        return null;
      }),
      // 선수능력치 PDF DB(2026-12-19) - 이름이 걸리면 시즌 스탯 보너스 대신 이 평점을 그대로 쓴다.
      // KV 전체 블롭(이름->평점) 하나를 그대로 읽어온다 - 데이터가 수만 건이라 워커 번들엔 안 넣는다.
      // 라인업/스쿼드 양쪽 다 p.name이 "T. Yasui"식 약칭이라(실제 API 응답 확인 완료) 매칭에 못 쓰고,
      // 선수 프로필(firstname/lastname)에서 조합한 전체 이름으로 대조한다.
      (async () => {
        try {
          const abilityDb = await getJSON(env, KV_KEYS.playerAbilityDb);
          if (!abilityDb) return null;
          const fullNames = await Promise.all(allIds.map((pid) => getCachedPlayerFullName(env, pid)));
          return { abilityDb, fullNames };
        } catch (err) {
          console.error("player ability db fetch failed:", err);
          return null;
        }
      })(),
    ]);

    if (Array.isArray(statsList)) {
      allIds.forEach((pid, i) => {
        playerStatsByPlayerId[pid] = statsList[i];
      });
    }

    if (abilityResult) {
      const { abilityDb, fullNames } = abilityResult;
      allIds.forEach((pid, i) => {
        if (!fullNames[i]) return;
        const rating = matchAbilityRating(fullNames[i], abilityDb);
        if (typeof rating === "number") playerAbilityRatingById[pid] = rating;
      });
    }
  }

  // API-Football 쪽이 쿼터 소진 등으로 비어있는 항목(득점/교체/통계/라인업)만, K리그에 한해
  // kleague.com 매치센터로 채운다 - 이미 값이 있으면 건드리지 않는다.
  await fillFromKLeague(env, match);
  // K3/K4는 API-Football이 애초에 득점자/라인업을 안 주므로 KFA 공식 사이트로 채운다.
  await fillFromKfa(env, match);
  // KFA는 경기 종료 후에만 상세를 열어줘서 라이브 중 통계는 라이브스코어/scoreman123/AiScore로
  // 보강한다(라이브스코어 우선, 대회 일정 피드가 없거나 실패하면 scoreman123로, 그것도 안 되면
  // AiScore가 이어받는다).
  await fillFromFlashscore(env, match, isLive, isFinished);
  await fillFromScoreman(env, match, isLive, isFinished);
  await fillFromAiscore(env, match, isLive, isFinished);
  // MLS도 API-Football이 라인업을 안 주므로 mlssoccer.com 자체 매치센터로 채운다.
  await fillFromMls(env, match, isLive, isFinished);
  // 빅5리그/에레디비지에/J1리그는 API-Football 통계가 이미 있어도 더 풍부한 Flashscore(livescore.in)
  // 통계로 통째로 교체하고, Flashscore가 못 찾은 경기만 Goal.com으로 항목을 추가 보강한다.
  await fillFromFlashscoreRich(env, match, isLive, isFinished);
  await fillFromGoalStats(env, match, isLive, isFinished);
  // 빅5리그/에레디비지에/J1리그 한정 - 365scores에서 슈팅별 실제 피치 좌표(슈팅맵)를 보강한다.
  await fillFromShotMap(env, match, isLive, isFinished);

  // 목록(routes/matches.js)에서만 붙이고 여기선 빠뜨려서, 목록에서 받은 캐시로 먼저 그린 상세 화면엔
  // 중계/티켓 버튼이 보였다가 이 상세 응답으로 다시 그려지는 순간 사라지는 버그가 있었다 - 목록과
  // 똑같은 방식으로 여기서도 붙여준다.
  const venue = findKLeagueVenue(match.homeTeam.id);
  const broadcast = findBroadcastLink(match.competition.code, match.matchday);
  if (venue) match.ticketUrl = venue.ticketUrl;
  if (broadcast) {
    match.broadcastUrl = broadcast.url;
    match.broadcastProvider = broadcast.provider;
  }

  // 베스트 평점(MOTM) 배지 - 양 팀 라인업(선발+교체 전원) 중 평점이 가장 높은 선수 한 명에게 표시한다
  // (2026-09-30 사용자 요청). 평점 자체가 이미 있는 데이터라 별도 조회 없이 바로 계산 가능. 평점이
  // 하나도 없으면(즉 아직 아무도 안 뛰었거나 이 소스가 평점을 안 주는 대회) 조용히 생략한다.
  const allLineupPlayers = match.lineups.flatMap((l) => [...l.startXI, ...l.substitutes]);
  const rated = allLineupPlayers.filter((p) => typeof p.rating === "number");
  if (rated.length) {
    const best = rated.reduce((a, b) => (b.rating > a.rating ? b : a));
    best.motm = true;
  }

  // 국가대표 경기(친선경기/네이션스리그/유로/월드컵/아시안컵/아시안게임)는 경기 상세 화면에도
  // 양 팀 FIFA 랭킹을 붙여준다(2026-09-30 사용자 요청 - 팀 정보 화면에만 나오던 걸 경기 상세에도).
  // 순위표는 리그 순위 표시(클럽 경기)와 경기예측 탭(아래) 둘 다에 쓰여서 분기 밖에서 항상 불러온다.
  // 국가대표 친선경기 등은 애초에 이 블롭에 없어 groups가 빈 배열로 빠지고, 아래 경기예측도 자연히
  // ready:false로 빠진다.
  const standingsBlob = await getJSON(env, KV_KEYS.standings);
  const groups = standingsBlob?.byCode?.[match.competition.code]?.standings || [];
  const flatStandingsTable = groups.flatMap((g) => g.table || []);

  if (NATIONAL_TEAM_COMPETITION_CODES.has(match.competition.code)) {
    const [homeRanking, awayRanking] = await Promise.all([
      findFifaRanking(env, match.homeTeam.name),
      findFifaRanking(env, match.awayTeam.name),
    ]);
    if (homeRanking) match.homeTeam.fifaRanking = homeRanking.rank;
    if (awayRanking) match.awayTeam.fifaRanking = awayRanking.rank;
  } else {
    // 클럽 경기(국가대표 경기가 아닌 나머지)는 FIFA 랭킹 대신 소속 리그 순위를 같은 자리에 보여준다
    // (2026-10-11 사용자 요청 - "경기 정보 들어가면 각 리그에 맞게 피파랭킹처럼 리그 순위 표시해줘").
    // 순수 토너먼트(FA컵 등)는 순위표 자체가 없어 조용히 생략된다. 등락(positionChange)은
    // refreshApiFootballStandings.js가 매 갱신마다 직접 계산해서 같이 저장해둔 값을 그대로 쓴다.
    const findRow = (teamId) => flatStandingsTable.find((row) => row.team.id === teamId);
    const homeRow = findRow(match.homeTeam.id);
    const awayRow = findRow(match.awayTeam.id);
    if (homeRow) {
      match.homeTeam.leaguePosition = homeRow.position;
      match.homeTeam.leaguePositionChange = homeRow.positionChange ?? null;
    }
    if (awayRow) {
      match.awayTeam.leaguePosition = awayRow.position;
      match.awayTeam.leaguePositionChange = awayRow.positionChange ?? null;
    }
  }

  // 경기예측 탭(2026-12-19) - 라인업/순위표가 둘 다 있어야 의미가 있고, 없으면 buildLineupPrediction이
  // 알아서 {ready:false}로 빠진다. 선수 스탯 호출 일부 실패 등으로 전체가 죽지 않도록 방어.
  try {
    match.lineupPrediction = buildLineupPrediction(match, flatStandingsTable, playerStatsByPlayerId, playerAbilityRatingById, match.competition.code);
    // 포메이션/전술/선수 교체 시뮬레이터(2026-12-18 확장) - 프론트가 그 자리에서 재계산할 수 있게
    // 선발+교체 전원의 서브스코어와 팀 강도를 같이 내려준다. 순위표/라인업이 없으면 null로 빠지므로
    // 조용히 생략(기존 ready:false 폴백과 동일 패턴).
    const pool = buildPlayerPool(match, flatStandingsTable, playerStatsByPlayerId, playerAbilityRatingById, match.competition.code);
    if (pool) match.lineupPrediction.pool = pool;
  } catch (err) {
    console.error("lineup prediction build failed:", err);
    match.lineupPrediction = { ready: false };
  }

  const cacheKey = `${KV_KEYS.detailPrefix}${id}`;
  if (isFinished) {
    await putJSON(env, cacheKey, match, { expirationTtl: DETAIL_CACHE_TTL_SECONDS });
  } else if (isLive && !hadFetchError) {
    await putJSON(env, cacheKey, match, { expirationTtl: LIVE_DETAIL_CACHE_TTL_SECONDS });
  }
  return match;
}

// 목록 크론 캐시에는 venue/득점자/라인업/스탯이 없으므로, 상세 조회는 클릭 시점에
// 업스트림을 직접 불러 짧은 TTL로 캐싱한다. 라이브·예정 경기는 캐싱하지 않고 매번 새로 불러온다
// (라인업은 킥오프 1시간 전쯤 API-Football에 올라오므로 그때그때 최신 상태를 봐야 한다).
export async function handleMatchDetail(request, env, id) {
  const cacheKey = `${KV_KEYS.detailPrefix}${id}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return json(cached);

  const match = await buildMatchDetail(env, id);
  if (!match) return json({ detail: "경기를 찾을 수 없습니다." }, 404);
  return json(match);
}
