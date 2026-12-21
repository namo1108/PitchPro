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

export async function fetchGlobalGames(dateISO) {
  const url = `${BASE}/games/allscores/?appTypeId=5&langId=1&timezoneName=UTC&userCountryId=98&sports=1&startDate=${dateISO}&endDate=${dateISO}`;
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

  const memberNames = {};
  for (const member of g.members || []) memberNames[member.id] = member.shortName || member.name;

  const homeNum = g.isHomeAwayInverted ? 2 : 1;
  return g.chartEvents.events.map((e) => {
    const isHome = e.competitorNum === homeNum;
    return {
      teamId: isHome ? match.homeTeam.id : match.awayTeam.id,
      x: isHome ? e.side : 100 - e.side,
      y: e.line,
      xg: Number(e.xg) || 0,
      xgot: Number(e.xgot) || 0,
      minute: e.time || null,
      outcome: OUTCOME_KEY[e.outcome?.id] ?? "other",
      bodyPart: e.bodyPart || null,
      playerName: memberNames[e.playerId] || null,
    };
  });
}
