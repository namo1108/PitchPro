import { findCompetitionByLeagueId, findCompetition, isInSummerTransferWindow } from "../lib/config.js";

const STATUS_MAP = {
  NS: "SCHEDULED",
  // 친선경기는 킥오프 시각이 확정되기 전(TBD)에 API-Football이 임시 시각(대개 00:00)을 채워서 주는 경우가
  // 많아, 이걸 그대로 SCHEDULED로 표시하면 실제와 다른 킥오프 시간이 확정된 것처럼 보인다.
  // 별도 상태로 구분해서 프론트에서 "시간 미정"으로 보여주고 확정 시각은 표시하지 않는다.
  TBD: "TIME_TBD",
  "1H": "IN_PLAY",
  "2H": "IN_PLAY",
  ET: "IN_PLAY",
  BT: "IN_PLAY",
  P: "IN_PLAY",
  LIVE: "IN_PLAY",
  HT: "PAUSED",
  FT: "FINISHED",
  AET: "FINISHED",
  PEN: "FINISHED",
  WO: "FINISHED",
  AWD: "FINISHED",
  PST: "POSTPONED",
  CANC: "CANCELLED",
  ABD: "CANCELLED",
  SUSP: "SUSPENDED",
  INT: "SUSPENDED",
};

function mapStatus(shortStatus) {
  return STATUS_MAP[shortStatus] || "SCHEDULED";
}

// API-Football가 일부 K리그2 구단은 엠블럼이 없거나(플레이스홀더 PNG, 요청 자체는 200이라 onerror
// 폴백이 안 걸림) 실제와 다른(옛 로고 등) 이미지를 줘서, 확인된 팀은 우리가 받은 실제 엠블럼으로 덮어쓴다.
const CREST_OVERRIDES = {
  7087: "/img/emblems/화성.png", // Hwaseong FC
  7098: "/img/emblems/파주.png", // Paju Frontier FC
  7076: "/img/emblems/김해.png", // Gimhae FC
  9171: "/img/emblems/용인.png", // Yongin FC
  7078: "/img/emblems/김포.png", // Gimpo Citizen FC
  2760: "/img/emblems/전남.png", // Jeonnam Dragons
  7060: "/img/emblems/천안.png", // Cheonan City FC
  25719: "/img/emblems/gijang utd.jpg", // Gijang United (K4)
  25720: "/img/emblems/sejong.png", // Sejong SA (K4)
  27863: "/img/emblems/jincheon.png", // Jincheon (K4)
  7075: "/img/emblems/gangneung.png", // Gangneung City (K3)
  7111: "/img/emblems/yangpyeong.png", // Yangpyeong (K3)
  2748: "/img/emblems/anyang.png", // FC Anyang (K리그1) - API-Football이 옛 LG시절 로고를 씀
  23089: "/img/emblems/namyangju.png", // Namyangju FC (K4)
  7105: "/img/emblems/시흥.png", // Siheung Citizen FC (K3)
  27858: "/img/emblems/geumsan.svg", // Geumsan Insam FC (K4) - API-Football이 제천 로고를 잘못 줌(2026-08-23 제보, 유저 제공 이미지로 교체)
  // 대한민국 축구 국가대표팀(성인, id 17) - API-Football이 실제 대한축구협회(KFA) 엠블럼이 아니라
  // 그냥 태극기를 준다(2026-09-15 제보 - "한국 팀 엠블럼이 예전 엠블럼이다"). 처음엔 아시안게임 U23
  // 대표팀(id 10177) 이미지를 대신 썼는데, 사용자가 최신 KFA 엠블럼 파일을 직접 제공해서(2026-09-25)
  // 그걸로 교체한다. U23 대표팀(id 10177)은 API-Football이 옛날 KFA 엠블럼을 주고 있어서(교체 전
  // 성인팀이 쓰던 것과 같은 이미지), 같은 요청으로 이것도 최신 엠블럼으로 통일한다.
  17: "/img/emblems/korea.png",
  10177: "/img/emblems/korea.png",
};

export function safeCrest(teamId, logo) {
  const override = CREST_OVERRIDES[String(teamId)];
  return override || logo || null;
}

