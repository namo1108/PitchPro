import { getJSON, putJSON } from "../lib/kv.js";
import { KV_KEYS, NATIONAL_TEAM_COMPETITION_CODES } from "../lib/config.js";
import * as apiFootball from "../sources/apiFootball.js";
import { loadSubscriptions, filterInterested, sendToSubscriber } from "../lib/subscriptions.js";
import { findKLeagueGameRef, fetchKLeagueMatchPageHtml, parseKLeagueLineups } from "../lib/kleagueMatchCenter.js";
import { fetchGoalLiveScores, findGoalMatchId, hasGoalLineups, GOAL_CODES } from "../lib/goalMatchCenter.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// API-Football은 공식 확정 라인업을 킥오프 20~40분 전쯤에야 API로 내려주는 경우가 많아, K리그
// 경기만큼은 자체 공식 사이트(kleague.com)에서 먼저 올라왔는지도 같이 확인한다(2026-12-20 사용자
// 요청 - "풋몹은 1시간 전에 뜨는데 우리는 30분에 온다"). matchDetail.js의 fillFromKLeague와 같은
// 소스지만, 여기서는 알림 발송 여부 판단용으로 라인업 존재 유무만 보고 내용은 저장하지 않는다.
const KLEAGUE_CODES = new Set(["KL1", "KL2"]);
async function hasKLeagueLineups(env, match) {
  if (!KLEAGUE_CODES.has(match.competition.code)) return false;
  try {
    const ref = await findKLeagueGameRef(env, match.id);
    if (!ref) return false;
    const html = await fetchKLeagueMatchPageHtml(ref);
    const lineups = parseKLeagueLineups(html, match.homeTeam.id, match.awayTeam.id);
    return lineups.length >= 2;
  } catch {
    return false;
  }
}

// 킥오프 60분 전부터 확인 시작(사용자 요청, 2026-08-08 - API-Football은 보통 킥오프 1시간 전쯤 라인업을 올림).
// 한 번 발표됐다고 확인되면(match.lineupsAnnounced=true) 그 경기는 다시 조회하지 않는다 -> API 절약.
// 이 플래그는 /api/matches 응답에도 그대로 실려 나가서, 프론트가 경기 상세를 매번 다시 안 불러도
// 목록만 보고 "라인업 발표됨"을 알 수 있다(예전엔 프론트가 30초마다 후보 경기 상세를 직접 조회해서
// API 요청이 폭증했었음).
const WINDOW_MAX_MS = 60 * 60 * 1000;
// 라인업이 유독 늦게(킥오프 직전~직후) 올라오는 경기가 있는데, 예전엔 상태가 SCHEDULED/TIMED일 때만
// 후보로 봐서 킥오프와 동시에 IN_PLAY로 넘어가버리면 그 경기는 영영 다시 확인을 안 했다 - 실제 데이터는
// 있는데도 lineupsAnnounced가 끝까지 false로 남고 알림도 안 나간 사고(부천FC1995 vs 광주FC, 2026-08-08
// 확인). 킥오프 후 20분까지는 계속 후보에 포함시켜 늦게 올라온 라인업도 잡아낸다.
const POST_KICKOFF_GRACE_MS = 20 * 60 * 1000;
const NOTIFIED_TTL_SECONDS = 6 * 60 * 60;
const NOTIFIED_KEY_PREFIX = "lineupnotified:";

// 빅5리그/에레디비지에/J1리그는 kleague.com 같은 자체 공식 소스가 없어서, 같은 역할을 Goal.com으로
// 대신한다(2026-12-20 - "프리미어리그, 분데스리가... J리그는 안 되냐" 사용자 요청). SofaScore/WhoScored와
// 달리 Goal.com은 봇 차단이 없어 바로 붙일 수 있었다 - 실제로 API-Football보다 빠른지는 아직 실전
// 검증 전이라, kleague.com과 같은 "경쟁시켜서 먼저 뜨는 쪽 사용" 패턴을 그대로 따른다.
// GOAL_CODES는 goalMatchCenter.js에 있다 - matchDetail.js의 통계 보강(fillFromGoalStats)도 같은
// 범위를 써서 한 곳에서만 관리한다.

