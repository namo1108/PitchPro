import { getJSON, putJSON } from "./kv.js";
import { KV_KEYS } from "./config.js";

// 라이브스코어(livescore.in)는 플래시스코어(FlashScore)와 같은 회사(Livesport) 제품이라 백엔드도
// 공유한다 - global.flashscore.ninja가 실제 데이터 서버다(웹 화면 도메인 livescore.in과는 별개).
// 응답은 JSON이 아니라 "키÷값" 쌍을 "¬"로 이어붙이고 레코드는 "~"로 끊는 독자 텍스트 포맷이다
// (사람이 읽을 수 있는 한글 라벨이 그대로 들어있어 scoreman123/AiScore처럼 카테고리 번호를 추측할
// 필요가 없다 - 2026-08-30, 사용자가 브라우저 devtools 네트워크 탭에서 직접 캡처해 찾아냄).
//
// 인증: 모든 요청에 정적 헤더 "x-fsign: SW9D1eZo"가 필요하다(실제 브라우저 요청에서 그대로 확인함,
// 이름은 "서명"이지만 고정값 - 시간이 지나면 이 값 자체가 바뀔 수 있으니 401이 나기 시작하면 가장
// 먼저 의심할 것). Referer도 같이 보낸다.
//
// - /{projectId}/x/feed/t_1_{ZB}_{ZEE}_9_ko_1 : 대회 일정(대회당 고정, 시즌 내내 안 바뀜) - 대회
//   헤더 레코드 하나 + 경기 레코드 여러 개. 경기 레코드 필드: AA=이벤트ID, AD=킥오프(UTC 초, 우리
//   utcDate와 그대로 비교 가능), CX=홈팀명, AF=원정팀명, PX/PY=팀ID, AG/AH=현재 스코어. {ZB}/{ZEE}는
//   대회별로 다른 고정 식별자라 대회 페이지를 열어 네트워크 탭에서 한 번씩 캡처해야 알 수 있다(경기당
//   아니라 대회당 한 번만 하면 됨) - FLASHSCORE_SCHEDULE_FEED에 등록해서 쓴다.
// - /{projectId}/x/feed/df_st_1_{eventId} : 그 경기의 통계. "경기"(전체 누적) 구간이 먼저 나오고
//   그 뒤에 "전반전"/"후반전" 구간이 이어지는데, 우리는 항상 맨 앞 "경기"(전체) 구간까지만 읽는다.
const PROJECT_ID = "79"; // 한국(ko) 로케일 프로젝트ID - livescore.in 자체가 이미 이 프로젝트로 고정
const FSIGN = "SW9D1eZo";
const HEADERS = {
  referer: "https://www.livescore.in/",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "x-fsign": FSIGN,
};

// 대회별 일정 피드 이름 - 대회 페이지를 열어 devtools에서 한 번씩 캡처해서 등록한다(경기당 아니라
// 대회당 한 번, 시즌 내내 고정값으로 보임).
const FLASHSCORE_SCHEDULE_FEED = {
  K3: "t_1_106_Q19CngBE_9_ko_1",
  K4: "t_1_106_vyT5uJOH_9_ko_1",
};

// 2026-12-21 - soccerway.com이 이제 Flashscore(Livesport)와 같은 백엔드를 쓴다는 걸 확인했다
// (사용자가 soccerway 경기 URL의 mid= 값을 df_st_1 피드에 그대로 넣어보니 동작함). "f_1_0_9_ko_1"는
// 오늘 경기가 있는 전 세계 모든 대회를 한 번에 담은 전역 일정 피드라, K3/K4처럼 대회마다 수동으로
// devtools에서 ID를 캡처하지 않아도 빅5리그/에레디비지에 등 어떤 대회든 그 대회에 경기가 있는 날
// 자동으로 ZB/ZEE(대회 ID)를 찾아 쓸 수 있다. 대회명(ZA, 한글)은 "라리가"/"라리가2", "세리에 A"/
// "세리에 B", 여자부 리그 등으로 오매칭 위험이 있어서, 대신 ZL(대회 URL 슬러그, 예:
// "/kr/soccer/england/premier-league/")로 매칭한다 - 훨씬 안전한 식별자다.
const COMPETITION_SLUG = {
  PL: "/kr/soccer/england/premier-league/",
  PD: "/kr/soccer/spain/laliga/",
  BL1: "/kr/soccer/germany/bundesliga/",
  SA: "/kr/soccer/italy/serie-a/",
  DED: "/kr/soccer/netherlands/eredivisie/",
  FL1: "/kr/soccer/france/ligue-1/",
  J1: "/kr/soccer/japan/j1-league/",
};
const COMPETITION_ID_CACHE_TTL_SECONDS = 24 * 60 * 60; // 시즌 내내 거의 고정값이라 하루 캐시로 충분