// API-Football은 K리그/K3/K4 팀 이름을 전부 영문 로마자로 준다("Jeonbuk Motors", "Asan Mugunghwa",
// "Jungnang Chorus Mustang" 등 - 실제 캐시 데이터로 확인한 원문 표기, 확인일 2026-07-18). 국내
// 사용자에게는 한글 공식 명칭이 훨씬 익숙하므로, 경기/순위/팀상세/검색/이적시장 어디서나 한글 이름으로
// 바꿔 보여준다. raw는 팀 id로 매칭이 안 될 때(예: 이적시장의 상대팀처럼 id 없이 이름 문자열만 오는
// 응답)를 위한 폴백 매칭 키다. id는 src/lib/kleagueVenues.js와 동일한 API-Football 팀 id 기준.
// K3/K4는 순위표 캐시(byCode.K3/K4)에서 실제 팀 id/원문명을 확인하고, 대한축구협회 공식 2026 시즌
// 순위표(사용자 제공 스크린샷)의 한글 표기와 도시/기관명으로 대조해 매칭했다(예: "Gyeongju HNP" ==
// 한수원(한국수력원자력) 소재지 경주 -> "경주한수원FC"). 25717(전북현대모터스 K3팀)은 1군(2762)과
// 이름이 같아 보이지만 서로 다른 대회의 별개 팀이다(2군).
const KLEAGUE_TEAM_NAMES = [
  // K리그1
  { id: 2766, raw: "FC Seoul", ko: "FC서울" },
  { id: 2762, raw: "Jeonbuk Motors", ko: "전북현대모터스" },
  { id: 2746, raw: "Gangwon FC", ko: "강원FC" },
  { id: 2764, raw: "Pohang Steelers", ko: "포항스틸러스" },
  { id: 2767, raw: "Ulsan Hyundai FC", ko: "울산HD" },
  { id: 2748, raw: "FC Anyang", ko: "FC안양" },
  { id: 2763, raw: "Incheon United", ko: "인천유나이티드" },
  { id: 2761, raw: "Jeju United FC", ko: "제주SK" },
  { id: 2745, raw: "Bucheon FC 1995", ko: "부천FC1995" },
  { id: 2750, raw: "Daejeon Citizen", ko: "대전하나시티즌" },
  { id: 2768, raw: "Gimcheon Sangmu FC", ko: "김천상무" },
  { id: 2759, raw: "Gwangju FC", ko: "광주FC" },
  // K리그2
  { id: 2752, raw: "Busan I Park", ko: "부산아이파크" },
  { id: 2765, raw: "Suwon Bluewings", ko: "수원삼성블루윙즈" },
  { id: 2747, raw: "Daegu FC", ko: "대구FC" },
  { id: 2756, raw: "Suwon City FC", ko: "수원FC" },
  { id: 2749, raw: "Seoul E-Land FC", ko: "서울이랜드FC" },
  { id: 7087, raw: "Hwaseong", ko: "화성FC" },
  { id: 2753, raw: "Asan Mugunghwa", ko: "충남아산FC" },
  { id: 7078, raw: "Gimpo Citizen", ko: "김포FC" },
  { id: 2751, raw: "Gyeongnam FC", ko: "경남FC" },
  { id: 7060, raw: "Cheonan City", ko: "천안시티FC" },
  { id: 9171, raw: "Yongin City", ko: "용인FC" },
  { id: 7098, raw: "Paju Citizen", ko: "파주시민축구단" },
  { id: 2757, raw: "Seongnam FC", ko: "성남FC" },
  { id: 7061, raw: "Cheongju", ko: "충북청주FC" },
  { id: 2758, raw: "Ansan Greeners", ko: "안산그리너스FC" },
  { id: 2760, raw: "Jeonnam Dragons", ko: "전남드래곤즈" },
  { id: 7076, raw: "Gimhae City", ko: "김해FC" },
  // K3리그
  { id: 7105, raw: "Siheung Citizen", ko: "시흥시민축구단" },
  { id: 7099, raw: "Pocheon", ko: "포천시민축구단" },
  { id: 7068, raw: "Daejeon Korail", ko: "대전코레일FC" },
  { id: 7056, raw: "Busan Transportation", ko: "부산교통공사축구단" },
  { id: 7059, raw: "Changwon City", ko: "창원FC" },
  { id: 18653, raw: "Dangjin Citizen", ko: "당진시민축구단" },
  { id: 7112, raw: "Yeoju Sejong", ko: "여주FC" },
  { id: 7083, raw: "Gyeongju HNP", ko: "경주한수원FC" },
  { id: 7108, raw: "Ulsan Citizen", ko: "울산시민축구단" },
  { id: 7075, raw: "Gangneung City", ko: "FC강릉" },
  { id: 7064, raw: "Chuncheon", ko: "춘천시민축구단" },
  { id: 7111, raw: "Yangpyeong", ko: "양평FC" },
  { id: 7096, raw: "Mokpo City", ko: "FC목포" },
  { id: 25717, raw: "Jeonbuk Motors II", ko: "전북현대모터스" },
  // K4리그
  { id: 16452, raw: "Jinju Citizen", ko: "진주시민축구단" },
  { id: 27863, raw: "Jincheon", ko: "진천HRFC" },
  { id: 27858, raw: "Geumsan Insam", ko: "금산인삼FC" },
  { id: 7092, raw: "Jungnang Chorus Mustang", ko: "서울중랑축구단" },
  { id: 27860, raw: "Jecheon Citizen", ko: "제천시민축구단" },
  { id: 23089, raw: "Namyangju", ko: "남양주시민축구단" },
  { id: 25720, raw: "Sejong SA", ko: "세종SA축구단" },
  { id: 18654, raw: "Geoje Citizen", ko: "거제시민축구단" },
  { id: 18656, raw: "Pyeongchang United", ko: "평창유나이티드축구클럽" },
  { id: 25719, raw: "Gijang United", ko: "기장군민축구단" },
  { id: 27859, raw: "Haman", ko: "함안군민축구단" },
  { id: 27865, raw: "Seosan Pioneer", ko: "서산에프씨" },
  { id: 7101, raw: "Pyeongtaek Citizen", ko: "평택시티즌FC" },
];

const KOREAN_TEAM_NAME_BY_ID = Object.fromEntries(KLEAGUE_TEAM_NAMES.map(({ id, ko }) => [String(id), ko]));
const KOREAN_TEAM_NAME_BY_RAW = Object.fromEntries(KLEAGUE_TEAM_NAMES.map(({ raw, ko }) => [raw.toLowerCase(), ko]));

export function koreanTeamName(teamId, fallbackName) {
  return (
    KOREAN_TEAM_NAME_BY_ID[String(teamId)] ||
    (fallbackName && KOREAN_TEAM_NAME_BY_RAW[fallbackName.toLowerCase()]) ||
    fallbackName
  );
}

// id 없이 이름 문자열만 있는 응답(예: 이적 목록의 상대팀)에 쓴다.
export function koreanizeTeamNameOnly(name) {
  if (!name) return name;
  return KOREAN_TEAM_NAME_BY_RAW[name.toLowerCase()] || name;
}

function pickTeam(team) {
  const name = koreanTeamName(team.id, team.name);
  return { id: String(team.id), name, shortName: name, crest: safeCrest(team.id, team.logo) };
}

// 이미 정규화된(오래된 캐시 등에 남아있을 수 있는) 팀 객체의 이름만 다시 한글로 보정한다 - KV에
// 캐시된 경기/순위 데이터는 새로 갱신되기 전까지 예전 이름을 들고 있을 수 있어(API 한도 초과 등으로
// 갱신이 오래 막히면 특히), 응답 직전에도 한 번 더 보정해서 캐시 갱신 여부와 무관하게 항상 맞게 보인다.
export function koreanizeTeam(team) {
  if (!team) return team;
  const name = koreanTeamName(team.id, team.name);
  return name === team.name && name === team.shortName ? team : { ...team, name, shortName: name };
}

// 목록(fixtures?league=)에는 이미 league 정보가 들어있어 그걸 그대로 쓰고,
// 우리 자체 대회 코드(競 code)가 필요할 때만 findCompetitionByLeagueId로 보강한다.
export function normalizeFixture(raw) {
  const comp = findCompetitionByLeagueId(raw.league.id);
  return {
    id: String(raw.fixture.id),
    utcDate: raw.fixture.date,
    status: mapStatus(raw.fixture.status.short),
    elapsed: raw.fixture.status.elapsed ?? null,
    // 전/후반 추가시간(예: 90+3) - API-Football이 status.extra로 따로 준다(득점 이벤트의
    // time.extra와 같은 개념, 사용자 요청 2026-09-08 - "90분 옆에 몇분인지 표기해줘").
    extraElapsed: raw.fixture.status.extra ?? null,
    matchday: raw.league.round || null,
    competition: {
      code: comp?.code || String(raw.league.id),
      name: comp?.name || raw.league.name,
      emblem: comp?.emblem || raw.league.logo || null,
    },
    homeTeam: pickTeam(raw.teams.home),
    awayTeam: pickTeam(raw.teams.away),
    score: {
      fullTime: { home: raw.goals.home ?? null, away: raw.goals.away ?? null },
      halfTime: { home: raw.score.halftime?.home ?? null, away: raw.score.halftime?.away ?? null },
      // 컵대회 승부차기 스코어 - goals.home/away는 연장전까지의 스코어에서 멈추고 승부차기 결과는
      // 따로 온다(API-Football). 예전엔 이 필드를 안 읽어서 승부차기로 끝난 경기의 승자를 알 방법이
      // 없었다(집관인증 포인트 정산·실시간 골 감지 둘 다 이 필드가 필요).
      penalty: { home: raw.score.penalty?.home ?? null, away: raw.score.penalty?.away ?? null },
    },
    venue: raw.fixture.venue?.name || null,
    referees: raw.fixture.referee ? [{ name: raw.fixture.referee }] : [],
  };
}

