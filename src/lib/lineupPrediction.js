// "경기예측" 탭(2026-12-19 요청 - 사용자가 참고로 보여준 K리그2 팬 시뮬레이터 아티팩트처럼, 라인업이
// 발표되면 선수 개인 평점(100점 만점)을 매겨서 승부예측에 반영) 전용 순수 계산 모듈. I/O 없음
// (src/lib/analysis.js와 같은 패턴) - API-Football엔 FM식 "능력치"가 없어서, 참고 아티팩트와 같은
// 성격의 추정치로 간다: 팀 시즌 득실(순위표)로 기본 공격력/수비력을 만들고, 그 선수의 이번 시즌
// 득점+도움 기여도로 팀 기본값 대비 가감한다. 실제 스카우팅 데이터가 아닌 통계 기반 참고용 추정치.
//
// src/lib/analysis.js의 computePrediction(폼/순위/상대전적 기반, 라인업 무관)과는 완전히 별개의
// 계산 경로다 - 서로 참조하지 않는다.

function clamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}

// 참고 아티팩트의 SHRINK(.75)와 같은 목적 - 시즌 초반처럼 경기 수가 적을 때 득실 비율이 극단적으로
// 튀는 걸 완만하게 눌러준다(비율 1.0 쪽으로 20% 당겨 씀).
const SHRINK = 0.8;

export function leagueAverages(flatTable) {
  let totalFor = 0;
  let totalAgainst = 0;
  let totalGames = 0;
  for (const row of flatTable) {
    totalFor += row.goalsFor || 0;
    totalAgainst += row.goalsAgainst || 0;
    totalGames += row.playedGames || 0;
  }
  if (!totalGames) return null;
  return { avgFor: totalFor / totalGames, avgAgainst: totalAgainst / totalGames };
}

// flatTable: 순위표 행 배열(여러 조/컨퍼런스가 있으면 미리 평탄화해서 넘긴다) - handleStandings/
// matchDetail.js가 이미 쓰는 { team:{id}, playedGames, goalsFor, goalsAgainst } 모양 그대로.
export function teamStrengthFromStandings(flatTable, teamId, avgs) {
  const row = flatTable.find((r) => String(r.team.id) === String(teamId));
  if (!row || !row.playedGames || !avgs?.avgFor || !avgs?.avgAgainst) return null;
  const rawAttack = row.goalsFor / row.playedGames / avgs.avgFor;
  const rawDefense = row.goalsAgainst / row.playedGames / avgs.avgAgainst;
  return {
    attack: 1 + SHRINK * (rawAttack - 1),
    defense: 1 + SHRINK * (rawDefense - 1), // >1 = 평균보다 많이 실점(수비 약함)
  };
}

// API-Football 라인업의 position은 보통 G/D/M/F 한 글자 - 혹시 다른 값이 오면 중원으로 취급.
export function normalizePos(pos) {
  const p = String(pos || "").toUpperCase();
  return ["G", "D", "M", "F"].includes(p) ? p : "M";
}

