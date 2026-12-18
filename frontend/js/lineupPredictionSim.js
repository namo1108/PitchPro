// "경기예측" 탭의 포메이션/전술 슬라이더/선수 교체 미니 시뮬레이터(2026-12-18 확장) 전용 순수 계산
// 모듈. src/lib/lineupPrediction.js와 짝을 이룬다 - 그 파일이 서버에서 "발표된 라인업 그대로"의
// 1회성 예측을 만들 때 쓰는 라인업 가중치(LINEUP_ATTACK_WEIGHT 등)·홈 어드밴티지·포아송 계산을
// 그대로 복사해 왔다. frontend/는 정적 자산이라 src/(Workers 백엔드 코드)를 import할 수 없어서
// 부득이하게 중복시킨 것 - 두 파일 중 하나를 고치면 반드시 다른 쪽도 맞춰야 한다.
//
// 선수 개별 평점(rating)은 백엔드가 이미 계산해서 내려준 값(match.lineupPrediction.pool)을 그대로
// 쓰고 여기서 다시 계산하지 않는다 - 포메이션/슬라이더/선수 교체는 "이 라인업/전술로 싸우면 팀
// 단위 결과가 어떻게 달라지는지"만 바꾸고, 선수 개인 평점 자체(시즌 기록 기반)는 바뀌지 않는다.

const LINEUP_ATTACK_WEIGHT = { G: 0, D: 0.6, M: 1.1, F: 1.8 };
const LINEUP_DEFENSE_WEIGHT = { G: 2.2, D: 1.8, M: 1.0, F: 0.3 };
const HOME_ADVANTAGE_ATTACK = 1.08;
const HOME_ADVANTAGE_AWAY_PENALTY = 0.93;
const MAX_GOALS = 6;

function clamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}

// 포메이션 틀 - [버킷(G/D/M/F), 인원수, 피치 x좌표(0=자기 골라인, 105=하프라인 건너 끝)]. 참고
// 아티팩트의 FORMS 숫자를 그대로 가져왔다(이미 검증된 배치). 2~5번째 항목처럼 버킷이 같은 줄이
// 두 번 나오면(4-2-3-1의 수비형 2명 + 공격형 3명 등) 그 버킷 안에서 순서대로 채워진다.
export const FORMATIONS = {
  "3-4-3": [["G", 1, 4], ["D", 3, 15], ["M", 4, 29], ["F", 3, 44]],
  "3-5-2": [["G", 1, 4], ["D", 3, 15], ["M", 5, 28], ["F", 2, 44]],
  "4-3-3": [["G", 1, 4], ["D", 4, 15], ["M", 3, 29], ["F", 3, 44]],
  "4-4-2": [["G", 1, 4], ["D", 4, 15], ["M", 4, 31], ["F", 2, 44]],
  "4-2-3-1": [["G", 1, 4], ["D", 4, 14], ["M", 2, 24], ["M", 3, 36], ["F", 1, 46]],
  "5-4-1": [["G", 1, 4], ["D", 5, 14], ["M", 4, 31], ["F", 1, 45]],
  "4-1-4-1": [["G", 1, 4], ["D", 4, 14], ["M", 1, 23], ["M", 4, 31], ["F", 1, 46]],
};

export const PITCH_WIDTH = 105;
export const PITCH_HEIGHT = 68;

// 현재 피치 위 11명(currentXiIds) + 전체 소집 명단(poolPlayers, 선발+교체)을 받아 새 포메이션 틀에
// 맞춰 다시 배치한다. 버킷별로 "현재 선발 우선 -> 그다음 벤치를 평점 높은 순"으로 정렬해 필요한
// 인원수만큼 뽑는다 - 아티팩트의 bestXI보다 단순한 그리디 근사치(완벽한 적성 재배치가 아님).
export function assignFormation(poolPlayers, currentXiIds, formationKey) {
  const columns = FORMATIONS[formationKey];
  if (!columns) return [];
  const xiSet = new Set(currentXiIds);

  const byBucket = { G: [], D: [], M: [], F: [] };
  poolPlayers.forEach((p) => {
    if (byBucket[p.position]) byBucket[p.position].push(p);
  });
  Object.keys(byBucket).forEach((b) => {
    byBucket[b].sort((a, c) => {
      const aIn = xiSet.has(a.id) ? 1 : 0;
      const cIn = xiSet.has(c.id) ? 1 : 0;
      if (aIn !== cIn) return cIn - aIn;
      return c.rating - a.rating;
    });
  });

  const neededByBucket = {};
  columns.forEach(([bucket, count]) => {
    neededByBucket[bucket] = (neededByBucket[bucket] || 0) + count;
  });

  const chosen = [];
  const chosenIds = new Set();
  Object.keys(neededByBucket).forEach((b) => {
    const available = byBucket[b].slice(0, neededByBucket[b]);
    available.forEach((p) => {
      chosen.push(p);
      chosenIds.add(p.id);
    });
    // 소집 명단에 그 버킷 인원(G/D/M/F)이 모자라면(포메이션 변경 시 흔함 - 예: 벤치에 미드필더가
    // 부족한데 4-4-2로 바꾸면 M이 1명 모자람) 다른 버킷의 남은 선수를 끌어와 이 버킷 자리를 채운다.
    // 원래 포지션과 달라도 깨지는 것보다 낫다는 방어적 폴백 - position을 이 버킷으로 덮어써서
    // 피치 슬롯/가중치 계산 둘 다에서 이 자리로 취급되게 한다(makeshift 플래그로 UI에 표시 가능).
    const shortfall = neededByBucket[b] - available.length;
    if (shortfall > 0) {
      const leftovers = poolPlayers.filter((p) => !chosenIds.has(p.id)).sort((a, c) => c.rating - a.rating);
      leftovers.slice(0, shortfall).forEach((p) => {
        const makeshift = { ...p, position: b, makeshift: true };
        chosen.push(makeshift);
        chosenIds.add(p.id);
      });
    }
  });

  const cursorByBucket = {};
  const result = [];
  columns.forEach(([bucket, count, x]) => {
    const start = cursorByBucket[bucket] || 0;
    const slice = chosen.filter((p) => p.position === bucket).slice(start, start + count);
    cursorByBucket[bucket] = start + count;
    slice.forEach((p, i) => {
      const y = ((i + 1) / (count + 1)) * PITCH_HEIGHT;
      result.push({ ...p, x, y });
    });
  });
  return result;
}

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