// 자주 나오는 포메이션에 대한 짧은 스타일 설명(간단한 전술 코멘트용).
const FORMATION_STYLES = {
  "4-3-3": "미드필더 3명이 폭넓게 커버하고 양쪽 윙어가 넓게 벌려 공격하는 균형 잡힌 포메이션",
  "4-2-3-1": "수비형 미드필더 2명이 안정감을 주고, 처진 공격형 미드필더 3명이 창의적인 플레이를 담당하는 포메이션",
  "4-4-2": "투톱이 함께 움직이는 전통적인 포메이션, 측면 크로스 위주의 공격이 특징",
  "4-4-1-1": "투톱 대신 세컨드 스트라이커를 두어 좀 더 유기적인 공격을 만드는 포메이션",
  "3-4-2-1": "3백으로 수비 안정감을 확보하고 윙백이 측면을 오르내리며 폭을 만드는 포메이션",
  "3-4-3": "공격적인 3백 포메이션, 윙백이 사실상 윙어 역할까지 겸함",
  "3-5-2": "중원 숫자 우위를 가져가며 윙백이 공수 양면에서 활발히 움직이는 포메이션",
  "4-1-4-1": "홀딩 미드필더 1명이 수비를 커버하고 나머지가 압박과 점유를 담당하는 포메이션",
  "4-5-1": "미드필드를 두텁게 채워 수비적으로 안정적인 포메이션",
  "5-3-2": "5백으로 수비를 단단히 하고 역습 위주로 운영하는 포메이션",
  "5-4-1": "매우 수비적인 포메이션, 실점을 최소화하는 데 집중",
};

export function describeFormation(formation) {
  if (!formation) return null;
  return FORMATION_STYLES[formation] || `${formation} 포메이션`;
}

export function normalizeLineups(rawList) {
  return (rawList || []).map((entry) => ({
    teamId: String(entry.team.id),
    formation: entry.formation || null,
    formationStyle: describeFormation(entry.formation),
    colors: {
      player: entry.team.colors?.player?.primary ? `#${entry.team.colors.player.primary}` : null,
      goalkeeper: entry.team.colors?.goalkeeper?.primary ? `#${entry.team.colors.goalkeeper.primary}` : null,
    },
    startXI: (entry.startXI || []).map((p) => ({
      id: String(p.player.id),
      name: p.player.name,
      number: p.player.number,
      position: p.player.pos,
      grid: p.player.grid || null,
    })),
    substitutes: (entry.substitutes || []).map((p) => ({
      id: String(p.player.id),
      name: p.player.name,
      number: p.player.number,
      position: p.player.pos,
      grid: null,
    })),
    coach: entry.coach?.name || null,
  }));
}

// 홈/원정 포메이션이 모두 있으면 각각 스타일을 한 줄씩 붙여 짧은 전술 코멘트를 만든다.
export function buildTacticalNote(lineups, homeTeamId, homeTeamName, awayTeamName) {
  if (!lineups || lineups.length < 2) return null;
  const home = lineups.find((l) => l.teamId === homeTeamId) || lineups[0];
  const away = lineups.find((l) => l.teamId !== homeTeamId) || lineups[1];
  if (!home?.formation && !away?.formation) return null;

  const parts = [];
  if (home?.formation) parts.push(`${homeTeamName}은(는) ${home.formation} — ${home.formationStyle}.`);
  if (away?.formation) parts.push(`${awayTeamName}은(는) ${away.formation} — ${away.formationStyle}.`);
  return parts.join(" ");
}

// 2026-09-27 사용자 요청("우리도 통계에 이런 분석 내용들을 좀 더 넣으면 좋겠어", 다른 앱의 상세
// 통계 화면 스크린샷 참고) - API-Football이 실제로 주는데 그동안 안 쓰고 버리던 필드들을 추가로
// 매핑했다. 태클/가로채기/크로스/터치/공격구역%/큰기회 같은 항목은 API-Football 자체에 없는
// 데이터라(직접 확인함, /fixtures/statistics 원본 응답에 없음) 추가 못 한다 - 별도 유료 데이터
// 제공사가 필요한 영역이라 지금 소스로는 재현 불가.
const STAT_KEY_MAP = {
  "Shots on Goal": "shotsOnGoal",
  "Shots off Goal": "shotsOffGoal",
  "Total Shots": "shotsTotal",
  "Blocked Shots": "blockedShots",
  "Shots insidebox": "shotsInsideBox",
  "Shots outsidebox": "shotsOutsideBox",
  "Ball Possession": "possession",
  "Corner Kicks": "corners",
  Fouls: "fouls",
  Offsides: "offsides",
  "Free Kicks": "freeKicks",
  "Yellow Cards": "yellowCards",
  "Red Cards": "redCards",
  "Goalkeeper Saves": "saves",
  "Total passes": "totalPasses",
  "Passes accurate": "passesAccurate",
  "Passes %": "passAccuracy",
  expected_goals: "xg",
};

export function normalizeStatistics(rawList) {
  return (rawList || []).map((entry) => {
    const stats = {};
    for (const s of entry.statistics || []) {
      const key = STAT_KEY_MAP[s.type];
      if (key) stats[key] = s.value ?? null;
    }
    return { teamId: String(entry.team.id), stats };
  });
}

// 45+3', 90+4'처럼 정식 축구 표기(90분제 + 추가시간)로 보이도록 elapsed/extra를 합치지 않고 포맷한다.
function formatMinute(time) {
  if (!time) return "";
  return time.extra ? `${time.elapsed}+${time.extra}` : `${time.elapsed}`;
}

export function normalizeGoalEvents(events) {
  return (events || [])
    .filter((e) => e.type === "Goal")
    .map((e) => ({
      minute: formatMinute(e.time),
      teamId: String(e.team.id),
      scorer: e.player?.name || "알 수 없음",
      assist: e.assist?.name || null,
      ownGoal: e.detail === "Own Goal",
      penalty: e.detail === "Penalty",
    }));
}