// 선수능력치 PDF DB(2026-12-19)와 API-Football 라인업 이름을 대조하기 위한 정규화 - 발음기호 제거,
// 소문자화, 영문자 외 전부 제거 후 토큰을 정렬해 이어붙인다. 토큰 정렬 덕분에 "Heung-Min Son"과
// "Son Heung-Min" 같은 이름 순서 차이가 같은 키로 모인다. PDF 추출 과정에서 깨진 발음기호(예: Mbappé
// -> Mbapp�)는 U+FFFD를 지워서 최대한 매칭을 시도하되, 그래도 못 찾으면 호출부가 undefined를 받아
// 팀 수준 밸런싱으로 자연스럽게 폴백한다.
export function normalizePlayerName(name) {
  let s = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\uFFFD/g, "")
    .toLowerCase()
    .replace(/[-']/g, " ") // "Dion-Johan" 같은 복합 이름이 토큰 2개로 분리되게(제거만 하면 붙어버림)
    .replace(/[^a-z\s]/g, " ");
  const tokens = s.split(/\s+/).filter(Boolean).sort();
  return tokens.join(" ");
}

// 포지션별로 "팀 공격력/수비력"이 그 선수 평점에 얼마나 반영되는지(공격수는 팀 공격력에 크게,
// 골키퍼는 팀 수비력에 크게 좌우됨 - 참고 아티팩트의 CAT_ADJ와 같은 아이디어).
const TEAM_ATTACK_WEIGHT = { G: 0, D: 0.25, M: 0.8, F: 1.4 };
const TEAM_DEFENSE_WEIGHT = { G: 1.4, D: 1.2, M: 0.6, F: 0.2 };
// 이번 시즌 경기당 득점+0.5*도움(gpa)이 포지션 평균보다 얼마나 높은지로 가감 - 포지션별 평균 기대치와
// 가중치/상한이 다 다르다(수비수가 골 좀 넣었다고 공격수만큼 평점이 뛰면 이상하므로 상한을 낮게 둔다).
const POS_MEAN_GPA = { G: 0, D: 0.04, M: 0.14, F: 0.32 };
const PERSONAL_K = { G: 0, D: 18, M: 22, F: 18 };
const PERSONAL_CAP = { G: 0, D: 6, M: 10, F: 15 };
// 화면에 보여줄 단일 평점(100점) = 공격/수비 두 하위 점수를 포지션별 비중으로 섞은 값.
const DISPLAY_BLEND = { G: [0, 1], D: [0.25, 0.75], M: [0.5, 0.5], F: [0.8, 0.2] };

// seasonStats: {appearances, goals, assists} (여러 대회 합산) - 없으면(신예/교체 전용 등) 포지션
// 평균치로 간주해 보너스 없이 팀 기본값 그대로 쓴다.
// abilityRating: 선수능력치 PDF DB에서 이름이 매칭된 경우의 0~100 능력치(2026-12-19) - 있으면
// 시즌 스탯 보너스 계산을 통째로 건너뛰고 공격/수비를 이 값으로 덮어쓴다(baseline은 그대로 팀 맥락
// 유지 - lineupMultipliers가 "팀 평균 대비 이 선수가 얼마나 강한지"를 그대로 반영하게 하기 위함).
export function playerSubScores(pos, teamStrength, seasonStats, abilityRating) {
  const attackBase = 50 + (teamStrength.attack - 1) * 100 * TEAM_ATTACK_WEIGHT[pos];
  const defenseBase = 50 + (1 - teamStrength.defense) * 100 * TEAM_DEFENSE_WEIGHT[pos];

  if (typeof abilityRating === "number" && Number.isFinite(abilityRating)) {
    const overridden = clamp(abilityRating, 20, 99);
    return {
      baselineAttack: clamp(attackBase, 20, 99),
      baselineDefense: clamp(defenseBase, 20, 99),
      attack: overridden,
      defense: overridden,
    };
  }

  const apps = seasonStats?.appearances || 0;
  const gpa = apps > 0 ? ((seasonStats.goals || 0) + 0.5 * (seasonStats.assists || 0)) / apps : POS_MEAN_GPA[pos];
  const bonus = apps > 0 ? clamp((gpa - POS_MEAN_GPA[pos]) * PERSONAL_K[pos], -PERSONAL_CAP[pos], PERSONAL_CAP[pos]) : 0;

  return {
    baselineAttack: clamp(attackBase, 20, 99),
    baselineDefense: clamp(defenseBase, 20, 99),
    attack: clamp(attackBase + bonus, 20, 99),
    // 공격 포인트가 많은 선수는 수비형 포지션이어도 전반적인 경기력이 좋다는 신호라 수비 쪽에도
    // 일부(30%)만 반영한다 - FW는 수비 기여를 평점에 안 섞는다(공격 보너스를 이중으로 주지 않기 위함).
    defense: clamp(defenseBase + (pos === "F" ? 0 : bonus * 0.3), 20, 99),
  };
}

function playerRating(sub, pos) {
  const [wa, wd] = DISPLAY_BLEND[pos];
  return Math.round(clamp(sub.attack * wa + sub.defense * wd, 30, 99));
}

// 확정 선발 11명의 포지션 가중 평균 공격/수비 점수 vs 같은 11명의 "팀 기본값만"(개인 보너스 0) 평균을
// 비교해서, 이 라인업이 팀 시즌 평균보다 강한지/약한지를 작은 배율로 뽑는다(±15% 이내로 clamp).
const LINEUP_ATTACK_WEIGHT = { G: 0, D: 0.6, M: 1.1, F: 1.8 };
const LINEUP_DEFENSE_WEIGHT = { G: 2.2, D: 1.8, M: 1.0, F: 0.3 };

function weightedAvg(players, key, weights) {
  let sumW = 0;
  let sumV = 0;
  for (const p of players) {
    const w = weights[p.position] ?? 1;
    sumW += w;
    sumV += w * p[key];
  }
  return sumW ? sumV / sumW : 0;
}

function lineupMultipliers(playersWithSub) {
  const attAvg = weightedAvg(playersWithSub, "attack", LINEUP_ATTACK_WEIGHT);
  const attBaseAvg = weightedAvg(playersWithSub, "baselineAttack", LINEUP_ATTACK_WEIGHT);
  const defAvg = weightedAvg(playersWithSub, "defense", LINEUP_DEFENSE_WEIGHT);
  const defBaseAvg = weightedAvg(playersWithSub, "baselineDefense", LINEUP_DEFENSE_WEIGHT);
  return {
    attackMult: clamp(1 + (attAvg - attBaseAvg) / 100, 0.85, 1.15),
    // defAvg가 기본값보다 높음(수비 평점이 더 좋음) -> 상대가 넣을 득점을 깎는 배율이라 1보다 작아져야 함.
    defenseMult: clamp(1 - (defAvg - defBaseAvg) / 100, 0.85, 1.15),
  };
}

// 순위표엔 홈/원정 득실 분리가 없어(전체 누적 득실뿐) 참고 아티팩트처럼 팀별 홈/원정 편차까지
// 계산하진 않지만, 홈 이점 자체를 아예 안 넣으면 동률 팀 매치업이 항상 정확히 반반(무승부만 더 높음)
// 으로 나와 실제 축구와 거리가 멀다 - 고정된 평균적인 홈 이점만 가볍게 반영한다.
const HOME_ADVANTAGE_ATTACK = 1.08;
const HOME_ADVANTAGE_AWAY_PENALTY = 0.93;

function poissonPmf(k, lambda) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

const MAX_GOALS = 6;

function scoreMatrix(lambdaHome, lambdaAway) {
  const M = [];
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  for (let i = 0; i <= MAX_GOALS; i++) {
    M[i] = [];
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = poissonPmf(i, lambdaHome) * poissonPmf(j, lambdaAway);
      M[i][j] = p;
      if (i > j) homeWin += p;
      else if (i === j) draw += p;
      else awayWin += p;
    }
  }
  const total = homeWin + draw + awayWin || 1;
  const homePct = Math.round((homeWin / total) * 100);
  const drawPct = Math.round((draw / total) * 100);
  return { M, homeWinPct: homePct, drawPct, awayWinPct: 100 - homePct - drawPct };
}