async function fetchFlashscoreFeed(feedName) {
  const res = await fetch(`https://global.flashscore.ninja/${PROJECT_ID}/x/feed/${feedName}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`flashscore ${feedName} ${res.status}`);
  return res.text();
}

// 오늘 그 대회 경기가 하나도 없으면 전역 피드 자체에 대회 헤더가 안 실려서 못 찾는다 - 그런 날은
// 어차피 조회할 경기도 없으니 문제없다.
async function resolveCompetitionIds(env, competitionCode) {
  const slug = COMPETITION_SLUG[competitionCode];
  if (!slug) return null;

  const cacheKey = `flashscorecompid:${competitionCode}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached;

  try {
    const records = parseFeedRecords(await fetchFlashscoreFeed("f_1_0_9_ko_1"));
    const header = records.find((r) => r.ZL === slug);
    if (!header) return null;
    const ids = { zb: header.ZB, zee: header.ZEE };
    await putJSON(env, cacheKey, ids, { expirationTtl: COMPETITION_ID_CACHE_TTL_SECONDS });
    return ids;
  } catch (err) {
    console.error("flashscore global schedule fetch failed:", err);
    return null;
  }
}

// "~"로 레코드를 끊고, 레코드 안은 "¬"로 필드를 끊고, 필드는 "키÷값"이다. 가장 앞의 "÷"만 기준으로
// 나눈다(값 자체에 "÷"가 섞여 나올 일은 없지만 안전하게 first-split만 한다).
function parseFeedRecords(text) {
  return text.split("~").map((chunk) => {
    const record = {};
    for (const field of chunk.split("¬")) {
      const sep = field.indexOf("÷");
      if (sep === -1) continue;
      record[field.slice(0, sep)] = field.slice(sep + 1);
    }
    return record;
  });
}

// 라이브스코어 쪽 팀명은 띄어쓰기가 우리 쪽과 다르게 들어올 때가 있다(예: 금산인삼FC를 "금산 인삼"으로
// 표기, 2026-08-30 확인) - 공백을 없애고 부분 포함으로 비교해서 이런 표기 차이를 흡수한다.
function namesOverlap(a, b) {
  if (!a || !b) return false;
  const na = a.replace(/\s+/g, "");
  const nb = b.replace(/\s+/g, "");
  return na.includes(nb) || nb.includes(na);
}

export async function findFlashscoreMatchId(env, match) {
  let feedName = FLASHSCORE_SCHEDULE_FEED[match.competition.code];
  if (!feedName) {
    const ids = await resolveCompetitionIds(env, match.competition.code);
    if (!ids) return null;
    feedName = `t_1_${ids.zb}_${ids.zee}_9_ko_1`;
  }

  const refs = (await getJSON(env, KV_KEYS.flashscoreGameRefs)) || {};
  if (refs[match.id]) return refs[match.id];

  try {
    const records = parseFeedRecords(await fetchFlashscoreFeed(feedName));
    const targetKickoff = Math.round(new Date(match.utcDate).getTime() / 1000);
    const candidates = records.filter((r) => r.AA && r.AD && Number(r.AD) === targetKickoff);
    if (!candidates.length) return null;

    let found = candidates.find((r) => namesOverlap(r.CX, match.homeTeam.name) && namesOverlap(r.AF, match.awayTeam.name));
    // 동시킥오프 후보가 이거 하나뿐이면, 팀명 표기가 달라도(축구단 접미사 차이 등) 그대로 채택한다 -
    // 대회+킥오프 초 단위 일치라는 조건 자체가 이미 충분히 강한 식별자다.
    if (!found && candidates.length === 1) found = candidates[0];
    if (!found) return null;

    refs[match.id] = found.AA;
    await putJSON(env, KV_KEYS.flashscoreGameRefs, refs);
    return found.AA;
  } catch (err) {
    console.error("flashscore schedule feed fetch failed:", err);
    return null;
  }
}

// "84% (402/483)"처럼 퍼센트+분수가 같이 오는 라벨(패스) - 한 라벨에서 세 항목(성공률/성공/시도)을
// 한 번에 뽑는다. 못 읽으면 빈 객체(해당 경기엔 그 줄 자체를 안 그린다).
function parsePassField(raw) {
  const m = /^(\d+%)\s*\((\d+)\/(\d+)\)$/.exec(raw || "");
  if (!m) return {};
  return { passAccuracy: m[1], passesAccurate: Number(m[2]), totalPasses: Number(m[3]) };
}

// 라벨 문자열 -> {stats 필드, 값 변환}. K3/K4(scoreman123/livescore.in 공용 feed)뿐 아니라 2026-12-21
// 부터 빅5리그/에레디비지에(findFlashscoreMatchId의 전역 피드 폴백)에서도 같은 함수를 쓴다 - 라벨이
// 없는 경기는 그냥 건너뛰어서 K3/K4처럼 일부 항목만 오는 경우도 안전하다. "퍼센트(성공/시도)" 형태로
// 오는 롱패스/최전방 패스/크로스/태클은 분수를 안 쪼개고 문자열 그대로 보여준다(새로 생긴 값이라
// 기존 화면 로직이 숫자만 가정하는 곳이 없음 - statRow가 parseFloat로 앞자리 %만 읽어 막대를 그린다).
const LABEL_MAP = {
  "기대득점 (xG)": { key: "xg", format: Number },
  "유효슛 기대득점 (xGOT)": { key: "xgot", format: Number },
  볼점유율: { key: "possession", format: (v) => v }, // 이미 "49%" 형태 문자열로 옴
  "슈팅 합계": { key: "shotsTotal", format: Number },
  유효슈팅: { key: "shotsOnGoal", format: Number },
  빅찬스: { key: "bigChances", format: Number },
  코너킥: { key: "corners", format: Number },
  패스: { multi: parsePassField },
  경고: { key: "yellowCards", format: Number },
  "빗나간 슛": { key: "shotsOffGoal", format: Number },
  "차단된 슛": { key: "blockedShots", format: Number },
  "박스 안 슈팅": { key: "shotsInsideBox", format: Number },
  "박스 밖 슈팅": { key: "shotsOutsideBox", format: Number },
  골대: { key: "hitWoodwork", format: Number },
  "상대 박스 안 터치": { key: "touchesInBox", format: Number },
  "정확한 스루패스": { key: "throughBalls", format: Number },
  오프사이드: { key: "offsides", format: Number },
  프리킥: { key: "freeKicks", format: Number },
  롱패스: { key: "longBallAccuracy", format: (v) => v },
  "최전방으로 패스": { key: "finalThirdEntries", format: (v) => v },
  크로스: { key: "crosses", format: (v) => v },
  "기대도움 (xA)": { key: "xa", format: Number },
  스로우인: { key: "throwIns", format: Number },
  반칙: { key: "fouls", format: Number },
  태클: { key: "tackleSuccess", format: (v) => v },
  "경합 승리": { key: "duelsWon", format: Number },
  클리어링: { key: "clearances", format: Number },
  가로채기: { key: "interceptions", format: Number },
  "슈팅으로 연결된 실책": { key: "errorsLeadingToShot", format: Number },
  "실점으로 연결된 실책": { key: "defensiveErrors", format: Number },
  "골키퍼 선방": { key: "saves", format: Number },
  "실점 차단": { key: "goalsPrevented", format: Number },
  골킥: { key: "goalKicks", format: Number },
};

export async function fetchFlashscoreStatistics(eventId, match) {
  const records = parseFeedRecords(await fetchFlashscoreFeed(`df_st_1_${eventId}`));

  const homeStats = {};
  const awayStats = {};
  const seen = new Set();
  let inFullMatchSection = false;
  for (const r of records) {
    if (r.SE !== undefined) {
      // 첫 SE 레코드("경기")가 전체 누적 구간의 시작이고, 그다음 SE 레코드("전반전")부터는 그만 읽는다.
      if (!inFullMatchSection) {
        inFullMatchSection = true;
        continue;
      }
      break;
    }
    if (!inFullMatchSection || r.SG === undefined || r.SH === undefined || r.SI === undefined) continue;
    const mapping = LABEL_MAP[r.SG];
    if (!mapping || seen.has(r.SG)) continue;
    seen.add(r.SG);
    if (mapping.multi) {
      Object.assign(homeStats, mapping.multi(r.SH));
      Object.assign(awayStats, mapping.multi(r.SI));
      continue;
    }
    homeStats[mapping.key] = mapping.format(r.SH);
    awayStats[mapping.key] = mapping.format(r.SI);
  }

  if (!Object.keys(homeStats).length) return [];
  return [
    { teamId: String(match.homeTeam.id), stats: homeStats },
    { teamId: String(match.awayTeam.id), stats: awayStats },
  ];
}