// 매치 도미넌스를 시간대별로 쪼개 보여주기 위한 용도(routes/matches.js가 아니라 프론트 렌더링 쪽에서
// 세그먼트 계산에 씀) - 카드 이벤트는 이미 매번 fixture events를 받아오는 김에(goalEvents/
// substitutions와 같은 응답) 추가 API 호출 없이 뽑아낼 수 있다.
export function normalizeCardEvents(events) {
  return (events || [])
    .filter((e) => e.type === "Card")
    .map((e) => ({
      minute: formatMinute(e.time),
      teamId: String(e.team.id),
      player: e.player?.name || "알 수 없음",
      red: e.detail === "Red Card" || e.detail === "Second Yellow Card",
    }));
}

// subst 이벤트는 player가 교체되어 나가는 선수, assist가 들어오는 선수(API-Football 관례).
export function normalizeSubstitutionEvents(events) {
  return (events || [])
    .filter((e) => e.type === "subst")
    .map((e) => ({
      minute: formatMinute(e.time),
      teamId: String(e.team.id),
      playerOut: e.player?.name || "알 수 없음",
      playerIn: e.assist?.name || "알 수 없음",
    }));
}

// /fixtures/players는 팀별로 선수 배열을 주는데, 우리는 라인업 카드에 평점만 얹으면 되니까
// 선수 id -> {rating, minutes, substitute} 맵으로 평탄화한다. K3/K4처럼 커버리지가 약한 대회는
// rating이 "0"으로 오는 경우가 많아 그런 값은 걸러서 null로 둔다(뱃지 자체를 안 보여주기 위함).
export function normalizePlayerRatings(rawResponse) {
  const map = {};
  for (const team of rawResponse || []) {
    for (const p of team.players || []) {
      const stats = p.statistics?.[0];
      const ratingNum = parseFloat(stats?.games?.rating);
      map[String(p.player.id)] = {
        rating: ratingNum > 0 ? ratingNum : null,
        minutes: stats?.games?.minutes ?? null,
      };
    }
  }
  return map;
}

function buildStandingsTable(rows) {
  return rows.map((row) => ({
    position: row.rank,
    team: pickTeam(row.team),
    playedGames: row.all.played,
    won: row.all.win,
    draw: row.all.draw,
    lost: row.all.lose,
    points: row.points,
    goalsFor: row.all.goals?.for ?? null,
    goalsAgainst: row.all.goals?.against ?? null,
    goalDifference: row.goalsDiff,
  }));
}

// API-Football는 리그가 그룹(조)으로 나뉘어 있으면 raw.league.standings에 그룹별로 별도 배열을 준다
// (예: MLS는 [0]=서부 컨퍼런스, [1]=동부 컨퍼런스). 예전엔 [0]만 써서 MLS 동부 컨퍼런스 팀 전체가
// 순위표/이적시장 팀 목록에서 통째로 빠지는 문제가 있었다 -> 그룹이 여럿이면 그룹별로 각각 테이블을 만든다.
// (K리그/5대 리그 등 절대다수는 그룹이 하나뿐이라 기존과 동일하게 "TOTAL" 하나로 나간다.)
export function normalizeStandings(raw) {
  const groups = raw?.league?.standings || [];
  if (groups.length <= 1) {
    return { standings: [{ type: "TOTAL", table: buildStandingsTable(groups[0] || []) }] };
  }
  return {
    standings: groups.map((rows) => ({
      type: rows[0]?.group || "GROUP",
      table: buildStandingsTable(rows),
    })),
  };
}

// statKey: "goals"(득점왕) 또는 "assists"(도움왕) — topscorers/topassists 둘 다 같은 모양이라 공유한다.
// 하위 리그(K3/K4, 시즌 초반 K리그2 등)는 API-Football 쪽 통계 집계가 비어서 0골/0도움 선수가
// "랭킹"으로 잡히는 경우가 있어, 실제 기록이 없는(값 0) 항목은 걸러낸다.
export function normalizeTopPlayers(rawList, statKey) {
  return (rawList || [])
    .map((entry) => {
      const stats = entry.statistics?.[0];
      return {
        id: String(entry.player.id),
        name: entry.player.name,
        photo: entry.player.photo || null,
        team: stats?.team?.name || null,
        teamCrest: stats?.team?.logo || null,
        value: stats?.goals?.[statKey] ?? 0,
        appearances: stats?.games?.appearences ?? null,
      };
    })
    .filter((p) => p.value > 0);
}

export function normalizeTeam(raw) {
  const name = koreanTeamName(raw.team.id, raw.team.name);
  return {
    id: String(raw.team.id),
    name,
    shortName: name,
    crest: safeCrest(raw.team.id, raw.team.logo),
    country: raw.team.country || null,
    founded: raw.team.founded || null,
    venue: raw.venue?.name || null,
    venueCity: raw.venue?.city || null,
    venueCapacity: raw.venue?.capacity || null,
    // API-Football이 국가대표팀에 자체적으로 표시해주는 값 - 국대는 "나의 팀" 즐겨찾기에서
    // 빼기로 해서(2026-08-17 사용자 요청) 프론트가 즐겨찾기 버튼을 막을 때 이 값을 본다.
    isNational: !!raw.team.national,
  };
}

// API-Football 사진이 깨진 실루엣 플레이스홀더인 선수를 개별적으로 보정한다(확인일 2026-07-13).
const PLAYER_PHOTO_OVERRIDES = {
  534373: "/img/player/petrov-hwaseong.png", // S. Petrov(화성) - 최근 영입이라 API-Football 사진 미반영
};

export function applyPlayerPhotoOverride(photo, playerId) {
  return PLAYER_PHOTO_OVERRIDES[String(playerId)] || photo;
}

// lookup_all_players 10명 제한(TheSportsDB 무료 티어) 없이 전체 스쿼드가 온다.
export function normalizeSquadPlayer(raw) {
  return {
    id: String(raw.id),
    name: raw.name,
    position: raw.position || null,
    nationality: null, // squads 엔드포인트는 국적을 안 줌(선수 상세에서 보강)
    number: raw.number ?? null,
    age: raw.age ?? null,
    photo: applyPlayerPhotoOverride(raw.photo || null, raw.id),
  };
}