function topScorelines(M, n = 3) {
  const flat = [];
  for (let i = 0; i < M.length; i++) {
    for (let j = 0; j < M[i].length; j++) flat.push({ home: i, away: j, pct: M[i][j] * 100 });
  }
  flat.sort((a, b) => b.pct - a.pct);
  return flat.slice(0, n).map((s) => ({ home: s.home, away: s.away, pct: Math.round(s.pct * 10) / 10 }));
}

// match: canonical match object(homeTeam/awayTeam.id, lineups)
// flatStandingsTable: 이 대회 순위표 행 배열(여러 조는 미리 평탄화해서 전달)
// playerStatsByPlayerId: { [playerId]: {appearances, goals, assists} } (이번 시즌 전 대회 합산, 선택)
// playerAbilityRatingById: { [playerId]: rating(0~100) } (선수능력치 PDF DB에서 이름 매칭까지 끝낸
// 결과 - 이름 매칭 자체는 matchDetail.js가 담당한다. 라인업 p.name은 "T. Yasui"식 약칭이라 이 모듈
// 안에서 직접 매칭하면 거의 항상 실패하기 때문. 매칭 안 된 선수는 기존 시즌 스탯 기반 로직 그대로.)
export function buildLineupPrediction(match, flatStandingsTable, playerStatsByPlayerId = {}, playerAbilityRatingById = {}) {
  if (!match.lineups || match.lineups.length < 2) return { ready: false };
  if (!flatStandingsTable || !flatStandingsTable.length) return { ready: false };

  const homeLineup = match.lineups.find((l) => String(l.teamId) === String(match.homeTeam.id));
  const awayLineup = match.lineups.find((l) => String(l.teamId) === String(match.awayTeam.id));
  if (!homeLineup?.startXI?.length || !awayLineup?.startXI?.length) return { ready: false };

  const avgs = leagueAverages(flatStandingsTable);
  const homeStrength = avgs && teamStrengthFromStandings(flatStandingsTable, match.homeTeam.id, avgs);
  const awayStrength = avgs && teamStrengthFromStandings(flatStandingsTable, match.awayTeam.id, avgs);
  if (!homeStrength || !awayStrength) return { ready: false };

  const buildTeamPlayers = (lineup, strength) =>
    lineup.startXI.map((p) => {
      const pos = normalizePos(p.position);
      const sub = playerSubScores(pos, strength, playerStatsByPlayerId[p.id], playerAbilityRatingById[p.id]);
      return { id: p.id, name: p.name, number: p.number, position: pos, rating: playerRating(sub, pos), sub };
    });

  const homePlayers = buildTeamPlayers(homeLineup, homeStrength);
  const awayPlayers = buildTeamPlayers(awayLineup, awayStrength);

  const homeMults = lineupMultipliers(homePlayers.map((p) => ({ position: p.position, ...p.sub })));
  const awayMults = lineupMultipliers(awayPlayers.map((p) => ({ position: p.position, ...p.sub })));

  const expectedHome = clamp(
    avgs.avgFor * homeStrength.attack * awayStrength.defense * homeMults.attackMult * awayMults.defenseMult * HOME_ADVANTAGE_ATTACK,
    0.3,
    4.5
  );
  const expectedAway = clamp(
    avgs.avgFor * awayStrength.attack * homeStrength.defense * awayMults.attackMult * homeMults.defenseMult * HOME_ADVANTAGE_AWAY_PENALTY,
    0.3,
    4.5
  );

  const { M, homeWinPct, drawPct, awayWinPct } = scoreMatrix(expectedHome, expectedAway);

  const stripSub = (p) => ({ id: p.id, name: p.name, number: p.number, position: p.position, rating: p.rating });

  return {
    ready: true,
    home: { teamId: match.homeTeam.id, formation: homeLineup.formation || null, players: homePlayers.map(stripSub) },
    away: { teamId: match.awayTeam.id, formation: awayLineup.formation || null, players: awayPlayers.map(stripSub) },
    winProb: { home: homeWinPct, draw: drawPct, away: awayWinPct },
    expectedGoals: { home: Math.round(expectedHome * 100) / 100, away: Math.round(expectedAway * 100) / 100 },
    topScorelines: topScorelines(M, 3),
  };
}