// src/lib/lineupPrediction.js의 lineupMultipliers와 동일 - 확정 11명의 포지션 가중 평균 공격/수비
// 점수를 "팀 기본값만(개인 보너스 0)"인 같은 11명 평균과 비교해 작은 배율(±15%)로 뽑는다.
function lineupMultipliers(xi) {
  const attAvg = weightedAvg(xi, "attack", LINEUP_ATTACK_WEIGHT);
  const attBaseAvg = weightedAvg(xi, "baselineAttack", LINEUP_ATTACK_WEIGHT);
  const defAvg = weightedAvg(xi, "defense", LINEUP_DEFENSE_WEIGHT);
  const defBaseAvg = weightedAvg(xi, "baselineDefense", LINEUP_DEFENSE_WEIGHT);
  return {
    attackMult: clamp(1 + (attAvg - attBaseAvg) / 100, 0.85, 1.15),
    defenseMult: clamp(1 - (defAvg - defBaseAvg) / 100, 0.85, 1.15),
  };
}

export const DEFAULT_SLIDERS = { line: 50, press: 50, width: 50, tempo: 50 };

// 전술 슬라이더(참고용 다이얼 - 실제 팀별 시즌 성향 데이터가 없어 전부 50(중립)을 기준으로 벗어난
// 만큼만 가볍게 반영한다. 아티팩트의 tacEff보다 식을 많이 줄였다):
// - 라인높이: 올리면 공격 소폭 ↑, 대신 뒷공간을 내줘 실점 허용(상대가 더 쉽게 넣음)도 ↑
// - 압박강도: 올리면 공격·수비 둘 다 소폭 ↑(볼 탈취 기회가 늘어남, 체력 부담 등 2차 효과는 생략)
// - 공격폭: 50에서 멀어질수록(양쪽 다) 공격에 페널티 - "적당히 넓힐 때 가장 효과적"
// - 템포: 올리면 공격만 소폭 ↑(양 팀 다 기회가 느는 효과는 상대쪽 템포 슬라이더가 따로 담당)
function tacticAttackMult(sliders) {
  const dLine = (sliders.line - 50) / 50;
  const dPress = (sliders.press - 50) / 50;
  const dWidth = (sliders.width - 50) / 50;
  const dTempo = (sliders.tempo - 50) / 50;
  const widthPenalty = 1 - 0.05 * dWidth * dWidth;
  return (1 + 0.06 * dLine) * (1 + 0.04 * dPress) * widthPenalty * (1 + 0.08 * dTempo);
}

// 이 팀이 "얼마나 더/덜 실점하는 경향"인지의 배율(1보다 크면 더 많이 내준다는 뜻 - teamStrength.defense
// 와 같은 방향의 컨벤션).
function tacticConcededMult(sliders) {
  const dLine = (sliders.line - 50) / 50;
  const dPress = (sliders.press - 50) / 50;
  return (1 + 0.07 * dLine) * (1 - 0.03 * dPress);
}

function poissonPmf(k, lambda) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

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

// homeXI/awayXI: assignFormation()이 반환한(또는 그 모양의) 11명 배열(position/attack/defense/
// baselineAttack/baselineDefense 포함). homeTeamStrength/awayTeamStrength: pool.home.strength 등
// (src/lib/lineupPrediction.js의 teamStrengthFromStandings 결과 그대로). sliders: {line,press,width,tempo}.
export function recompute({ homeXI, awayXI, homeTeamStrength, awayTeamStrength, avgFor, homeSliders, awaySliders }) {
  const homeLineupMult = lineupMultipliers(homeXI);
  const awayLineupMult = lineupMultipliers(awayXI);

  const homeAttackFactor = homeTeamStrength.attack * homeLineupMult.attackMult * tacticAttackMult(homeSliders);
  const awayAttackFactor = awayTeamStrength.attack * awayLineupMult.attackMult * tacticAttackMult(awaySliders);
  const homeConcedeFactor = homeTeamStrength.defense * homeLineupMult.defenseMult * tacticConcededMult(homeSliders);
  const awayConcedeFactor = awayTeamStrength.defense * awayLineupMult.defenseMult * tacticConcededMult(awaySliders);

  const expectedHome = clamp(avgFor * homeAttackFactor * awayConcedeFactor * HOME_ADVANTAGE_ATTACK, 0.3, 4.5);
  const expectedAway = clamp(avgFor * awayAttackFactor * homeConcedeFactor * HOME_ADVANTAGE_AWAY_PENALTY, 0.3, 4.5);

  const { M, homeWinPct, drawPct, awayWinPct } = scoreMatrix(expectedHome, expectedAway);

  return {
    winProb: { home: homeWinPct, draw: drawPct, away: awayWinPct },
    expectedGoals: { home: Math.round(expectedHome * 100) / 100, away: Math.round(expectedAway * 100) / 100 },
    topScorelines: topScorelines(M, 3),
  };
}