// /coachs?team= 는 그 팀을 거쳐간 감독들을 배열로 다 주고, response[0]이 "현재 감독"이라는 보장이 없다
// (심지어 같은 사람이 이름 표기만 다르게 중복 등록된 사례도 있었음: "Cha Du-Ri"/"Du-Ri Cha").
// 그래서 각 감독의 "이 팀" 재임 기록 중 end가 없는(현재진행) 것을 우선하고, 그중 start가 가장 최근인 사람을 고른다.
export function selectCurrentCoach(rawList, teamId) {
  if (!rawList || !rawList.length) return null;

  const withTenure = rawList
    .map((coach) => {
      const stints = (coach.career || []).filter((c) => String(c.team?.id) === String(teamId));
      const latestStint = stints.sort((a, b) => new Date(b.start || 0) - new Date(a.start || 0))[0];
      return latestStint ? { coach, stint: latestStint } : null;
    })
    .filter(Boolean);

  if (!withTenure.length) return rawList[0];

  const ongoing = withTenure.filter((w) => !w.stint.end);
  const pool = ongoing.length ? ongoing : withTenure;
  pool.sort((a, b) => new Date(b.stint.start || 0) - new Date(a.stint.start || 0));

  return pool[0].coach;
}

export function normalizeCoach(raw) {
  if (!raw) return null;
  return {
    id: String(raw.id),
    name: raw.name,
    nationality: raw.nationality || null,
    age: raw.age ?? null,
    photo: raw.photo || null,
  };
}

// API-Football 자체 DB가 아직 못 따라간(웹 검색으로 사실 확인된) 감독/이적 건만 최소한으로 수동 보정한다.
// 전체 이적시장을 다 검증할 수는 없어서, 사용자가 즐겨찾는 팀 등 확인된 건만 등록.
const COACH_OVERRIDES = {
  // Chelsea: Xabi Alonso, 2026-07-01 부임(4년 계약) - API-Football coachs?team=49 엔드포인트 미반영(확인일 2026-07-12).
  // 사진은 API-Football coachs?search=Alonso로 찾은 그의 실제 coach 레코드(id 6801, 레버쿠젠/레알마드리드
  // 재임 시절 등록분)에서 가져온 것 - 같은 소스라 별도로 이미지를 호스팅할 필요가 없다(확인일 2026-07-26).
  49: { id: "override-alonso", name: "Xabi Alonso", nationality: "Spain", age: null, photo: "https://media.api-sports.io/football/coachs/6801.png" },
  // Manchester City: Enzo Maresca - API-Football coachs?team=50 엔드포인트가 아직 과르디올라로 준다
  // (사용자 확인, 2026-09-06).
  50: { id: "override-maresca", name: "Enzo Maresca", nationality: "Italy", age: null, photo: "/img/coaches/enzo-maresca.jpg" },
  // 프리미어리그 전체 감독 검증(2026-09-06, 사용자 요청 - 웹서치로 실제 현재 감독 교차 확인) - 아래 8개
  // 팀은 API-Football이 옛 감독을 그대로 주거나(에버튼/토트넘) 아예 안 줘서(뉴캐슬/리즈/팰리스/입스위치/
  // 본머스/노팅엄포레스트/코번트리) 실제 감독으로 수동 보정한다.
  45: { id: "override-moyes", name: "David Moyes", nationality: "Scotland", age: null, photo: null }, // Everton - API가 아직 전 선수 L. Baines를 줌
  34: { id: "override-jaissle", name: "Matthias Jaissle", nationality: "Germany", age: null, photo: null }, // Newcastle - 2026-08-05 부임(에디 하우 후임)
  63: { id: "override-farke", name: "Daniel Farke", nationality: "Germany", age: null, photo: null }, // Leeds
  52: { id: "override-sage", name: "Pierre Sage", nationality: "France", age: null, photo: null }, // Crystal Palace - 2026-06-15 부임(글라스너 후임)
  57: { id: "override-oneil", name: "Gary O'Neil", nationality: "England", age: null, photo: null }, // Ipswich Town - 2026-06-23 부임
  35: { id: "override-rose", name: "Marco Rose", nationality: "Germany", age: null, photo: null }, // Bournemouth - 이라올라 리버풀 이적 후임
  65: { id: "override-glasner", name: "Oliver Glasner", nationality: "Austria", age: null, photo: null }, // Nottingham Forest - 2026-07 부임
  47: { id: "override-dezerbi", name: "Roberto De Zerbi", nationality: "Italy", age: null, photo: null }, // Tottenham - API가 아직 브루누 살토르(임시감독)를 줌, 실제로는 2026-03 데제르비 부임
  1346: { id: "override-lampard", name: "Frank Lampard", nationality: "England", age: null, photo: null }, // Coventry City - 2024-11부터 재임, 승격 이끔
  // 김해FC: API가 최명성으로 주는데 현재 감독은 손현준(사용자 확인, 2026-08-09).
  7076: { id: "override-son-hyun-jun", name: "손현준", nationality: "Korea Republic", age: null, photo: null },
  // 대구FC: API가 감독 정보 자체를 안 줌, 현재 감독은 최성용(사용자 확인, 2026-08-09).
  2747: { id: "override-choi-sung-yong", name: "최성용", nationality: "Korea Republic", age: null, photo: null },
};

// 감독이 공석인 게 확인된 팀 - API/수동 폴백 어느 쪽이 뭘 주든 무조건 "없음"으로 표시한다.
const COACH_VACANT_TEAMS = new Set([
  2757, // 성남FC - 현재 감독 공석(사용자 확인, 2026-08-09) - API는 전임 전경준을 그대로 주고 있어 무시해야 함.
]);

// 이름/재임 정보는 API-Football이 맞게 주는데 사진만 깨진 방패 아이콘 플레이스홀더인 경우(확인일 2026-07-13).
// 전체 감독 정보를 덮어쓸 필요는 없어서 사진만 별도로 교체한다.
const COACH_PHOTO_OVERRIDES = {
  7061: "/img/coaches/rui-quinta.jpg", // 충북청주 - 루이 퀸타
  7098: "/img/coaches/gerard-nus.jpg", // 파주 시민축구단 - 제라드 누스
  7105: "/img/k3k4players/siheung/siheung_coach.jpg", // 시흥시민축구단 - 이름/재임 정보는 API가 정상, 사진만 없음
  7099: "/img/k3k4players/pocheon/pocheon_coach.jpg", // 포천시민축구단 - 이름/재임 정보는 API가 정상, 사진만 없음
};

export function applyCoachOverride(coach, teamId) {
  if (COACH_VACANT_TEAMS.has(Number(teamId))) return null;
  if (COACH_OVERRIDES[String(teamId)]) return COACH_OVERRIDES[String(teamId)];
  const photoOverride = COACH_PHOTO_OVERRIDES[String(teamId)];
  return photoOverride && coach ? { ...coach, photo: photoOverride } : coach;
}