// "경기예측" 탭을 좌우 분할 피치 + 포메이션/전술 슬라이더가 있는 시뮬레이터로 확장(2026-12-18 요청)
// 하면서 추가 - 프론트(frontend/js/lineupPredictionSim.js, 수식을 반드시 이 파일과 맞춰야 함)가
// 포메이션/슬라이더/선수 교체를 바꿀 때마다 처음부터 다시 계산할 수 있도록, buildLineupPrediction이
// 내부적으로만 쓰던 teamStrength/avgFor와 "선발+교체 전원"의 서브스코어를 그대로 내려준다. 기존
// buildLineupPrediction은 건드리지 않고(하위 호환), 반환 모양이 다른 별도 함수로 추가한다.
export function buildPlayerPool(match, flatStandingsTable, playerStatsByPlayerId = {}, playerAbilityRatingById = {}) {
  if (!match.lineups || match.lineups.length < 2) return null;
  if (!flatStandingsTable || !flatStandingsTable.length) return null;

  const homeLineup = match.lineups.find((l) => String(l.teamId) === String(match.homeTeam.id));
  const awayLineup = match.lineups.find((l) => String(l.teamId) === String(match.awayTeam.id));
  if (!homeLineup?.startXI?.length || !awayLineup?.startXI?.length) return null;

  const avgs = leagueAverages(flatStandingsTable);
  const homeStrength = avgs && teamStrengthFromStandings(flatStandingsTable, match.homeTeam.id, avgs);
  const awayStrength = avgs && teamStrengthFromStandings(flatStandingsTable, match.awayTeam.id, avgs);
  if (!homeStrength || !awayStrength) return null;

  const buildPoolSide = (lineup, strength) => {
    const startIds = new Set(lineup.startXI.map((p) => String(p.id)));
    const everyone = [...lineup.startXI, ...(lineup.substitutes || [])];
    return {
      teamId: lineup.teamId,
      formation: lineup.formation || null,
      strength,
      players: everyone.map((p) => {
        const pos = normalizePos(p.position);
        const sub = playerSubScores(pos, strength, playerStatsByPlayerId[p.id], playerAbilityRatingById[p.id]);
        return {
          id: p.id,
          name: p.name,
          number: p.number,
          position: pos,
          baselineAttack: sub.baselineAttack,
          baselineDefense: sub.baselineDefense,
          attack: sub.attack,
          defense: sub.defense,
          rating: playerRating(sub, pos),
          inStartXI: startIds.has(String(p.id)),
        };
      }),
    };
  };

  return {
    avgFor: avgs.avgFor,
    home: buildPoolSide(homeLineup, homeStrength),
    away: buildPoolSide(awayLineup, awayStrength),
  };
}
