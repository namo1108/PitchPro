// Cloudflare Workers는 다른 고객들과 발신 IP를 공유하는데(전용 고정 IP는 엔터프라이즈 플랜 전용),
// 그 공유 IP가 API-Football 방화벽에 걸려서 계정 자체 한도(메가플랜, 분당 900)는 여유로운데도
// 계속 레이트리밋에 걸리는 것으로 확인됨(2026-09-20). 그래서 직접 호출 대신, 고정 IP를 가진
// 릴레이 서버(VPS + Caddy)를 하나 두고 그걸 거쳐서 나가도록 바꿨다 - 실제 API-Football 키는
// 이제 그 서버에만 있고, Worker는 PROXY_SECRET으로만 그 서버에 인증한다(apiFootball.js 참고).
export const API_FOOTBALL_BASE = "https://147-182-141-54.sslip.io";

// api-football.com(api-sports.io) 유료(Pro) 플랜으로 해외 리그 + K리그를 한 소스로 통합.
// apiFootballSeason은 API-Football이 각 리그에 대해 "current"로 표시하는 시즌 연도(리그마다 회계연도가
// 달라 수동 관리 필요 -> 시즌이 바뀌면 이 값을 갱신). emblem은 /leagues?id= 응답의 league.logo.
// transferWindows: 이적시장 크롤링 대상 여부를 정할 "등록 기간"(MM-DD, 며칠 여유를 둔 값 - 국가/연도별로
// 마감일이 며칠씩 흔들려서 정확한 날짜보다 넉넉한 구간이 안전함). 유럽 5대리그+주변국은 FIFA 국제이적
// 기간(6~9월 초, 1월)에 맞춰 통일돼 있고, 한국/일본/브라질/중국처럼 시즌이 달력 연도와 겹치는 리그는
// 시즌 개막 전(겨울)과 시즌 중(여름) 두 창구가 따로 있다. 값이 없으면(예: 대회/컵) 항상 열린 것으로 취급.
const EU_WINDOWS = [
  { start: "01-01", end: "02-07" },
  { start: "06-10", end: "09-08" },
];