// K3/K4는 API-Football이 감독 정보 자체를 아예 안 주는 구단이 많아서, 나무위키에서 확인한 현재 감독
// 이름을 "API가 비어있을 때만" 채워 넣는다(사용자 요청, 2026-08-08). COACH_OVERRIDES와 달리 API가 이미
// 뭔가 주면(설령 이름이 나무위키와 달라도) 절대 덮어쓰지 않는다 - API 쪽이 사진 등 더 풍부하고, 어느
// 쪽이 최신인지 개별 검증이 불가능해서 "있는 데이터를 안 건드린다"가 더 안전한 기본값이기 때문.
const MANUAL_COACH_FALLBACKS = {
  // API 감독 조회가 가끔 비어서(레이트리밋 등) 이 fallback으로 넘어올 때도 사진이 보이게 같이 채운다.
  7105: { name: "이승희", photo: "/img/k3k4players/siheung/siheung_coach.jpg" }, // 시흥시민축구단
  7099: { name: "김준태", photo: "/img/k3k4players/pocheon/pocheon_coach.jpg" }, // 포천시민축구단
  7056: "백기홍", // 부산교통공사축구단
  18653: "한상민", // 당진시민축구단
  7083: "서보원", // 경주한수원FC
  7111: { name: "양현정", photo: "/img/k3k4players/coaches/yangpyeong_coach.jpg" }, // 양평FC
  16452: { name: "이창엽", photo: "/img/k3k4players/jinju/jinju_이창엽.jpg" }, // 진주시민축구단
  27863: { name: "유상수", photo: "/img/k3k4players/jincheon/jincheon_coach_유상수.jpg" }, // 진천HRFC
  7092: "곽경근", // 서울중랑축구단
  18654: { name: "송홍섭", photo: "/img/k3k4players/geoje/geoje_송홍섭.jpg" }, // 거제시민축구단
  27865: { name: "이정재", photo: "/img/k3k4players/seosan/coach_이정재.jpg" }, // 서산 파이오니아 FC (인스타그램/나무위키 소형 썸네일)
  7068: "김찬석", // 대전코레일FC
  7059: { name: "이영진", photo: "/img/k3k4players/changwon/changwon_coach.jpg" }, // 창원FC
  7112: { name: "심봉섭", photo: "/img/k3k4players/yeoju/yeoju_coach.jpg" }, // 여주FC
  7108: { name: "윤원일", photo: "/img/k3k4players/coaches/ulsan_coach.jpg" }, // 울산시민축구단
  7075: "임다한", // FC강릉
  7064: "김우재", // 춘천시민축구단
  7096: { name: "최영근", photo: "/img/k3k4players/mokpo/mokpo_coach.jpg" }, // FC목포
  25717: "권순형", // 전북현대모터스 B팀(나무위키 "전북 현대 모터스 N" 기준)
  27858: "이영민", // 금산인삼FC
  27860: { name: "한상구", photo: "/img/k3k4players/jecheon/jecheon_감독_한상구.jpg" }, // 제천시민축구단
  23089: { name: "김성일", photo: "/img/k3k4players/namyangju/namyangju_김성일.jpg" }, // 남양주시민축구단
  25720: { name: "김종필", photo: "/img/k3k4players/sejong/sejong_coach_김종필.jpg" }, // 세종SA축구단
  18656: "신기동", // 평창유나이티드축구클럽
  25719: { name: "정정수", photo: "/img/k3k4players/gijang/gijang_코치_정정수.jpg" }, // 기장군민축구단
  27859: { name: "오휘성", photo: "/img/k3k4players/haman/haman_오휘성_감독.jpg" }, // 함안군민축구단
  7101: "윤상철", // 평택시티즌FC
};

export function applyManualCoachFallback(coach, teamId) {
  if (coach) return coach;
  const entry = MANUAL_COACH_FALLBACKS[String(teamId)];
  if (!entry) return null;
  // 값이 문자열이면 이름만 있는 것(사진 없음), 객체면 {name, photo} 형태.
  const { name, photo = null } = typeof entry === "string" ? { name: entry } : entry;
  return { id: `manual-coach-${teamId}`, name, nationality: null, age: null, photo };
}

// 이적이 확정됐는데도 스쿼드 목록에서 아직 안 빠진 선수를 수동으로 제거한다(구단 발표/보도로 확인된 건만).
// 2026-09-06: 프리미어리그 20개 구단 전체를 사용자 요청으로 웹서치 교차 검증(2개 이상 출처) - 여름
// 이적시장(2026-09-01 마감)이 아직 API-Football 스쿼드에 반영 안 된 건들을 정리. PL 팀 간 이적은
// SQUAD_ADDITIONS 쪽에 같은 선수 id로 추가해뒀다(예: Enzo Fernández 5996 첼시->맨시티).
const SQUAD_REMOVALS = {
  // Chelsea -> Real Madrid, 2026-06-15 공식 발표(Real Madrid 스쿼드에는 이미 반영됨, Chelsea 쪽만 안 빠짐)
  49: [
    "47380", // Marc Cucurella -> Real Madrid
    "19145", // Tosin Adarabioyo -> Tottenham (permanent)
    "392270", // Marc Guiu -> RB Leipzig (permanent)
    "5996", // Enzo Fernández -> Manchester City (permanent, £125m)
    "18959", // Robert Sánchez -> Como (loan)
    "63577", // Mykhailo Mudryk -> Tottenham (loan)
    "308678", // Dário Essugo -> RC Strasbourg (loan)
    "359117", // Shumaira Mheuka -> Celtic (loan)
    "454935", // L. Emenalo -> Celtic (loan)
    "298061", // Ted Curd -> Boreham Wood (loan)
  ],
  // Manchester City -> Everton 임대, 사용자 확인(2026-09-06) - API-Football이 아직 City 스쿼드에서 안 뺌.
  50: [
    "19187", // Jack Grealish -> Everton (loan)
    "414385", // C. Echeverri -> Benfica (loan)
    "460853", // J. Monga -> Swansea City (loan)
    "347305", // Jaden Heskey -> Sheffield Wednesday (loan)
  ],
  64: [
    "153411", // C. Drameh -> Genoa (permanent)
    "44798", // L. Millar -> Birmingham City (loan)
    "129713", // M. Jacob -> Newport County (loan)
  ],
  42: [
    "643", // Gabriel Jesus -> Barcelona (permanent)
    "127769", // Gabriel Martinelli -> Al-Hilal (permanent)
    "41725", // Fábio Vieira -> Hamburger SV (permanent)
    "727", // Reiss Nelson -> released
    "313236", // Ethan Nwaneri -> Borussia Dortmund (loan)
    "342243", // Tommy Setford -> Stevenage (loan)
  ],
  55: ["350625"], // J. Meghoma -> Portsmouth (loan)
  40: ["19035"], // H. Elliott -> Valencia (loan)
  63: ["162128"], // W. Gnonto -> Fiorentina (loan)
  45: [
    "125743", // Beto -> Fiorentina (permanent)
    "138417", // N. Patterson -> Torino (permanent)
    "18592", // I. Ndiaye -> Manchester City (permanent, ~£65m)
  ],
  746: ["301771"], // S. Adingra -> Ajax (loan)
  33: [
    "408896", // J. Devaney -> Hibernian (loan)
    "362270", // E. Wheatley -> Lincoln City (loan)
  ],
  52: [
    "13736", // D. Muñoz -> Nottingham Forest (permanent, £22m)
    "26303", // B. Sosa -> FC Köln (loan)
    "286458", // J. Devenny -> Stoke City (permanent)
    "402640", // R. Esse -> Millwall (loan)
    "311157", // Matheus França -> FC Alverca (loan)
    "304320", // D. Ozoh -> Derby County (permanent)
    "284449", // J. Rak-Sakyi -> Kasımpaşa (loan)
  ],
  57: [
    "326763", // C. Humphreys -> Huddersfield Town (loan)
    "19365", // C. Ogbene -> Lincoln City (loan)
  ],
  66: [
    "19599", // E. Martínez -> Chelsea (permanent) - Chelsea 쪽엔 이미 반영돼있음
    "19354", // Ezri Konsa -> Arsenal (permanent, £51m)
    "19366", // Ollie Watkins -> Al-Hilal (permanent)
  ],
  47: [
    "414455", // Souza -> FC Porto (loan)
    "337593", // Kota Takai -> Sint-Truidense VV (loan)
    "25287", // Kevin Danso -> Sunderland (loan)
  ],
  1346: [
    "18202", // Liam Kitching -> Sheffield United (loan)
    "47899", // Oliver Dovin -> Leyton Orient (loan)
    "153626", // Raphael Borges Rodrigues -> Burton Albion (loan)
  ],
};

