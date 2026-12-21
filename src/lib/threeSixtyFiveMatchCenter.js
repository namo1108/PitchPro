// 2026-12-21 - WhoScored/SoccerStats/BeSoccer는 전부 Cloudflare나 자체 JS 챌린지로 막혀 있는데
// (403/"Just a moment..."/Client Challenge, 전부 확인함), 365scores.com은 인증 헤더 하나 없이 그냥
// 열려 있다. 그리고 결정적으로 매치 상세 응답의 "chartEvents.events"에 슈팅 1개당 실제 피치 좌표
// (line=가로, side=세로, "공격 방향 기준" 0~100)와 xG/xGOT/부위/결과/선수/분이 전부 들어있다 -
// Goal.com/Flashscore에도 없던 "진짜 슈팅맵" 데이터(사용자가 WhoScored/SoccerStats/BeSoccer 링크를
// 차례로 보여주며 요청, 결국 365scores에서 확인됨).
//
// - /web/games/allscores/?...&startDate=&endDate= : 날짜 하나로 전 세계 모든 대회 경기를 한 번에
//   돌려주는 전역 피드(Goal.com의 live-scores, Flashscore의 f_1_0_9_ko_1과 같은 역할) - 대회ID를
//   몰라도 팀명+킥오프 시각만으로 바로 경기를 찾을 수 있어서 대회별 등록이 아예 필요 없다.
// - /web/game/?...&gameId= : 경기 상세. hasShotChart가 true면 chartEvents.events에 슈팅별 좌표가
//   있다. competitorNum(1/2)이 실제 홈/원정 어느 쪽인지는 isHomeAwayInverted로 뒤집힐 수 있다.
//   "side" 값은 실측 결과 홈/원정 모두 70~98 범위로 겹쳐 나온다 - 즉 "자기가 공격하는 골대" 기준으로
//   이미 정규화돼 있다(뒤집을 필요 없이 그대로 쓰면 양 팀 슈팅이 같은 쪽에 몰리는데, 피치 양 끝에
//   각각 보여주려면 원정팀만 100-side로 미러링한다). members 배열이 playerId->이름 매핑을 준다.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const BASE = "https://webws.365scores.com/web";
const KICKOFF_TOLERANCE_SECONDS = 180;

async function fetchJson(url) {
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`365scores ${url} ${res.status}`);
  return res.json();
}

function namesOverlap(a, b) {
  if (!a || !b) return false;
  const na = a.replace(/\s+/g, "").toLowerCase();
  const nb = b.replace(/\s+/g, "").toLowerCase();
  return na.includes(nb) || nb.includes(na);
}

// startDate=endDate=같은 날짜로 주면(하루만) 경기가 실제로 그 날짜(UTC 기준) 안에 있어도 빠지는
// 경우가 실측으로 확인됐다(Arsenal vs Man Utd, 킥오프 2026-12-20T16:30Z인데 startDate=endDate=
// "2026-12-20" 단일 조회엔 아예 안 잡히고, startDate=2026-12-20&endDate=2026-12-21로 하루 더
// 넓혀야 잡힘 - 아마 내부적으로 한국 시간대(이 경기 기준 2026-12-21 01:30 KST) 등 다른 기준으로
// 날짜를 나누는 듯). 그래서 항상 다음날까지 하루 여유를 둬서 조회한다.
function addOneDay(dateISO) {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export async function fetchGlobalGames(dateISO) {
  // timezoneName=UTC로 주면(IANA 표준명이 아니라서인 듯) 날짜 범위를 줘도 하루치만 돌아온다 -
  // 실측으로 확인된 "Asia/Seoul"을 그대로 쓴다(어차피 한국 사용자 대상 앱).
  const url = `${BASE}/games/allscores/?appTypeId=5&langId=1&timezoneName=Asia/Seoul&userCountryId=98&sports=1&startDate=${dateISO}&endDate=${addOneDay(dateISO)}`;
  const json = await fetchJson(url);
  return json.games || [];
}

export function find365MatchId(games, match) {
  const targetKickoff = Math.round(new Date(match.utcDate).getTime() / 1000);
  for (const g of games) {
    if (!g.startTime) continue;
    const kickoff = Math.round(new Date(g.startTime).getTime() / 1000);
    if (Math.abs(kickoff - targetKickoff) > KICKOFF_TOLERANCE_SECONDS) continue;
    if (namesOverlap(g.homeCompetitor?.name, match.homeTeam.name) && namesOverlap(g.awayCompetitor?.name, match.awayTeam.name)) {
      return g.id;
    }
  }
  return null;
}

// outcome.id는 언어와 무관하게 안정적인 값이라 이걸로 분류한다(outcome.name은 langId별 번역 문자열이라
// 안 쓴다). 0=골/1=빗나감/2=선방/3=골대/4=막힘으로 실측 확인.
const OUTCOME_KEY = { 0: "goal", 1: "miss", 2: "saved", 3: "post", 4: "blocked" };

export async function fetch365ShotMap(gameId, match) {
  const json = await fetchJson(`${BASE}/game/?appTypeId=5&langId=1&timezoneName=UTC&gameId=${gameId}`);
  const g = json.game;
  if (!g?.hasShotChart || !g.chartEvents?.events?.length) return null;

  const memberMeta = {};
  for (const member of g.members || []) {
    memberMeta[member.id] = { name: member.shortName || member.name, athleteId: member.athleteId || null };
  }

  const homeNum = g.isHomeAwayInverted ? 2 : 1;
  return g.chartEvents.events.map((e) => {
    const isHome = e.competitorNum === homeNum;
    const meta = memberMeta[e.playerId] || {};
    return {
      teamId: isHome ? match.homeTeam.id : match.awayTeam.id,
      x: isHome ? e.side : 100 - e.side,
      y: e.line,
      xg: Number(e.xg) || 0,
      xgot: Number(e.xgot) || 0,
      minute: e.time || null,
      outcome: OUTCOME_KEY[e.outcome?.id] ?? "other",
      bodyPart: e.bodyPart || null,
      playerName: meta.name || null,
      athleteId: meta.athleteId || null,
      // "골문 안 어디로 들어갔는지"(outcome.y=가로/outcome.z=높이, 둘 다 0~100) - 막힌 슈팅처럼 골문
      // 평면까지 도달 못 한 경우는 z가 아예 안 온다(실측 확인) - 그런 경우 골문 미니뷰는 생략한다.
      goalY: typeof e.outcome?.y === "number" ? e.outcome.y : null,
      goalZ: typeof e.outcome?.z === "number" ? e.outcome.z : null,
      goalDescription: e.goalDescription || null,
    };
  });
}