// featured: AI 분석 탭에 실제 분석 카드를 만들어줄 대회만 true(나머지는 링크만 보여준다 - 팀당
// 조회 비용이 커서 전체 대회를 다 만들 수 없음). 2026-08-11 사용자 요청으로 유럽 5대리그 등 범용
// 커버리지 대신 K리그 전 부(1~4)+아시아/한국 대회+유럽 대항전+월드컵/유로만 남겨 그 안에서 더
// 깊은 분석에 집중하기로 범위를 좁혔다.
export const COMPETITIONS = [
  // featured: true(5대리그+챔스/유로파/컨퍼런스/AFC챔스1·2/코리아컵/FA컵/카라바오컵) - AI 분석은
  // 스포츠토토에서 실제로 다루는 주요 대회 위주로만 만든다(2026-08-29 사용자 요청, 계산 비용이 커서
  // 전체 대회로는 못 돌림 - src/routes/analysis.js의 FEATURED_CODES 참고).
  { code: "PL", name: "Premier League", emblem: "https://media.api-sports.io/football/leagues/39.png", apiFootballLeagueId: 39, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, featured: true },
  { code: "PD", name: "La Liga", emblem: "https://media.api-sports.io/football/leagues/140.png", apiFootballLeagueId: 140, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, featured: true },
  { code: "BL1", name: "Bundesliga", emblem: "https://media.api-sports.io/football/leagues/78.png", apiFootballLeagueId: 78, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, featured: true },
  { code: "SA", name: "Serie A", emblem: "https://media.api-sports.io/football/leagues/135.png", apiFootballLeagueId: 135, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, featured: true },
  { code: "FL1", name: "Ligue 1", emblem: "https://media.api-sports.io/football/leagues/61.png", apiFootballLeagueId: 61, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, featured: true },
  { code: "DED", name: "Eredivisie", emblem: "https://media.api-sports.io/football/leagues/88.png", apiFootballLeagueId: 88, apiFootballSeason: 2026, transferWindows: EU_WINDOWS },
  { code: "PPL", name: "Primeira Liga", emblem: "https://media.api-sports.io/football/leagues/94.png", apiFootballLeagueId: 94, apiFootballSeason: 2026, transferWindows: EU_WINDOWS },
  { code: "ELC", name: "Championship", emblem: "https://media.api-sports.io/football/leagues/40.png", apiFootballLeagueId: 40, apiFootballSeason: 2026, transferWindows: EU_WINDOWS },
  { code: "EFL", name: "EFL컵(카라바오컵)", emblem: "https://media.api-sports.io/football/leagues/48.png", apiFootballLeagueId: 48, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // realtime: false - 실사용자가 거의 안 보는 리그라(2026-09-17 사용자 확인), 라이브 폴링/순위
  // 회전에서 우선순위를 안 받게 뺀다(matchWindow.js/refreshApiFootballMatches.js/
  // refreshApiFootballStandings.js 참고) - 그만큼 K리그·유럽 5대리그·아시아 대회 등 실제로 보는
  // 대회에 API-Football 분당 한도 여유가 더 간다. 리그 탭/팀 검색/경기 상세는 그대로 동작하고,
  // 갱신 주기만 "조용한 시간대" 취급(최소 1시간에 한 번)으로 느려진다.
  // 2027-01-01 API-Football 직접 조회로 확인 - 브라질은 달력 연도가 곧 시즌이라 1월 말 개막하는
  // 2027시즌이 이미 "current"로 바뀌어 있었다(2026시즌 그대로 두면 이미 끝난 예전 시즌만 잡힘).
  { code: "BSA", name: "Brasileirão", emblem: "https://media.api-sports.io/football/leagues/71.png", apiFootballLeagueId: 71, apiFootballSeason: 2027, transferWindows: [{ start: "01-01", end: "04-03" }, { start: "07-15", end: "09-18" }], realtime: false },
  { code: "CL", name: "Champions League", emblem: "https://media.api-sports.io/football/leagues/2.png", apiFootballLeagueId: 2, apiFootballSeason: 2026, hasBracket: true, featured: true },
  { code: "EL", name: "Europa League", emblem: "https://media.api-sports.io/football/leagues/3.png", apiFootballLeagueId: 3, apiFootballSeason: 2026, hasBracket: true, featured: true },
  { code: "ECL", name: "유로파 컨퍼런스리그", emblem: "https://media.api-sports.io/football/leagues/848.png", apiFootballLeagueId: 848, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // 2024-25시즌부터 개편된 대회명(옛 AFC 챔피언스리그 -> Elite, 옛 AFC컵 -> Two). K리그 구단들이
  // 직접 출전하는 대회라 유로파리그보다 국내 팬 관심도가 높아 featured로 잡는다.
  { code: "ACL", name: "AFC 챔피언스리그 엘리트", emblem: "https://media.api-sports.io/football/leagues/17.png", apiFootballLeagueId: 17, apiFootballSeason: 2026, hasBracket: true, featured: true },
  { code: "ACL2", name: "AFC 챔피언스리그 투", emblem: "https://media.api-sports.io/football/leagues/18.png", apiFootballLeagueId: 18, apiFootballSeason: 2026, hasBracket: true, featured: true },
  { code: "FA", name: "FA컵", emblem: "https://media.api-sports.io/football/leagues/45.png", apiFootballLeagueId: 45, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // "이탈리아컵도 AI 분석해줘" 요청(2026-12-09) - FA컵/EFL컵과 같은 급의 유럽 국내컵대회.
  { code: "CIT", name: "코파 이탈리아", emblem: "https://media.api-sports.io/football/leagues/137.png", apiFootballLeagueId: 137, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // WC/EC/ACUP는 국가대표 토너먼트라 몇 년에 한 번뿐이라(스포츠토토가 상시로 다루는 대회가 아님)
  // AI 분석 대상에서 뺐다(2026-08-29) - 리그 탭/경기 목록에는 그대로 나온다.
  { code: "WC", name: "World Cup", emblem: "/img/emblems/worldcup.jpg", apiFootballLeagueId: 1, apiFootballSeason: 2026, hasBracket: true },
  { code: "EC", name: "European Championship", emblem: "https://media.api-sports.io/football/leagues/4.png", apiFootballLeagueId: 4, apiFootballSeason: 2024, hasBracket: true },
  // 아시안게임 축구(남자, 23세 이하+와일드카드) - 2026 아이치·나고야 대회(사용자가 API-Football
  // 대시보드에서 리그 id 확인해줌, 2026-09-15 - 컬럼이 "ID (V3)"=803, "ID (V2)"=8804 둘이 있었는데,
  // 우리는 v3.football.api-sports.io를 쓰니 803이 맞다. 803으로 며칠째 경기가 하나도 안 잡혔던 건
  // ID가 틀려서가 아니라 다른 이유(대회가 아직 API-Football에 등록만 되고 실제 경기 데이터가
  // 안 채워졌을 가능성 등) - 계속 지켜봐야 함.
  { code: "AG", name: "아시안게임", emblem: "https://media.api-sports.io/football/leagues/803.png", apiFootballLeagueId: 803, apiFootballSeason: 2026, hasBracket: true },
  // 리그별로 League A/B/C 조 편성 후 조별리그(순위표) -> 파이널포(대진표) 순서로 진행되는 대회라
  // hasBracket로 등록해두면 leagues.js의 loadBracketOrStandings가 알아서 조별리그 기간엔 순위표를,
  // 파이널포에 들어가면 대진표를 보여준다(챔피언스리그 리그페이즈와 동일한 패턴, 2026-09-25).
  { code: "UNL", name: "UEFA 네이션스리그", emblem: "https://media.api-sports.io/football/leagues/5.png", apiFootballLeagueId: 5, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // CONCACAF는 API-Football이 대회 시즌을 "2025"로 표기(확인 2026-09-25, 유럽과 시즌 표기 연도가 다름).
  { code: "CNL", name: "CONCACAF 네이션스리그", emblem: "https://media.api-sports.io/football/leagues/536.png", apiFootballLeagueId: 536, apiFootballSeason: 2025, hasBracket: true, featured: true },
  { code: "KL1", name: "K리그1", emblem: "https://media.api-sports.io/football/leagues/292.png", apiFootballLeagueId: 292, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "04-01" }, { start: "07-05", end: "08-25" }], featured: true },
  // promotionSpots: K리그2는 1~2위 자동 승격 + 3~6위 승격 플레이오프라 1~6위 전체가 "승격권"이다
  // (사용자 확인, 2026-07). 지정 안 한 다른 리그는 순위표 렌더링 쪽의 기존 근사 규칙(상위 4/하위 3)을 쓴다.
  { code: "KL2", name: "K리그2", emblem: "https://media.api-sports.io/football/leagues/293.png", apiFootballLeagueId: 293, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "04-01" }, { start: "07-05", end: "08-25" }], featured: true, promotionSpots: 6 },
  { code: "KFA", name: "코리아컵", emblem: "https://media.api-sports.io/football/leagues/294.png", apiFootballLeagueId: 294, apiFootballSeason: 2026, hasBracket: true, featured: true },
  // K3/K4는 API-Football 커버리지가 순위/경기 일정 위주라 스쿼드·라인업·통계는 비어 보일 수 있음(정상 동작).
  // 등록 기간은 K리그1/2와 동일한 KFA 규정을 따른다. featured는 뺐다(2026-08-29) - AI 분석은
  // 스포츠토토 대상 대회 위주로만, K3/K4는 그 대상이 아님(리그 탭/경기 목록엔 그대로 나온다).
  { code: "K3", name: "K3리그", emblem: "/img/emblems/k3리그.png", apiFootballLeagueId: 295, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "04-01" }, { start: "07-05", end: "08-25" }] },
  { code: "K4", name: "K4리그", emblem: "/img/emblems/k4리그.png", apiFootballLeagueId: 1234, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "04-01" }, { start: "07-05", end: "08-25" }] },
  // J1만 2026시즌부터 춘추제(3월~12월)에서 추춘제(8월~이듬해 6월)로 먼저 개편되면서, API-Football의
  // "현재 시즌" 라벨이 2026이 아니라 2027로 바뀌었다(2026-08-07~2027-06-06 시즌을 "2027"로 부름,
  // 2026-11-06 확인 - "J1리그가 노출이 안 된다" 제보 원인. season=2026으로 조회하면 이미 끝난 예전
  // 시즌만 나와서 오늘 이후 경기가 하나도 안 걸렸다). J2/J3는 아직 개편 전이라(API-Football 기준
  // 현재 시즌 여전히 2026) season을 그대로 둔다 - 둘 다 바뀌었을 거라 지레짐작하지 말 것, 직접 확인함.
  { code: "J1", name: "J1리그", emblem: "https://media.api-sports.io/football/leagues/98.png", apiFootballLeagueId: 98, apiFootballSeason: 2027, transferWindows: [{ start: "01-01", end: "03-01" }, { start: "07-01", end: "08-10" }] },
  { code: "J2", name: "J2리그", emblem: "https://media.api-sports.io/football/leagues/99.png", apiFootballLeagueId: 99, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "03-01" }, { start: "07-01", end: "08-10" }], realtime: false },
  { code: "J3", name: "J3리그", emblem: "https://media.api-sports.io/football/leagues/100.png", apiFootballLeagueId: 100, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "03-01" }, { start: "07-01", end: "08-10" }], realtime: false },
  // featured: true - AI 분석 대상에 추가(2026-10-17 사용자 요청 - 5대리그/챔스/K리그/AFC챔스와
  // 같은 급의 "주요 리그"로 취급해달라는 요청).
  // 2027-01-01 API-Football 직접 조회로 확인 - MLS/노르웨이도 브라질과 같은 달력 연도 시즌이라
  // 2027시즌이 이미 "current"로 바뀌어 있었다.
  { code: "MLS", name: "MLS", emblem: "https://media.api-sports.io/football/leagues/253.png", apiFootballLeagueId: 253, apiFootballSeason: 2027, transferWindows: [{ start: "01-20", end: "04-02" }, { start: "07-06", end: "09-09" }], featured: true },
  { code: "NOR", name: "노르웨이 1부", emblem: "https://media.api-sports.io/football/leagues/103.png", apiFootballLeagueId: 103, apiFootballSeason: 2027, transferWindows: [{ start: "01-01", end: "04-15" }, { start: "07-01", end: "08-10" }], realtime: false },
  { code: "DEN", name: "덴마크 1부", emblem: "https://media.api-sports.io/football/leagues/119.png", apiFootballLeagueId: 119, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, realtime: false },
  { code: "SCO", name: "스코틀랜드 1부", emblem: "https://media.api-sports.io/football/leagues/179.png", apiFootballLeagueId: 179, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, realtime: false },
  // 추적 대회 목록에 없다 보니 오현규(베식타스) 관련 뉴스가 분류될 코드가 없어서, 기사 속에 같이
  // 언급된 세리에A 선수(블라호비치) 쪽으로 리그 배지가 잘못 붙는 문제가 있었다(사용자 제보,
  // 2026-12-09 - "터키리그가 로고가 세리아로 되어있어"). 순위표/뉴스 분류기(newsClassifier.js)에
  // 팀 이름이 자동으로 들어가게 추가한다.
  { code: "TUR", name: "튀르키예 쉬페르리그", emblem: "https://media.api-sports.io/football/leagues/203.png", apiFootballLeagueId: 203, apiFootballSeason: 2026, transferWindows: EU_WINDOWS, realtime: false },
  // 친선경기는 순위표/득점왕 개념이 없어 리그 탭에는 노출하지 않는다(경기 목록에는 그대로 나온다).
  { code: "FRIENDLY", name: "클럽 친선경기", emblem: "https://media.api-sports.io/football/leagues/667.png", apiFootballLeagueId: 667, apiFootballSeason: 2026, hideFromLeagueTab: true },
  // 호주는 남반구라 시즌(10월~5월)에 맞춰 시즌 개막 전(8~11월)/중반(1월) 두 창구를 쓴다.
  // 2027-01-01 API-Football 직접 조회로 확인 - 2025시즌(2025-10~2026-05)은 이미 끝났고 2026시즌
  // (2026-10-16~2027-05-09, 지금 진행 중)이 current로 바뀌어 있었다.
  { code: "AUS", name: "호주 1부(A-League)", emblem: "https://media.api-sports.io/football/leagues/188.png", apiFootballLeagueId: 188, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "01-31" }, { start: "08-01", end: "11-15" }] },
  // 사우디는 최근 몇 시즌 유럽보다 살짝 더 늦게까지 등록을 받아줘서 마감을 여유 있게 잡는다.
  // 2027-01-01 API-Football 직접 조회로 확인 - 2026시즌(2026-08-13~2027-05-29, 지금 진행 중)이
  // current로 바뀌어 있었다(2025시즌은 이미 끝남).
  { code: "KSA", name: "사우디 1부", emblem: "https://media.api-sports.io/football/leagues/307.png", apiFootballLeagueId: 307, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "02-10" }, { start: "06-01", end: "09-15" }], realtime: false },
  { code: "CHN", name: "중국 슈퍼리그", emblem: "https://media.api-sports.io/football/leagues/169.png", apiFootballLeagueId: 169, apiFootballSeason: 2026, transferWindows: [{ start: "01-01", end: "03-05" }, { start: "06-20", end: "08-10" }] },
  // 국가대표 친선경기(A매치): 클럽 친선경기(667)와 별개로 API-Football은 국가대표 친선경기를 리그
  // id 10 "Friendlies"로 묶어서 제공한다(유소년/여자 대표팀 경기도 섞여 있지만 팀 검색과 마찬가지로
  // 여기선 성인 남자 대표팀 경기 위주로 노출). 친선경기라 순위표/득점왕 개념이 없어 리그 탭엔 안 보여준다.
  // AI 분석 대상에 추가(2026-09-25 사용자 요청) - featured: true를 줘야 리그 탭엔 안 보이면서도
  // (hideFromLeagueTab 유지) AI 분석 카드 후보에는 들어간다(routes/analysis.js의 FEATURED_CODES).
  { code: "INTFRIENDLY", name: "국가대표 친선경기", emblem: "https://media.api-sports.io/football/leagues/10.png", apiFootballLeagueId: 10, apiFootballSeason: 2026, hideFromLeagueTab: true, featured: true },
  // 월드컵 아시아 지역예선: 친선경기(INTFRIENDLY)만 등록해뒀더니 예선전은 캐시에 없어서 "다음 경기"엔
  // 뜨는데(팀 상세는 API-Football 실시간 조회라 대회 등록 여부와 무관) 정작 집관인증은 "경기를 찾을 수
  // 없습니다"로 실패하는 문제가 있었다(2026-08-11 제보) - 친선경기와 마찬가지로 등록해서 캐시에 포함시킨다.
  { code: "WCQAFC", name: "월드컵 아시아 지역예선", emblem: "https://media.api-sports.io/football/leagues/30.png", apiFootballLeagueId: 30, apiFootballSeason: 2026, hideFromLeagueTab: true },
  // 아시안컵: 대한민국 대표팀의 실제 다음 예정 경기(확인일 2026-07-25 기준 2027년 1월)가 이 대회라,
  // 국가대표팀도 집관인증이 되려면(경기 목록 캐시에 있어야 체크인 가능) 여기에 등록해둬야 한다.
  { code: "ACUP", name: "아시안컵", emblem: "https://media.api-sports.io/football/leagues/7.png", apiFootballLeagueId: 7, apiFootballSeason: 2027, hasBracket: true },
];