export function applySquadRemovals(players, teamId) {
  const removals = SQUAD_REMOVALS[String(teamId)];
  if (!removals || !removals.length) return players;
  return players.filter((p) => !removals.includes(p.id));
}

// 이번 여름 이적으로 새로 들어왔는데 API-Football 스쿼드에 아직 안 반영된 선수를 수동으로 추가한다
// (2026-09-06, 프리미어리그 20개 구단 웹서치 검증). 같은 선수가 우리 데이터의 다른 PL 팀 스쿼드에도
// 있었으면(위 SQUAD_REMOVALS에서 그 팀 쪽은 뺐음) 같은 id를 그대로 써서 두 쪽 다 일관되게 유지한다.
// PL 밖에서 온 선수는 API-Football id를 알 방법이 없어 "manual-add-" 접두사의 임시 id를 쓴다.
const SQUAD_ADDITIONS = {
  50: [
    { id: "5996", name: "Enzo Fernández", position: "Midfielder", number: null },
    { id: "18592", name: "I. Ndiaye", position: "Midfielder", number: null },
  ],
  64: [
    { id: "manual-add-ansah", name: "Ilyas Ansah", position: "Attacker", number: null },
    { id: "manual-add-mouzakitis", name: "Christos Mouzakitis", position: "Midfielder", number: null },
    { id: "manual-add-norton-cuffy", name: "Brooke Norton-Cuffy", position: "Defender", number: null },
    { id: "manual-add-sorba-thomas", name: "Sorba Thomas", position: "Attacker", number: null },
    { id: "manual-add-robinio-vaz", name: "Robinio Vaz", position: "Attacker", number: null },
  ],
  42: [{ id: "19354", name: "Ezri Konsa", position: "Defender", number: null }],
  34: [{ id: "manual-add-fernandez-pardo", name: "Matias Fernandez-Pardo", position: "Attacker", number: 20 }],
  63: [
    { id: "manual-add-melvin-bard", name: "Melvin Bard", position: "Defender", number: null },
    { id: "manual-add-bahoya", name: "Jean-Matteo Bahoya", position: "Attacker", number: null },
  ],
  45: [
    { id: "19187", name: "Jack Grealish", position: "Midfielder", number: null },
    { id: "manual-add-maitland-niles", name: "Ainsley Maitland-Niles", position: "Defender", number: null },
  ],
  746: [
    { id: "manual-add-fofana", name: "Malick Fofana", position: "Attacker", number: null },
    { id: "manual-add-riquelme-angulo", name: "Juan Riquelme Angulo", position: "Midfielder", number: null },
    { id: "25287", name: "Kevin Danso", position: "Defender", number: null },
  ],
  65: [{ id: "13736", name: "Daniel Muñoz", position: "Defender", number: null }],
  66: [
    { id: "manual-add-jackson", name: "Nicolas Jackson", position: "Attacker", number: null },
    { id: "manual-add-suzuki", name: "Zion Suzuki", position: "Goalkeeper", number: null },
    { id: "manual-add-ruggeri", name: "Matteo Ruggeri", position: "Defender", number: null },
    { id: "manual-add-goretzka", name: "Leon Goretzka", position: "Midfielder", number: null },
    { id: "manual-add-wan-bissaka", name: "Aaron Wan-Bissaka", position: "Defender", number: null },
    { id: "manual-add-harwood-bellis", name: "Taylor Harwood-Bellis", position: "Defender", number: null },
    { id: "manual-add-ibrahim-mbaye", name: "Ibrahim Mbaye", position: "Attacker", number: null },
  ],
  47: [
    { id: "19145", name: "Tosin Adarabioyo", position: "Defender", number: null },
    { id: "63577", name: "Mykhailo Mudryk", position: "Attacker", number: null },
  ],
  52: [
    { id: "manual-add-chilwell", name: "Ben Chilwell", position: "Defender", number: null },
    { id: "manual-add-timber", name: "Quinten Timber", position: "Midfielder", number: null },
  ],
  36: [
    { id: "manual-add-larsson", name: "Hugo Larsson", position: "Midfielder", number: null },
    { id: "manual-add-affengruber", name: "David Affengruber", position: "Defender", number: null },
    { id: "manual-add-manuel-angel", name: "Manuel Ángel", position: "Midfielder", number: null },
  ],
};