export async function notifyLineups(env) {
  const matchesBlob = await getJSON(env, KV_KEYS.matches);
  const all = matchesBlob?.matches || [];
  const now = Date.now();

  const subscriptions = await loadSubscriptions(env);

  // pollLiveMatches.js가 live=all로 전세계 라이브 경기를 전부 캐시에 합쳐두기 때문에, 여기서
  // 상태/시간대만 보고 후보를 걸러내면 아무도 구독 안 한 해외 하부리그 경기까지 매 틱 라인업을
  // 조회하게 된다(detectCardsAndNotify.js의 watchedLive와 같은 이유로 API-Football 레이트리밋을
  // 갉아먹는 주범 중 하나였음, 2026-08-22). 구독자가 실제로 관심 있는 경기만 조회한다.
  // 국가대표 대회(NATIONAL_TEAM_COMPETITION_CODES)는 예외 - 경기 수 자체가 국제 A매치 주간에만
  // 소수라 부담이 작고, 아무도 그 나라를 즐겨찾기 안 해도 "라인업 발표됨" 표시는 항상 나와야 한다
  // (2026-09-26 사용자 요청).
  const candidates = all.filter((m) => {
    if (m.lineupsAnnounced) return false; // 이미 확인 끝난 경기는 다시 안 봄
    if (!["SCHEDULED", "TIMED", "IN_PLAY"].includes(m.status)) return false;
    const untilKickoff = new Date(m.utcDate).getTime() - now;
    if (untilKickoff <= -POST_KICKOFF_GRACE_MS || untilKickoff > WINDOW_MAX_MS) return false;
    return NATIONAL_TEAM_COMPETITION_CODES.has(m.competition.code) || filterInterested(subscriptions, m).length > 0;
  });

  if (!candidates.length) return;

  // Goal.com 라이브스코어 목록은 경기 하나하나가 아니라 한 번에 전 대회를 긁어오는 페이지라, 후보
  // 중 빅5리그/에레디비지에/J1리그가 하나라도 있으면 이번 틱에 딱 한 번만 받아 모든 후보가 공유한다.
  const needsGoal = candidates.some((m) => GOAL_CODES.has(m.competition.code));
  const goalGroups = needsGoal
    ? await fetchGoalLiveScores().catch((err) => {
        console.error("goal.com livescores fetch failed:", err);
        return null;
      })
    : null;

  let matchesChanged = false;

  // 경기 사이에 짧게 쉬어서 여러 경기를 한꺼번에(대기 없이) 조회할 때 순간 호출량이 튀는 걸 막는다
  // (2026-09-20, "레이트리밋이 계속 걸린다" 재조사 중 발견 - 일일/시간별 총량 자체는 여유 있었음).
  for (const [idx, match] of candidates.entries()) {
    if (idx > 0) await sleep(250);
    let announced = false;
    try {
      const lineupsRaw = await apiFootball.getFixtureLineups(env, match.id);
      announced = Boolean(lineupsRaw.response && lineupsRaw.response.length >= 2);
    } catch {
      // 무시 - 아래 kleague.com 폴백으로 이어간다
    }
    if (!announced) announced = await hasKLeagueLineups(env, match);
    if (!announced && goalGroups && GOAL_CODES.has(match.competition.code)) {
      const goalId = findGoalMatchId(goalGroups, match);
      if (goalId) {
        try {
          announced = await hasGoalLineups(goalId);
        } catch (err) {
          console.error("goal.com lineups fetch failed:", err);
        }
      }
    }
    if (!announced) continue; // 아직 미발표

    match.lineupsAnnounced = true;
    matchesChanged = true;

    const notifiedKey = `${NOTIFIED_KEY_PREFIX}${match.id}`;
    const alreadyNotified = subscriptions.length ? await env.CACHE.get(notifiedKey) : true;
    if (!alreadyNotified) {
      // 즐겨찾기 팀(teamIds)뿐 아니라 🔔로 이 경기만 개별 지정한(matchIds) 구독자도 대상에 포함해야 한다
      // (예전엔 teamIds만 봐서 즐겨찾기 안 한 팀 경기를 개별 알림 켜둬도 라인업 알림이 안 갔었음).
      const interested = filterInterested(subscriptions, match);
      if (interested.length) {
        const image = `/api/notif-image/status?homeTeam=${encodeURIComponent(
          match.homeTeam.shortName || match.homeTeam.name
        )}&homeCrest=${encodeURIComponent(match.homeTeam.crest || "")}&awayTeam=${encodeURIComponent(
          match.awayTeam.shortName || match.awayTeam.name
        )}&awayCrest=${encodeURIComponent(match.awayTeam.crest || "")}&badge=${encodeURIComponent("LINEUP")}&color=${encodeURIComponent(
          "#24e583"
        )}`;
        const payload = {
          type: "lineup",
          title: "📋 라인업 발표",
          body: `${match.homeTeam.shortName || match.homeTeam.name} vs ${match.awayTeam.shortName || match.awayTeam.name} 라인업이 발표됐습니다.`,
          matchId: match.id,
          image,
        };
        for (const sub of interested) {
          // 라인업은 양 팀이 함께 발표되니 "이 알림이 어느 팀 때문인지"는 구독자별로 다르다 - 즐겨찾는
          // 쪽 팀 id로 팀별 알림 종류 override를 확인한다(둘 다 즐겨찾기했으면 홈팀 기준).
          const teamId = sub.teamIds?.includes(match.homeTeam.id)
            ? match.homeTeam.id
            : sub.teamIds?.includes(match.awayTeam.id)
              ? match.awayTeam.id
              : null;
          try {
            await sendToSubscriber(env, sub, payload, teamId);
          } catch (err) {
            console.error("lineup push send failed:", err);
          }
        }
      }
      try {
        await env.CACHE.put(notifiedKey, "1", { expirationTtl: NOTIFIED_TTL_SECONDS });
      } catch (err) {
        console.error(`lineup-notified flag write failed for ${match.id}:`, err);
      }
    }
  }

  if (matchesChanged) {
    await putJSON(env, KV_KEYS.matches, matchesBlob);
  }
}
