import { getJSON } from "../lib/kv.js";
import { KV_KEYS } from "../lib/config.js";
import { renderShareCardImage } from "../lib/goalImage.js";
import { getAuthedUser } from "../lib/auth.js";

const PNG_HEADERS = {
  "content-type": "image/png",
  // 경기 결과는 끝난 뒤엔 안 바뀌니 넉넉히 캐싱해도 된다 - 같은 경기를 여러 명이 공유해도 매번 새로
  // 안 그린다. 라이브 중인 경기는 짧게만 캐싱(스코어가 계속 바뀜).
  "cache-control": "public, max-age=1800",
};
const LIVE_PNG_HEADERS = { "content-type": "image/png", "cache-control": "public, max-age=30" };

const STATUS_LABEL = { IN_PLAY: "LIVE", PAUSED: "HT", FINISHED: "FT" };

async function findMatch(env, matchId) {
  const blob = await getJSON(env, KV_KEYS.matches);
  return (blob?.matches || []).find((m) => String(m.id) === String(matchId)) || null;
}

function predictionLabelFor(record, home, away) {
  if (!record) return null;
  if (!record.resolved) return `내 예측 ${record.homeGuess}-${record.awayGuess}`;
  const exact = record.finalPoints >= 15;
  const correct = record.finalPoints > 0;
  return `내 예측 ${record.homeGuess}-${record.awayGuess} ${exact ? "· 정확히 적중! 🎯" : correct ? "· 결과 적중" : "· 빗나감"}`;
}

// 매치데이 원탭 공유 카드 - 예정 경기 공유(2027-01 지시서)용. 예정 경기는 아직 승부 결과가 없어서
// predictionLabelFor(적중 여부 포함)를 그대로 못 쓰고, 내가 입력해둔 예측 스코어만 보여준다.
function pendingPredictionLabel(record) {
  if (!record) return null;
  return `내 예측 ${record.homeGuess}-${record.awayGuess}`;
}

function formatKickoffLabel(utcDate) {
  if (!utcDate) return null;
  return new Date(utcDate).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "long",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 경기 상세를 열어본 적 있어서 detail 캐시(matchDetail.js buildMatchDetail가 통째로 저장해둔 match
// 객체)가 남아있으면 거기 붙어있는 statistics(팀별 xg/shotsTotal)까지 재사용한다 - 공유 버튼 클릭
// 한 번 때문에 API-Football을 추가로 부르진 않으니, 아무도 상세를 안 열어본 경기는 조용히 생략된다.
function shotXgSummaryLabel(detail, homeTeamId, awayTeamId) {
  const stats = detail?.statistics;
  if (!stats || stats.length < 2) return null;
  const home = stats.find((s) => s.teamId === String(homeTeamId))?.stats;
  const away = stats.find((s) => s.teamId === String(awayTeamId))?.stats;
  if (!home || !away) return null;

  const parts = [];
  if (home.shotsTotal != null || away.shotsTotal != null) {
    parts.push(`슈팅 ${home.shotsTotal ?? "-"} : ${away.shotsTotal ?? "-"}`);
  }
  if (home.xg != null || away.xg != null) {
    parts.push(`xG ${Number(home.xg ?? 0).toFixed(2)} : ${Number(away.xg ?? 0).toFixed(2)}`);
  }
  return parts.length ? parts.join("  ·  ") : null;
}

export async function handleMatchShareImage(request, env, matchId) {
  try {
    const url = new URL(request.url);
    const mode = url.searchParams.get("mode") === "pre" ? "pre" : "post";

    const match = await findMatch(env, matchId);
    if (!match) return new Response(null, { status: 404 });

    const user = await getAuthedUser(request, env);

    // ?mode=pre - 아직 스코어가 없는 예정 경기도 "대진표 예고" 카드로 공유할 수 있게 한다(2027-01
    // 지시서). 프론트는 킥오프 전 경기 상세에서만 이 모드로 버튼을 연결하지만, 여기서도 스코어 유무로
    // 다시 분기하지 않고 요청받은 모드를 그대로 따른다 - 쿼리스트링을 직접 조작해도 예고 카드를
    // 만드는 것 자체는 위험하지 않다.
    if (mode === "pre") {
      let predictionLabel = null;
      if (user) {
        const record = await getJSON(env, `${KV_KEYS.predictionPrefix}${user.username}:${matchId}`);
        predictionLabel = pendingPredictionLabel(record);
      }

      const png = await renderShareCardImage(env, {
        mode: "pre",
        competitionName: match.competition?.name,
        homeTeam: match.homeTeam.shortName || match.homeTeam.name,
        homeCrestUrl: match.homeTeam.crest,
        awayTeam: match.awayTeam.shortName || match.awayTeam.name,
        awayCrestUrl: match.awayTeam.crest,
        kickoffLabel: formatKickoffLabel(match.utcDate),
        predictionLabel,
      });
      return new Response(png, { headers: PNG_HEADERS });
    }

    const home = match.score?.fullTime?.home;
    const away = match.score?.fullTime?.away;
    if (home === null || home === undefined || away === null || away === undefined) {
      return new Response(null, { status: 404 });
    }

    const detail = await getJSON(env, `${KV_KEYS.detailPrefix}${matchId}`);
    const goalEvents = detail?.goalEvents || [];
    const homeScorers = goalEvents.filter((g) => g.teamId === String(match.homeTeam.id));
    const awayScorers = goalEvents.filter((g) => g.teamId === String(match.awayTeam.id));
    const shotXgLabel = shotXgSummaryLabel(detail, match.homeTeam.id, match.awayTeam.id);

    let predictionLabel = null;
    if (user) {
      const record = await getJSON(env, `${KV_KEYS.predictionPrefix}${user.username}:${matchId}`);
      predictionLabel = predictionLabelFor(record, home, away);
    }

    const png = await renderShareCardImage(env, {
      mode: "post",
      competitionName: match.competition?.name,
      homeTeam: match.homeTeam.shortName || match.homeTeam.name,
      homeCrestUrl: match.homeTeam.crest,
      awayTeam: match.awayTeam.shortName || match.awayTeam.name,
      awayCrestUrl: match.awayTeam.crest,
      homeScore: home,
      awayScore: away,
      statusLabel: STATUS_LABEL[match.status] || match.status,
      homeScorers,
      awayScorers,
      predictionLabel,
      shotXgLabel,
    });

    const isLive = match.status === "IN_PLAY" || match.status === "PAUSED";
    return new Response(png, { headers: isLive ? LIVE_PNG_HEADERS : PNG_HEADERS });
  } catch (err) {
    console.error("match share image render failed:", err);
    return new Response(null, { status: 500 });
  }
}