// 리그별 중계처 바로가기 - 경기별 딥링크는 제공되는 데이터가 없어 대회 단위 대표 링크로 연결한다
// (정확한 편성표/딥링크가 아니라 "어디서 보는지"를 안내하는 용도).
export const BROADCAST_LINKS = {
  KL1: { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" },
  KL2: { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" },
  PL: { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" },
  BL1: { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" },
  PD: { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" },
  KFA: { provider: "유튜브", url: "https://www.youtube.com/results?search_query=%EC%BD%94%EB%A6%AC%EC%95%84%EC%BB%B5" },
};

const KOREA_CUP_YOUTUBE = { provider: "유튜브", url: "https://www.youtube.com/results?search_query=%EC%BD%94%EB%A6%AC%EC%95%84%EC%BB%B5" };
const KOREA_CUP_COUPANG = { provider: "쿠팡플레이", url: "https://www.coupangplay.com/sports" };

// 코리아컵은 라운드별로 중계처가 갈린다(2026시즌 기준 KFA 공식 발표) - 2라운드까지는 유튜브,
// 3라운드(=API-Football 라운드 표기로 "Round of 32")부터는 쿠팡플레이. matchday(API-Football의
// league.round)를 실제 KFA 공식 라운드 날짜(1라운드 7/4, 2라운드 7/15, 3라운드 7/29, 16강 8/19)와
// 대조해서 확인한 매핑이다: "Round of 128"=1라운드, "Round of 64"=2라운드, "Round of 32"=3라운드부터.
const KOREA_CUP_COUPANG_ROUNDS = new Set([
  "Round of 32",
  "Round of 16",
  "Quarterfinals",
  "Quarter-finals",
  "Semifinals",
  "Semi-finals",
  "Final",
]);

export function findBroadcastLink(competitionCode, round) {
  if (competitionCode === "KFA") {
    return round && KOREA_CUP_COUPANG_ROUNDS.has(round) ? KOREA_CUP_COUPANG : KOREA_CUP_YOUTUBE;
  }
  return BROADCAST_LINKS[competitionCode] || null;
}

export function findCompetition(code) {
  return COMPETITIONS.find((c) => c.code === code);
}

export function findCompetitionByLeagueId(leagueId) {
  return COMPETITIONS.find((c) => String(c.apiFootballLeagueId) === String(leagueId));
}

// 캐시로 미리 채워두는 경기 목록의 날짜 범위(오늘 기준 -DAYS_BEFORE ~ +DAYS_AFTER, 또는 아래
// MATCH_SCHEDULE_END_DATE 중 더 늦은 쪽). 이 범위 밖의 날짜를 요청하면 목록은 빈 배열로 온다.
export const MATCH_WINDOW_DAYS_BEFORE = 3;
export const MATCH_WINDOW_DAYS_AFTER = 7;
// "2026년 끝날 때까지 일정 다 넣어줘" 요청으로 추가한 고정 상한선 - /fixtures?from&to는 날짜 범위가
// 넓어져도 호출 1번은 그대로라(API-Football 쿼터에 영향 없음) 안전하게 늘릴 수 있다. 연도가 바뀌면
// 이 값도 다음 해 말로 옮겨줘야 한다(COMPETITIONS의 apiFootballSeason과 같은 성격의 수동 관리 값).
export const MATCH_SCHEDULE_END_DATE = "2027-12-31";

export const KV_KEYS = {
  matches: "matches:apifootball:v1",
  standings: "standings:apifootball:v1",
  news: "news:v1",
  // 속보/단독은 "최근 40개"(news:v1) 노출 한도와 별개로 따로 보관한다 - K리그 시상식처럼 한 이벤트가
  // 몇 시간째 계속 기사를 쏟아내는 날엔, 몇 시간 전에 뜬 진짜 속보(예: 맨시티 판결문 공개)가 40개
  // 안에 못 들어서 속보 팝업 자체가 못 뜨는 문제가 있었다(2026-12-07 제보 - "팝업은 작동을 안하는거
  // 같은데"). refreshNews.js가 매번 새로 찾은 속보를 이 저장소에 누적(링크 기준 중복 제거, 24시간
  // 지나면 자동 제거)해서, 최신 뉴스 풀에서 밀려나도 속보만큼은 하루 동안 계속 팝업 대상에 남는다.
  breakingNews: "news:breaking:v1",
  transferMarket: "transfers:market:v1",
  pushSubscriptionsIndex: "push:subs:index",
  pushSubscriptionPrefix: "push:sub:",
  pushUsernameIndexPrefix: "push:byusername:",
  prevScores: "scores:prev:v1",
  prevStatuses: "status:prev:v1",
  // pollLiveMatches가 지금 이 틱에서 실제로 빠른 폴링 루프(최대 50초)를 도는 중인지 표시 - TTL로
  // 자동 만료되니 별도 해제(delete) 없이 "쓰고 방치"만 해도 된다. refreshApiFootballMatches처럼
  // 무거운 작업이 겹치는 크론 틱에서 또 도는 걸 막을 때 쓴다(2026-09-09, pollLiveMatches.js 참고).
  livePollActive: "livepoll:active:v1",
  // livePollActive와 별개 용도(2026-11-08, Pro 플랜 분당 300회 한도에서 레이트리밋이 너무 잦다는
  // 제보 조사 중 추가) - livePollActive는 "최근에 돌았음" 신호로 일부러 루프 종료 후에도 TTL(70초)
  // 만큼 남겨두는데(그래야 refreshApiFootballMatches가 그동안 계속 스킵됨, 의도된 동작), 이 키는
  // 반대로 "지금 이 순간 실제로 루프를 돌고 있는지"만 엄격하게 본다 - 크론이 1분마다 도는데 이
  // 루프가 50초까지 걸릴 수 있어서 다음 틱이 겹쳐 들어오면 pollLiveMatches 자신이 두 번 동시에
  // live=all을 2.5초 간격으로 때려서 분당 호출량이 두 배가 되는 걸 막는다. 루프 진입 시 쓰고
  // 루프가 끝나는 즉시(finally) 지운다 - 죽어도 TTL로 자동 해제.
  livePollRunning: "livepoll:running:v1",
  lastRunPrefix: "lastrun:",
  detailPrefix: "detail:",
  // 로그인/집관인증/레벨/친구/명예의 전당(선택 기능) 관련 저장소.
  userPrefix: "user:",
  nicknameIndexPrefix: "nickname:",
  sessionPrefix: "session:",
  checkinPrefix: "checkin:",
  // 승부예측 게임(선택 기능, 2026-11-10) - 집관인증과 똑같은 "참여 기록 -> 경기 끝나면 크론이 정산" 패턴.
  predictionPrefix: "predict:",
  leaderboardCache: "leaderboard:v1",
  kleagueAdidasPoints: "kleague:adidaspoint:v1",
  // 우리 내부 경기 id -> kleague.com 자체 식별자(year/leagueId/gameId/meetSeq) 매핑.
  // refreshKLeagueResults.js가 스케줄 조회 때마다 갱신하고, matchDetail.js가 API-Football이
  // 비어있을 때(쿼터 소진 등) 매치센터 폴백 조회에 이 매핑으로 kleague.com을 바로 찾아간다.
  kleagueGameRefs: "kleague:gamerefs:v1",
  // K3/K4는 kleague.com이 아닌 KFA(대한축구협회) 공식 사이트가 매치센터 폴백 소스라 별도 키로 관리한다.
  // 우리 내부 경기 id -> KFA layer_popup 상세 조회 식별자(idx/sIdx/div) 매핑.
  kfaGameRefs: "kfa:gamerefs:v1",
  // MLS도 API-Football이 라인업/통계를 안 줘서(2026-08-23 확인) mlssoccer.com 자체 매치센터로
  // 폴백한다. 우리 내부 경기 id -> mlssoccer.com sportecId(예: "MLS-MAT-0009JJ") 매핑.
  mlsGameRefs: "mls:gamerefs:v1",
  // K3/K4는 KFA 공식 사이트가 경기 종료 후에만 상세를 열어줘서(라이브 중엔 항상 빔) AiScore로
  // 라이브 통계를 보강한다. 우리 내부 경기 id -> AiScore match_id 매핑.
  aiscoreGameRefs: "aiscore:gamerefs:v1",
  // scoreman123.com은 AiScore보다 라벨이 확실한 통계를 준다(2026-08-23) - 팀 매핑이 확인된 경기부터
  // 우선 이걸로 채운다. 우리 내부 경기 id -> scoreman123 매치ID 매핑.
  scoremanGameRefs: "scoreman:gamerefs:v1",
  // 라이브스코어(livescore.in, 플래시스코어 계열)는 scoreman123/AiScore보다 항목이 많고(슈팅/유효슈팅/
  // 코너킥/반칙/점유율) 라벨도 한글 그대로 와서 가장 우선 시도하는 소스다(2026-08-30) - 팀ID 하드코딩
  // 없이 매 시즌 대회 일정 피드에서 킥오프시각+팀명으로 직접 찾는다. 우리 내부 경기 id -> 라이브스코어
  // 이벤트ID(예: "lMaiEwi5") 매핑.
  flashscoreGameRefs: "flashscore:gamerefs:v1",
  // 경기당 이미 알림 보낸 퇴장(선수+시각)을 기록해두는 중복방지용 저장소. 하루 지나면 만료시켜 정리한다.
  notifiedCards: "cards:notified:v1",
  // 리그 검색에서 국가대표팀도 찾을 수 있도록 캐시해두는 국가대표팀 목록(성인 남자만).
  nationalTeams: "teams:national:v1",
  // FIFA 랭킹(211개국 전체 + 전월 대비 변동) - scheduled/refreshFifaRanking.js가 채운다.
  fifaRanking: "fifa:ranking:v1",
  // 팬 커뮤니티 게시판. index는 최신순 요약 목록(글 본문/댓글은 안 담음 - 목록 조회가 무거워지지 않게),
  // 글 본문+댓글 전체는 postPrefix로 글 하나씩 따로 저장한다.
  communityPostIndex: "community:posts:index",
  communityPostPrefix: "community:post:",
  // 신고 목록 - 게시글/댓글 공용으로 한 인덱스에 쌓는다(양이 많지 않을 거라 굳이 분리할 필요 없음).
  communityReportIndex: "community:reports:index",
  // 크론 실패/이상감지 로그 - 예전엔 발생할 때마다 관리자에게 푸시 알림을 보냈는데, 너무 잦아서
  // (2026-08-26 피드백) 조용히 여기에 쌓아두고 관리자 페이지에서 몰아서 확인하는 방식으로 바꿨다.
  adminAlertLog: "admin:alertlog:v1",
  // 포인트가 오르내릴 때마다(집관인증 참여/승리/패배 정산 등) 한 줄씩 남기는 개인별 내역 - 유저당
  // 최근 POINTS_LOG_MAX_ENTRIES개만 유지한다(무한정 쌓아두지 않음).
  pointsLogPrefix: "pointslog:",
  // Transfermarkt 실제 이적료 보강용 캐시. player: API-Football 선수ID -> Transfermarkt 선수ID
  // (검색 반복 방지), fee: 선수ID+날짜 -> 실제 이적료(또는 못 찾음) - 한 번 찾으면 refreshTransferMarket.js가
  // 매번 새로 조회하는 이적 목록에 네트워크 호출 없이 그대로 덧붙일 수 있다.
  transfermarktPlayerPrefix: "tmplayer:",
  transfermarktFeePrefix: "tmfee:",
  // 외부 분석 도구 없이 자체적으로 남기는 익명 집계 통계(개인 식별 불가) - 날짜별로 탭 조회수/주요
  // 이벤트(가입/로그인/집관인증) 횟수만 더한다. 개인정보처리방침 7항에서 안내하는 바로 그 통계.
  analyticsPrefix: "analytics:",
  // 커리어 시뮬레이터 미니게임(선택 기능, 2026-11-16) - 유저당 세이브 1개, user: 레코드처럼 TTL 없이
  // 영구 보관한다. 은퇴한 세이브들의 랭킹(명예의전당 "커리어 레전드" 탭)은 leaderboard.js의 포인트
  // 랭킹과 같은 패턴(env.CACHE.list로 전수 스캔 -> 정렬 -> 캐시)으로 계산해 이 키에 캐싱한다.
  careerPrefix: "career:",
  // "career:" 접두사를 그대로 쓰면 아래 전수 스캔(env.CACHE.list({prefix: careerPrefix}))에 이
  // 캐시 키 자체가 같이 걸려서(값이 세이브가 아니라 랭킹 배열이라 careerStage 체크로 걸러지긴
  // 하지만) 혼란스러우니 아예 다른 접두사를 쓴다.
  careerLegendsCache: "careerlegends:cache",
  // 경기예측 탭(2026-12-19) 선수 평점용 FM식 능력치 DB - 사용자가 올린 선수능력치 PDF에서 한 번
  // 추출해 KV에 통째로 올려둔 이름->평점(0~100) 매핑(수만 명 규모라 워커 번들에 직접 넣지 않음).
  // 데이터 자체는 wrangler kv로 수동 업로드하며 코드 배포와 별개로 갱신 가능하다.
  playerAbilityDb: "playerability:db:v1",
};

export const POINTS_LOG_MAX_ENTRIES = 50;

// 설정 탭에서 종류별로 켜고 끌 수 있는 푸시 알림 타입 목록 - 각 크론(detectGoalsAndNotify.js 등)이
// 보내는 payload.type과 정확히 일치해야 한다. id만 쓰고 라벨/아이콘은 프론트(views/settings.js)가
// 따로 들고 있다(프론트는 이 서버 코드를 import할 수 없는 별도 정적 자산이라 중복 정의가 불가피함).
export const NOTIFICATION_TYPES = [
  { id: "goal" },
  { id: "concede" },
  { id: "var_cancel" },
  { id: "shootout" },
  { id: "penaltymiss" },
  { id: "kickoff_soon" },
  { id: "kickoff" },
  { id: "halftime" },
  { id: "fulltime" },
  { id: "yellowcard" },
  { id: "redcard" },
  { id: "lineup" },
  { id: "transfer" },
  { id: "breaking" },
];

// 게시판 목록에 남겨두는 최대 글 수 - 이 이상 오래된 글은 목록/상세 모두에서 자연히 사라진다
// (아카이브 개념 없는 최신 위주 게시판이라, 무한정 쌓아두지 않고 KV 저장량을 안전한 선에서 유지).
export const COMMUNITY_MAX_POSTS = 300;
export const COMMUNITY_TITLE_MAX_LENGTH = 80;
export const COMMUNITY_BODY_MAX_LENGTH = 3000;
export const COMMUNITY_COMMENT_MAX_LENGTH = 500;

export const DETAIL_CACHE_TTL_SECONDS = 300;
// 라이브 경기는 최신 상태를 보여줘야 해서 예전엔 아예 캐싱을 안 했는데, 그러다 보니 페이지를 여는
// 그 순간 라인업/통계/이벤트 조회 중 하나라도 레이트리밋 등으로 실패하면(재시도 없음) 그대로 빈 값이
// 나갔다 - 같은 경기를 몇 초 뒤 새로고침하면 되긴 하지만 사용자 입장에선 "데이터가 안 온다"로 보인다
// (2026-08-22 제보: 같은 라이브 경기를 7~9초 간격으로 다시 불러도 lineups가 0/2를 오갔음). 완전히
// 성공한 응답만 아주 짧게 캐싱해서, 다음 요청이 하필 레이트리밋에 걸린 순간이어도 방금 성공한
// 값을 대신 보여주게 한다(신선도는 이 정도 지연이면 체감상 문제 없음).
// 원래 15초로 뒀었는데 Cloudflare KV는 expirationTtl 최소값이 60초라 그동안 매번 "KV PUT failed:
// Invalid expiration_ttl of 15" 에러로 조용히 실패하고 있었다(2026-08-23 확인 - 이 캐시가 사실상
// 하루 종일 한 번도 안 걸렸다는 뜻). KV가 허용하는 최소값인 60으로 올려서 실제로 저장되게 한다.
export const LIVE_DETAIL_CACHE_TTL_SECONDS = 60;

export const REFRESH_INTERVALS_MS = {
  // 원래 20분이었는데 특별한 근거는 없었던 기본값이었다 - 속보 팝업(breakingNews.js) 추가 후
  // "체감 속도를 더 당겨달라"는 요청(2026-12-07)으로 5분으로 줄였다. RSS 폴링 횟수(하루 288회)나
  // 리그 분류용 LLM 호출 둘 다 이 정도로는 부담되는 수준이 아니라서 더 줄여도 되지만, 5분이면
  // 체감상 "거의 실시간"에 가까우면서도 각 RSS 소스에 너무 자주 요청하지 않는 선이다.
  news: 5 * 60 * 1000,
  transfers: 20 * 60 * 60 * 1000,
  // 전체 대상 팀(400여 개)을 너무 오래 걸리지 않게 한 바퀴 다 돌리기 위한 순환 주기.
  // 2026-07-20에 3분으로 당겼다가 다음날(07-21) 오후 1시경 일일 한도(7500)를 다 써버려 경기/골
  // 갱신까지 통째로 멈추는 사고가 남 -> 5분으로 원복. 이 작업은 refreshTransferMarket.js의 자체
  // 쿼터 서킷브레이커로도 한 번 더 보호된다(사용량이 높으면 이 틱 자체를 건너뜀).
  transferMarketTick: 5 * 60 * 1000,
};

// 집관인증(선택 기능): 킥오프 -30분 ~ +30분 사이에만 인증 가능.
// 인증하는 시점엔 경기가 막 시작하거나 시작 전이라 승패를 알 수 없으므로, 우선 참여 포인트(5점)만 주고
// 경기가 끝나면(resolveCheckinOutcomes) 승리(10점)/무승부(2점)/패배(-5점)로 최종 정산한다
// (2026-08-17 사용자 요청으로 무승부를 참여점수 유지(5점)에서 2점으로 낮춤).
export const CHECKIN_WINDOW_MINUTES_BEFORE = 30;
export const CHECKIN_WINDOW_MINUTES_AFTER = 30;
export const POINTS_CHECKIN_BASE = 5;
export const POINTS_CHECKIN_WIN = 10;
export const POINTS_CHECKIN_DRAW = 2;
export const POINTS_CHECKIN_LOSS = -5;
// 컵대회에서 정규시간+연장까지 무승부라 승부차기로 승부가 갈리면, 무승부 취급이 아니라 승부차기
// 결과로 정산한다 - 정규시간 승리(10점)보다는 낮게. 승부차기 패배(2점)는 이제 무승부(2점)와 같은
// 값이 됐는데, 승부차기까지 간 접전을 진 것과 그냥 무승부를 굳이 더 세분화할 필요는 없어 보여
// 일단 그대로 둔다(다르게 하고 싶으면 알려달라고 사용자에게 안내).
export const POINTS_CHECKIN_SHOOTOUT_WIN = 3;
export const POINTS_CHECKIN_SHOOTOUT_LOSS = 2;
// 승부예측: 스코어까지 정확히 맞히면 EXACT, 승/무/패 결과만 맞히면 RESULT, 틀리면 0점(기록은 남지만
// 포인트 변동은 없음 - 집관인증과 달리 참여만으로 주는 기본점수는 없다, 예측이 쉬워서 남발 방지).
export const POINTS_PREDICTION_EXACT = 15;
export const POINTS_PREDICTION_RESULT = 5;
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const LEADERBOARD_CACHE_TTL_SECONDS = 300;
export const LEADERBOARD_SIZE = 100;

// 커리어 시뮬레이터 - decisionCadence는 세이브에 저장해두는 값이라 여기선 "새 커리어 시작 시 기본값"
// 역할만 한다. 나중에 난이도(Intense/Express)를 추가하면 start 시점에 다른 값을 넣어주면 됨.
export const CAREER_DECISION_CADENCE_SEASONS = 2;
export const CAREER_LEGENDS_CACHE_TTL_SECONDS = 300;
export const CAREER_LEGENDS_SIZE = 50;

// 여기 적은 아이디(소문자)는 포인트와 상관없이 레벨 99 "나 개발자(Goat)"로 고정 표시된다(운영자 이스터에그).
export const GOAT_USERNAMES = ["bongmars"];

// 국가대표 친선경기(INTFRIENDLY, API-Football league=10)는 성인 남자 대표팀뿐 아니라 유소년(U15~U23)/
// 여자대표팀( ...W") 경기까지 다 섞어서 준다 - 팀 검색(refreshNationalTeams.js)과 AI 분석(routes/
// analysis.js, 2026-09-25 국가대표 친선경기 추가하면서 발견) 둘 다 이 필터가 필요해 공유한다.
export const YOUTH_OR_WOMEN_TEAM_NAME_PATTERN = /U1[5-9]|U2[0-3]| W$/;

// 국가대표 대회 코드 - 경기 수가 클럽 대회 대비 훨씬 적어서(국제 A매치 주간에만, 그것도 하루 몇 경기),
// notifyLineups.js가 구독자 유무와 무관하게 항상 라인업을 확인해도 API 부담이 작다(2026-09-26 사용자
// 요청 - "국가대표경기도 라인업 나오도록 해줘", 클럽 경기처럼 구독자 기준으로 걸렀더니 아무도 그 나라를
// 즐겨찾기 안 해서 라인업 발표 여부가 영영 확인이 안 되고 있었음).
export const NATIONAL_TEAM_COMPETITION_CODES = new Set(["INTFRIENDLY", "UNL", "CNL", "EC", "WC", "ACUP", "AG"]);

function monthDayNumber(date) {
  return (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

function parseMonthDay(md) {
  const [m, d] = md.split("-").map(Number);
  return m * 100 + d;
}

// 오늘이 그 리그의 이적 등록 기간(transferWindows) 안에 드는지. 정보가 없는 대회는 안전하게
// "항상 열림"으로 취급한다(누락돼서 영영 안 긁히는 것보다는 낫다). graceDays를 주면 "종료일 + 그
// 며칠"까지도 아직 열린 것으로 본다 - 실제 이적은 등록 마감일 이후에도 며칠씩 지나서야 공식
// 발표/전산 반영되는 경우가 있어서(2026-09-01 제보 - K리그 여름 창구가 08-25에 닫힌 뒤로
// refreshTransferMarket.js가 K리그를 로스터에서 아예 빼버려 그 이후 이적이 통째로 안 잡혔음),
// 마감일 당일부터 바로 조회를 끊어버리면 이런 뒷북 발표를 놓친다.
export function isInTransferWindow(comp, now = new Date(), graceDays = 0) {
  if (!comp.transferWindows?.length) return true;
  const probe = graceDays ? new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000) : now;
  const today = monthDayNumber(probe);
  return comp.transferWindows.some(({ start, end }) => {
    const s = parseMonthDay(start);
    const e = parseMonthDay(end);
    return s <= e ? today >= s && today <= e : today >= s || today <= e; // 혹시 연말연시를 걸치는 구간 대비
  });
}

// 이적시장 탭에는 "지금 이적시장"(여름 창구)만 보여달라는 요청 - transferWindows 배열은 항상
// [겨울, 여름] 순서로 정의해뒀으니(config.js 상단 주석 참고) 두 번째 항목만 검사한다. 정보가 없는
// 대회는 걸러내지 않고 통과시킨다(누락돼서 안 보이는 것보다 낫다).
export function isInSummerTransferWindow(comp, date) {
  const summer = comp.transferWindows?.[1];
  if (!summer) return true;
  const d = monthDayNumber(date);
  const s = parseMonthDay(summer.start);
  const e = parseMonthDay(summer.end);
  return s <= e ? d >= s && d <= e : d >= s || d <= e;
}

// 이적시장 탭은 사용자 요청으로 관심 리그만 좁혀서 보여준다: 유럽 5대리그 + K리그1~2. 원래는 K리그
// 3~4/네덜란드(에레디비지에)/사우디 1부/미국(MLS)도 포함했었는데, 순환 조회 로스터가 커질수록 팀당
// 5팀/5분 예산으로 한 바퀴 도는 데 더 오래 걸려서(약 250팀일 땐 4시간 가까이) "이적시장이 느리다"는
// 체감으로 이어졌다(2026-08-31) - 관심도가 낮은 리그를 아예 빼서 로스터 자체를 줄이는 쪽으로
// 정리했다(약 절반으로 줄어 한 바퀴 도는 시간도 그만큼 짧아짐, API 호출도 그만큼 아낌). 나머지
// 리그(포르투갈/챔피언십/브라질/일본/노르딕 등과 함께 이번에 빠진 것들)는 이적시장 탭 대상에서만
// 빠지고 경기/순위 탭에는 그대로 나온다.
const TRANSFER_MARKET_LEAGUE_CODES = ["PL", "PD", "BL1", "SA", "FL1", "KL1", "KL2"];

// 이적시장 탭에서 팀 목록을 뽑아올 대상 리그. 대륙컵/월드컵/컵대회(hasBracket)는 팀 구성이
// 시즌마다 바뀌고 그 팀들은 이미 자국 리그 쪽에서 커버되므로 제외하고, 친선경기(FRIENDLY)도 제외한다.
// onlyOpenWindow=true면 지금 이적 등록 기간이 아닌 리그도 걸러낸다 - 어차피 등록 기간이 아니면 새 이적이
// 안 생기니, 그런 리그까지 매번 순환 조회하는 건 낭비다(크론에서 크롤링 대상을 추릴 때 사용).
// 마감일 이후에도 뒷북 발표를 잡을 수 있도록 2주 유예를 준다(위 isInTransferWindow 주석 참고).
const TRANSFER_WINDOW_GRACE_DAYS = 14;
export function transferMarketCompetitions({ onlyOpenWindow = false } = {}) {
  return COMPETITIONS.filter(
    (c) =>
      !c.hasBracket &&
      c.code !== "FRIENDLY" &&
      TRANSFER_MARKET_LEAGUE_CODES.includes(c.code) &&
      (!onlyOpenWindow || isInTransferWindow(c, new Date(), TRANSFER_WINDOW_GRACE_DAYS))
  );
}