// 이름 끝 단어(성)만 비교한다 - API-Football은 "N. Jackson"처럼 이름 이니셜+성으로 주는 경우가 많아서,
// SQUAD_ADDITIONS에 적어둔 풀네임("Nicolas Jackson")과 정확히 일치하진 않아도 같은 선수인 경우가 많다.
function surname(name) {
  return (name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .split(/\s+/)
    .pop()
    ?.toLowerCase();
}

export function applySquadAdditions(players, teamId) {
  const additions = SQUAD_ADDITIONS[String(teamId)];
  if (!additions || !additions.length) return players;
  const existingIds = new Set(players.map((p) => p.id));
  // API-Football 자체 데이터가 시간이 지나 따라잡으면(레이트리밋으로 처음엔 불완전하게 왔다가 나중에
  // 정상화되는 경우 포함) 수동 추가 목록과 실제 선수가 겹칠 수 있어, id뿐 아니라 성(姓)으로도 한 번 더
  // 걸러 중복 표시를 막는다(2026-09-06, 애스턴빌라에서 확인 - Suzuki/Ruggeri 등 5명이 이미 반영돼 있었음).
  const existingSurnames = new Set(players.map((p) => surname(p.name)));
  const toAdd = additions
    .filter((a) => !existingIds.has(a.id) && !existingSurnames.has(surname(a.name)))
    .map((a) => ({ nationality: null, age: null, photo: null, ...a }));
  return [...players, ...toAdd];
}

// 일부 선수는 raw.height/weight에 단위가 이미 붙어 오고(예: "185 cm"), 일부는 숫자만 온다(예: "183") ->
// 이미 단위가 있으면 그대로 쓰고, 없으면 붙인다.
function withUnit(value, unit) {
  if (!value) return null;
  return String(value).toLowerCase().includes(unit) ? String(value) : `${value} ${unit}`;
}

export function normalizePlayerDetail(raw) {
  return {
    id: String(raw.id),
    name: raw.name,
    position: raw.position || null,
    nationality: raw.nationality || null,
    number: raw.number ?? null,
    team: null,
    dateBorn: raw.birth?.date || null,
    height: withUnit(raw.height, "cm"),
    weight: withUnit(raw.weight, "kg"),
    photo: raw.photo || null,
    description: null,
  };
}

// 이적시장 탭에 보여줄 "지금 이적시장"만 남긴다 - /transfers?team=은 그 팀의 이적 역사 전체를 주기
// 때문에 옛날 이적까지 다 보이면 응답도 쓸데없이 커지고 원하는 느낌도 안 난다.
// 예전엔 "올해(달력 연도)" 전체를 기준으로 잘랐는데, 그러면 겨울 창구(1~2월) 이적까지 같이 섞여
// 나왔다 - 사용자 요청으로 "이번 여름 이적시장" 딱 그 기간(대회별 transferWindows[1])만 남긴다.
// 대회 코드가 없으면(호출부에서 안 넘겨준 경우) 판단할 기준이 없으니 안전하게 연도만으로 거른다.
function isThisSummerWindow(dateStr, competitionCode) {
  const t = new Date(dateStr);
  if (Number.isNaN(t.getTime())) return false;
  if (t.getUTCFullYear() !== new Date().getUTCFullYear()) return false;
  const comp = competitionCode ? findCompetition(competitionCode) : null;
  return comp ? isInSummerTransferWindow(comp, t) : true;
}

// player 하나가 여러 시즌에 걸쳐 여러 번 이적했을 수 있어 response 배열 전체를 순회하며,
// 그 팀이 "in"(영입) 또는 "out"(방출)으로 관여한 이적만 골라 방향을 붙인다.
export function normalizeTeamTransfers(rawResponse, teamId, competitionCode) {
  const results = [];

  for (const entry of rawResponse || []) {
    const player = entry.player;
    if (!player?.id) continue;

    for (const t of entry.transfers || []) {
      if (!t.date || !isThisSummerWindow(t.date, competitionCode)) continue;

      const inTeam = t.teams?.in;
      const outTeam = t.teams?.out;
      const isIncoming = String(inTeam?.id) === String(teamId);
      const isOutgoing = String(outTeam?.id) === String(teamId);
      if (!isIncoming && !isOutgoing) continue;

      results.push({
        playerId: String(player.id),
        playerName: player.name,
        playerPhoto: player.photo || null,
        fromTeam: outTeam ? koreanTeamName(outTeam.id, outTeam.name) : "알 수 없음",
        fromCrest: outTeam ? safeCrest(outTeam.id, outTeam.logo) : null,
        toTeam: inTeam ? koreanTeamName(inTeam.id, inTeam.name) : "알 수 없음",
        toCrest: inTeam ? safeCrest(inTeam.id, inTeam.logo) : null,
        date: t.date,
        moveType: t.type || null,
        direction: isIncoming ? "in" : "out",
      });
    }
  }

  return results;
}

export function normalizeTransfer(raw) {
  const inTeam = raw.teams?.in;
  return {
    team: inTeam ? koreanTeamName(inTeam.id, inTeam.name) : "알 수 없음",
    crest: inTeam ? safeCrest(inTeam.id, inTeam.logo) : null,
    joined: raw.date || null,
    departed: null,
    moveType: raw.type || null,
  };
}

// /injuries는 시즌 전체의 "결장 이력"을 주기 때문에(현재 부상 여부 플래그가 아님),
// 최근 30일 이내 + 선수별 최신 1건만 남겨서 "지금 결장 중일 가능성이 높은 선수" 목록으로 근사한다.
const INJURY_RECENCY_DAYS = 30;
// 원래 3명으로 잘랐는데, 팀 하나에 동시에 3명 넘게 결장 중인 시기(예: 뮌헨처럼 노이어/그나브리/
// 자이바리 등이 한꺼번에 빠진 주간)엔 가장 최근 다친 선수(예: 해리 케인)가 상위 3명 밖으로 밀려
// 명단에서 아예 안 보이는 제보(2026-12-08)로 발견 - 넉넉하게 늘렸다.
const MAX_INJURIES_SHOWN = 8;

export function normalizeInjuries(rawList) {
  const cutoff = Date.now() - INJURY_RECENCY_DAYS * 24 * 60 * 60 * 1000;
  const byPlayer = new Map();

  for (const entry of rawList || []) {
    const fixtureDate = entry.fixture?.date ? new Date(entry.fixture.date).getTime() : null;
    if (!fixtureDate || fixtureDate < cutoff) continue;

    const name = entry.player?.name;
    if (!name) continue;

    const existing = byPlayer.get(name);
    if (!existing || fixtureDate > existing.date) {
      byPlayer.set(name, { name, reason: entry.player?.reason || null, date: fixtureDate });
    }
  }

  return Array.from(byPlayer.values())
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_INJURIES_SHOWN)
    .map(({ name, reason }) => ({ name, reason }));
}

export function normalizePlayerSeasonStats(statisticsList) {
  return (statisticsList || [])
    .filter((s) => s.games?.appearences)
    .map((s) => ({
      season: `${s.league.season}`,
      competition: s.league.name,
      competitionBadge: s.league.logo || null,
      team: s.team?.name || null,
      appearances: s.games?.appearences ?? null,
      goals: s.goals?.total ?? null,
      assists: s.goals?.assists ?? null,
      minutes: s.games?.minutes ?? null,
    }));
}
