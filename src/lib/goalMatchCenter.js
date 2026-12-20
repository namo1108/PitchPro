// Goal.com(goal.com) 영문판 - 인증/봇차단 없이 열려있다(2026-12-20 확인, SofaScore/WhoScored와
// 달리 Cloudflare challenge가 안 걸림). 빅5리그+에레디비지에+J1리그 라인업 알림을 API-Football과
// 경쟁시켜 더 빨리 뜨는 쪽을 쓰려고 붙였다(notifyLineups.js) - kleague.com을 K리그에 쓴 것과 같은
// 패턴이다. 페이지에 박힌 Next.js __NEXT_DATA__ JSON을 그대로 읽는다(별도 API 호출 아님).
//
// /en/live-scores 한 페이지에 전 세계 대회 경기가 한꺼번에 들어있어 대회별 식별자를 따로 구할
// 필요가 없다 - 경기당 한 번씩 "라이브스코어" 전체 목록에서 킥오프시각+팀명이 일치하는 항목을 찾는다.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const NEXT_DATA_MARKER = '__NEXT_DATA__" type="application/json">';
const KICKOFF_TOLERANCE_SECONDS = 180;

function extractNextData(html) {
  const start = html.indexOf(NEXT_DATA_MARKER);
  if (start === -1) throw new Error("goal.com: __NEXT_DATA__ not found");
  const from = start + NEXT_DATA_MARKER.length;
  const end = html.indexOf("</script>", from);
  return JSON.parse(html.slice(from, end));
}

async function fetchGoalPage(url) {
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`goal.com ${url} ${res.status}`);
  return extractNextData(await res.text());
}

// "/en/live-scores" - 전 세계 대회를 경기 주간 단위로 묶어 돌려준다(대회당 { competition, matches }).
export async function fetchGoalLiveScores() {
  const json = await fetchGoalPage("https://www.goal.com/en/live-scores");
  return Object.values(json.props?.pageProps?.content?.liveScores || {});
}

// 라이브스코어 쪽 팀명 표기가 우리 쪽과 다르게 들어올 때를 대비해(예: "AFC Bournemouth" vs
// "Bournemouth") 공백을 없애고 부분 포함으로 비교한다 - flashscoreMatchCenter.js의 namesOverlap과 같다.
function namesOverlap(a, b) {
  if (!a || !b) return false;
  const na = a.replace(/\s+/g, "").toLowerCase();
  const nb = b.replace(/\s+/g, "").toLowerCase();
  return na.includes(nb) || nb.includes(na);
}

// 라이브스코어 그룹들(fetchGoalLiveScores 결과)에서 이 경기와 같은 경기를 찾아 Goal.com 이벤트ID를 돌려준다.
export function findGoalMatchId(groups, match) {
  const targetKickoff = Math.round(new Date(match.utcDate).getTime() / 1000);
  for (const group of groups) {
    for (const m of group.matches || []) {
      const kickoff = Math.round(new Date(m.startDate).getTime() / 1000);
      if (Math.abs(kickoff - targetKickoff) > KICKOFF_TOLERANCE_SECONDS) continue;
      if (namesOverlap(m.teamA?.name, match.homeTeam.name) && namesOverlap(m.teamB?.name, match.awayTeam.name)) {
        return m.id;
      }
    }
  }
  return null;
}

// 이 경기의 공식 확정 라인업이 Goal.com에 떴는지만 본다(내용은 안 씀 - URL의 슬러그 텍스트는
// 아무 값이나 넣어도 되고 경로 끝의 id만 실제로 조회에 쓰인다, 2026-12-20 확인).
export async function hasGoalLineups(eventId) {
  const json = await fetchGoalPage(`https://www.goal.com/en/match/x/lineups/${eventId}`);
  const lineups = json.props?.pageProps?.content?.match?.lineups;
  if (!lineups?.confirmed) return false;
  return (lineups.teamA?.lineup?.length || 0) > 0 || (lineups.teamB?.lineup?.length || 0) > 0;
}
