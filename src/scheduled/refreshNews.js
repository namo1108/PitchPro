import { fetchAllNewsFeeds } from "../sources/newsRss.js";
import { normalizeNewsItem } from "../adapters/newsAdapter.js";
import { getJSON, putJSON } from "../lib/kv.js";
import { KV_KEYS, findCompetition } from "../lib/config.js";
import { buildNewsClassifier, leagueCodeOptions } from "../lib/newsClassifier.js";
import { classifyNewsWithLlm } from "../lib/newsLlmClassifier.js";
import { summarizeBreakingNewsWithLlm } from "../lib/newsBreakingSummary.js";
import { filterFootballTopicWithLlm } from "../lib/newsTopicFilter.js";
import { filterImportantOfficialNewsWithLlm } from "../lib/newsOfficialImportance.js";
import { fetchArticleImages } from "../lib/newsImageFetch.js";
import { clusterDuplicateStoriesWithLlm } from "../lib/newsDuplicateCluster.js";
import { broadcastPush } from "../lib/subscriptions.js";

// BBC 피드 자체가 같은 기사를 카테고리 중복 등의 이유로 두 번씩 내려줄 때가 있어(link 기준 실제 확인됨),
// 링크 기준으로 한 번만 남긴다 - 안 그러면 목록에 똑같은 카드가 겹쳐 보인다.
function dedupeByLink(items) {
  const seen = new Set();
  return items.filter((n) => {
    if (seen.has(n.link)) return false;
    seen.add(n.link);
    return true;
  });
}

// 풋볼리스트는 시상식/행사 같은 현장 소식을 "[포토] 선수명, ~~ 기념"처럼 사진 한 장+한두 줄 캡션
// 기사를 행사 하나당 수십 개씩 연달아 낸다(2026-12-07, 'K리그 대상 시상식' 당일 19개) - 링크가
// 전부 달라 dedupeByLink로는 안 걸러지는데, 전체 40개 노출 한도를 이 캡션들이 거의 다 차지해버려서
// 정작 있던 이적 기사 등 다른 소식이 전부 밀려나는 제보("이적시장 뉴스도 추가해줘... 안나오는데")로
// 발견했다. 캡션 자체를 없애지 않고(행사가 있었다는 정보는 유지) 최신 몇 개만 남기고 나머지를
// 쳐내서, 한 이벤트가 전체 피드를 독차지하지 못하게 한다.
const PHOTO_CAPTION_TITLE = /^\[포토\]/;
const MAX_PHOTO_CAPTION_ITEMS = 3;
function capPhotoCaptions(items) {
  let kept = 0;
  return items.filter((n) => {
    if (!PHOTO_CAPTION_TITLE.test(n.title)) return true;
    if (kept >= MAX_PHOTO_CAPTION_ITEMS) return false;
    kept++;
    return true;
  });
}

// 경기결과 배너와 별개로 "이적시장" 묶음을 띠로 보여달라는 요청(2026-12-07) - 이적시장 탭(KV_KEYS.
// transferMarket)은 실제 이적 윈도우가 열렸을 때만 API-Football이 갱신해주는 정형 데이터라 윈도우가
// 닫힌 지금(동계 윈도우는 2027-01-01 개장) 몇 달째 그대로 멈춰있어 "최신"이라 부르기 어렵다 - 대신
// 어차피 연중 계속 들어오는 이 RSS 기사 풀에서 제목에 이적 관련 키워드가 있는 기사만 따로 표시해둔다.
//
// "이적시장 안 열려도 지금 루머들 막 나오고있어 그거 기반으로 해줘"(2026-12-07) - 확정된 영입/방출
// 표현뿐 아니라 "~노리는", "눈독", "타진"처럼 아직 성사 전인 루머성 기사도 잡아야 해서 추가했다.
// "관심"/"유력"/"링크"/"베팅"은 일부러 뺐다 - "우승 유력", "감독상 유력 후보"처럼 이적과 무관한
// 기사에도 흔히 쓰여서 오분류가 너무 잦고, "베팅"은 도박성 콘텐츠로 오해살 표현이라 제외했다.
const TRANSFER_NEWS_TITLE = /이적|영입|방출|임대|재계약|자유계약|오피셜|사인|이적설|노리는|노린다|눈독|군침|타진|접촉|거론/;
// 제목만 보면("강준혁, 이정효 품으로 향한다"처럼 "영입"/"이적" 등 키워드 없이 비유적으로 쓰는 국내
// 매체 제목이 꽤 많음) 이적 기사인지 못 알아채는 경우가 있어("단독 이적 기사가 이적시장 배너/속보에
// 안 뜬다" 제보, 2026-12-14) - 본문 요약(description)엔 거의 항상 "영입한다"처럼 명확한 키워드가
// 있으니 같이 검사한다.
function isTransferNews(title, description = "") {
  return TRANSFER_NEWS_TITLE.test(`${title} ${description}`);
}

// "브레이킹뉴스/단독처럼 엄청엄청 중요한 건 팝업으로 띄워달라"는 요청(2026-12-07) - 국내 스포츠
// 매체들이 관례적으로 제목 맨 앞에 붙이는 "[속보]"/"[단독]" 태그를 기본 신호로 쓴다. 본문 중간에
// "단독"이 들어간 일반 기사까지 잡으면("A매치를 단독으로 치렀다" 등) 오탐이 너무 많아지니 제목 맨
// 앞 태그만 본다 - transfer 키워드 때 겪은 것과 같은 이유로 보수적으로 간다. [속보]/[단독]은 그
// 자체로 확정이라 더 판단할 필요가 없다.
const BREAKING_NEWS_TAG = /^\[(속보|단독)\]/;
function isDefiniteBreakingNews(title) {
  return BREAKING_NEWS_TAG.test(title);
}
// "[오피셜]" 태그는 이적 성사부터 시상식 포토 캡션까지 뭐든 다 붙는 흔한 태그라, 혼자선 속보로
// 못 보고 일단 "후보"로만 잡는다 - 실제로 중요한지는 newsOfficialImportance.js의 LLM 판단에
// 맡긴다("판단해서 진짜 중요한거 같은 오피셜(감독/영입/징계/계약해지/승격/강등/PO)만" 요청,
// 2026-12-09 - 예전엔 판결/징계 같은 무거운 키워드 정규식만 통과시켰었음).
const BREAKING_OFFICIAL_PREFIX = /^\[오피셜\]/;
// kleague(구단소식)는 제목에 "[오피셜]"이 안 붙고 "[팀명]" 형식이지만, 그 자체가 구단의 공식
// 발표라서 소스만 보고 바로 후보로 쳐준다 - 중요도 판단은 기존과 똑같이 LLM에 맡긴다.
function isOfficialCandidate(title, source) {
  return BREAKING_OFFICIAL_PREFIX.test(title) || source === "kleague";
}

// "하단 배너 이적시장이랑 팝업은 작동을 안하는거 같은데"(2026-12-07) 제보로 확인한 문제: 속보 판정을
// "최근 40개로 자른 뒤"에만 했더니, K리그 시상식처럼 한 이벤트가 몇 시간째 쏟아지는 날엔 몇 시간 전
// 뜬 진짜 속보(맨시티 판결문 공개 기사)가 40개 밖으로 밀려나면서 속보 자체가 통째로 사라졌다. 이제
// 소스별 최신 ~50개(= 이번에 받아온 전체)에서 먼저 속보를 찾고, 찾은 걸 KV_KEYS.breakingNews에
// 누적 보관해서 "최근 40개" 표시 풀에서 완전히 밀려난 뒤에도(최대 24시간) 계속 팝업 대상에 남게
// 한다.
const BREAKING_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_STORED_BREAKING_ITEMS = 20;

async function updateBreakingNewsStore(env, freshItems) {
  const prev = (await getJSON(env, KV_KEYS.breakingNews))?.items || [];
  const byLink = new Map(prev.map((n) => [n.link, n]));
  for (const n of freshItems) {
    // broadcasted는 "이미 전체 발송했는지" 표시라 여기서 덮어쓰면 안 된다 - 소스 피드에 이 기사가
    // 몇 사이클째 계속 보이는 동안(흔함, besteleven 등은 같은 기사가 한동안 latest 목록에 남아있다)
    // 매번 "아직 안 보냄"으로 되돌아가서 똑같은 속보가 몇 분마다 반복 발송될 뻔했다.
    const existing = byLink.get(n.link);
    byLink.set(n.link, { ...n, broadcasted: existing?.broadcasted || false });
  }

  // 처음 감지됐을 때 LLM 요약 호출이 실패하면 summary가 null로 박히는데, 소스 피드가 다른 기사로
  // 금방 채워져서(K리그 시상식 사례처럼) 그 기사가 freshItems에 다시는 안 걸릴 수 있다 - 그러면
  // 24시간 보관 기간 내내 요약 없이 원제목만 뜬다("summary: null" 영구 고착, 2026-12-07 발견).
  // 매 새로고침마다 아직 요약 없는 보관 항목들을 다시 한번 시도해서 이걸 메운다.
  const needsSummary = [...byLink.values()].filter((n) => n.isBreakingNews && !n.breakingSummary);
  if (needsSummary.length) {
    const retried = await summarizeBreakingNewsWithLlm(env, needsSummary).catch(() => null);
    needsSummary.forEach((n, i) => {
      const summary = retried?.[i];
      if (summary) byLink.set(n.link, { ...byLink.get(n.link), breakingSummary: summary });
    });
  }

  // "오피셜이 한번 나갔으면 또 나가지 말아줘... 같은 오피셜이 두세번씩 온다"(2027-01-01 제보) -
  // clusterDuplicateStoriesWithLlm(위 refreshNews 본문)은 "이번 사이클에 한꺼번에 들어온" 후보끼리만
  // 비교하는데, 같은 사건을 매체마다 몇 시간~하루 간격으로 따로 보도하면(예: 오피셜 발표 직후 한
  // 매체, 몇 시간 뒤 다른 매체가 링크만 다르게 같은 사건을 또 보도) 같은 사이클 배치에 같이 걸릴
  // 확률이 낮아서 이 1차 클러스터링을 그냥 통과해버린다 - 링크가 다르니 broadcasted 플래그도 못
  // 따라잡는다. 이미 발송된(broadcasted:true) 보관 항목과 이번에 새로 들어온 미발송 항목을 한 번 더
  // LLM으로 비교해서, 같은 사건으로 묶이면 새 항목도 "이미 보낸 것"으로 표시해 재발송을 막는다.
  const now = Date.now();
  const alreadyBroadcast = [...byLink.values()].filter(
    (n) => n.broadcasted && now - new Date(n.pubDate || 0).getTime() < BREAKING_RETENTION_MS
  );
  const notYetBroadcast = [...byLink.values()].filter((n) => !n.broadcasted);
  if (alreadyBroadcast.length && notYetBroadcast.length) {
    const combined = [...alreadyBroadcast, ...notYetBroadcast];
    const groups = await clusterDuplicateStoriesWithLlm(env, combined).catch(() => null);
    if (groups) {
      for (const group of groups) {
        const hasAlreadyBroadcast = group.some((i) => i < alreadyBroadcast.length);
        if (!hasAlreadyBroadcast) continue;
        for (const i of group) {
          if (i >= alreadyBroadcast.length) {
            const dupLink = combined[i].link;
            byLink.set(dupLink, { ...byLink.get(dupLink), broadcasted: true });
          }
        }
      }
    }
  }

  const merged = [...byLink.values()]
    .filter((n) => now - new Date(n.pubDate || 0).getTime() < BREAKING_RETENTION_MS)
    .sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0))
    .slice(0, MAX_STORED_BREAKING_ITEMS);

  // 전체 발송 전인 것만 모으고, 저장 전에 바로 broadcasted:true로 바꿔서 persist한다 - 발송 자체는
  // 호출부(refreshNews)가 이 목록을 들고 비동기로 하지만, 상태는 먼저 "보냈음"으로 확정해둬야
  // 다음 새로고침 사이클과 겹쳐도 중복 발송이 안 생긴다.
  const toBroadcast = merged.filter((n) => !n.broadcasted);
  const toBroadcastLinks = new Set(toBroadcast.map((n) => n.link));
  const finalItems = merged.map((n) => (toBroadcastLinks.has(n.link) ? { ...n, broadcasted: true } : n));

  await putJSON(env, KV_KEYS.breakingNews, { items: finalItems });
  return { items: finalItems, newlyDetected: toBroadcast };
}

// 매 사이클마다 "이번에 받아온 것"으로 news:v1을 통째로 덮어쓰면, RSS 피드 자체가 보여주는
// "최신 N개" 창에서 한 기사가 밀려나는 순간 영원히 사라진다(속보처럼 KV에 따로 누적 보관하지
// 않는 한) - "뉴스가 누적이 안되고 하루 지나면 사라지는 것 같다" 제보(2026-12-08)로 발견. 속보
// 보관(updateBreakingNewsStore)과 같은 방식으로, 이번 사이클에서 분류까지 끝난 새 기사를 이전
// 저장분과 link 기준으로 합쳐 누적하고, pubDate 기준 보관기간을 넘었거나 개수 상한을 넘는 것만
// 쳐낸다.
const NEWS_RETENTION_MS = 3 * 24 * 60 * 60 * 1000; // 3일
const MAX_STORED_NEWS_ITEMS = 300;
// kleague(구단소식)는 하루 10~20건 수준으로 느리게 올라와서, 분 단위로 쏟아지는 나머지 7개
// 소스와 날짜 하나로 섞어 전체 300개 상한을 나눠 쓰면 몇 시간만 지나도 전부 밀려난다(실측
// 확인 - 배포 직후 첫 사이클부터 12개가 전부 사라짐, 2026-12-30). 소스를 나눠 각자 상한을 두고
// 합친다 - 3일 보관 기준으로 넉넉하게 60개.
const MAX_STORED_KLEAGUE_ITEMS = 60;

async function accumulateNewsStore(freshItems, prevItems) {
  const byLink = new Map(prevItems.map((n) => [n.link, n]));
  // 다시 보인 기사는 최신 분류 결과로 덮어쓴다(리그/속보/이적 판정이 바뀔 수 있어서).
  for (const n of freshItems) byLink.set(n.link, n);

  const now = Date.now();
  const sortByDate = (a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0);
  const withinRetention = [...byLink.values()].filter((n) => now - new Date(n.pubDate || 0).getTime() < NEWS_RETENTION_MS);
  const kleagueItems = withinRetention.filter((n) => n.source === "kleague").sort(sortByDate).slice(0, MAX_STORED_KLEAGUE_ITEMS);
  const restItems = withinRetention
    .filter((n) => n.source !== "kleague")
    .sort(sortByDate)
    .slice(0, MAX_STORED_NEWS_ITEMS);
  return [...kleagueItems, ...restItems].sort(sortByDate);
}

// bbc/donga는 RSS 자체에 이미지 필드가 있지만(newsAdapter.js), 나머지 5개 국내 매체는 RSS에
// 이미지가 전혀 없어서(실측 확인) 썸네일이 안 뜬다("뉴스 기사들 사진도 나오게 해줘" 요청,
// 2026-12-09) - 이 소스들만 기사 원문에서 og:image를 긁어온다(newsImageFetch.js 참고).
const IMAGELESS_SOURCES = new Set(["interfootball", "footballist", "besteleven", "khan", "sportsnous"]);
// 한 사이클에 너무 많은 기사 페이지를 한꺼번에 긁으면(배포 직후 캐시가 비어있는 경우 등) 갱신
// 자체가 느려질 수 있어 상한을 둔다 - 이미 긁은 기사는 누적 저장소에 이미지가 남아있어 다음부터는
// 다시 안 긁으니, 평소엔 새로 들어온 몇 개만 걸린다.
const MAX_IMAGE_FETCHES_PER_CYCLE = 30;

export async function refreshNews(env) {
  const [raw, classify, prevNewsBlob] = await Promise.all([fetchAllNewsFeeds(), buildNewsClassifier(env), getJSON(env, KV_KEYS.news)]);
  const prevNewsItems = prevNewsBlob?.items || [];
  const prevImageByLink = new Map(prevNewsItems.filter((n) => n.image).map((n) => [n.link, n.image]));
  let allNormalized = raw.map(normalizeNewsItem).filter((n) => n.title && n.link);

  // 인터풋볼만 축구 아닌 기사(야구/테니스/연예 등)가 섞여 온다고 확인돼서(newsTopicFilter.js 설명
  // 참고) 그 소스만 추려 LLM에게 물어본다 - 원래는 null(판단 불가/호출 실패)을 통과시켰는데, "축구
  // 아니면 다 걸러내 지금 너무 많은거 같은데"(2026-12-27, 연예 뉴스 "[단독] 이종원..."/"신민아
  // 기부"/"가비 임신" 등이 기타 리그로 잘못 분류돼 쌓인 걸 보고 제보 - 정작 그 기사들은 이미 원본
  // RSS 창에서 빠져나가 어느 피드였는지 재현은 안 됐지만, 사용자가 명시적으로 "엄격하게" 걸러달라고
  // 요청) - 이제 null도 통과시키지 않고 명시적으로 true로 판정된 것만 남긴다(기준을 반대로 뒤집음 -
  // 속보 경로(newsOfficialImportance 등)와 같은 방향). 전체 소스가 아니라 인터풋볼만 검사 대상으로
  // 유지하는 이유는 나머지 5개 소스는 실측으로 축구 전용임을 이미 확인했고(sportsnous/footballist/
  // besteleven은 같은 CMS, bbc/donga/khan은 축구 섹션 전용 RSS), 전체를 다 검사하면 기사 수가
  // 많아져 LLM 응답이 잘려 끝부분 기사가 전부 null(=드랍)로 밀릴 위험이 있다.
  const offTopicCandidates = allNormalized.filter((n) => n.source === "interfootball");
  const topicFlags = await filterFootballTopicWithLlm(env, offTopicCandidates).catch(() => null);
  if (topicFlags) {
    const dropLinks = new Set();
    offTopicCandidates.forEach((n, i) => {
      if (topicFlags[i] !== true) dropLinks.add(n.link);
    });
    allNormalized = allNormalized.filter((n) => !dropLinks.has(n.link));
  }

  // 여러 매체가 같은 사건(감독 경질, 이적 등)을 1~2시간 안에 거의 같은 제목으로 동시 보도하면
  // (newsDuplicateCluster.js 설명 참고, 2026-12-08 - "정정용 감독" 기사 5개가 하단 배너를 전부
  // 차지해서 "차두리 감독" 등 다른 소식이 안 보이던 제보) 가장 최신 기사 하나만 남기고 나머지는
  // 뺀다 - 이적/오피셜 쪽에서만 반복되는 문제라 이 쪽 후보만 추린다.
  const transferCandidates = allNormalized.filter((n) => isTransferNews(n.title, n.description));
  const duplicateGroups = await clusterDuplicateStoriesWithLlm(env, transferCandidates).catch(() => null);
  if (duplicateGroups) {
    const dropLinks = new Set();
    for (const group of duplicateGroups) {
      if (group.length < 2) continue;
      const groupItems = group.map((i) => transferCandidates[i]);
      const keep = groupItems.reduce((a, b) => (new Date(b.pubDate || 0) > new Date(a.pubDate || 0) ? b : a));
      for (const item of groupItems) {
        if (item.link !== keep.link) dropLinks.add(item.link);
      }
    }
    if (dropLinks.size) allNormalized = allNormalized.filter((n) => !dropLinks.has(n.link));
  }

  // 속보/단독(또는 "진짜 중요한" 오피셜) 기사만 따로 추려서, 영어 원문이거나 건조한 제목이라도
  // 한국어 2~3문장 요약(번역 겸)을 붙여둔다 - "판결문내용 영문 같은거는 한글로 번역해서... 보기
  // 편하게" 요청(2026-12-07). 평소엔 하루 몇 건 안 되니 매 새로고침마다 호출해도 부담이 적다. 위
  // 설명대로 "최근 40개"가 아니라 이번에 받아온 전체에서 찾는다.
  const breakingCandidatesRaw = allNormalized.filter((n) => isDefiniteBreakingNews(n.title) || isOfficialCandidate(n.title, n.source));
  // "축구랑 관계없는 건 속보로 내보내지 말아줘"(2026-12-08, interfootball 소스의 연예 기사
  // "[단독] '라이어' 장인섭..."이 [단독] 태그만 보고 속보로 잘못 떠서 전체 발송까지 나간 사례로
  // 발견) - 위의 일반 40개 풀 필터는 interfootball 소스 전체(~50개)를 한 번에 배치 호출해서 실패하면
  // 그 사이클은 통째로 안 걸러지는데, 속보는 전체 사용자에게 실제 푸시가 나가는 만큼 더 확실히
  // 막아야 해서 실제로 속보 태그가 붙은 후보만 다시 한번(소스 무관하게) 확인한다.
  //
  // filterFootballTopicWithLlm 자체는 "판단불가(null)=통과"가 기본값이다(뉴스 목록 노출용으로
  // 설계된 함수라, 멀쩡한 축구 기사가 가끔 사라지는 것보다 엉뚱한 기사 하나 섞이는 게 낫다는
  // 전제) - 근데 그 기본값을 속보 전체발송 경로에도 그대로 썼더니, LLM 호출이 실패하거나(null)
  // 일부 항목 판단이 빠졌을 때(역시 null) 축구와 전혀 무관한 기사까지 "통과"로 새서 그대로
  // 전체 사용자에게 푸시됐다("[단독] 김도현, '피라밋' 합류..." 같은 드라마 캐스팅 기사가 축구
  // 속보로 발송된 사례, 2026-12-14 제보로 발견 - 바로 그 재발 방지용 안전장치가 뚫린 것).
  // 속보 경로는 newsOfficialImportance.js의 [오피셜] 중요도 판단과 같은 방향(판단 실패=이번엔
  // 보류, 다음 사이클에 재시도)으로 반대로 뒤집는다 - 명시적으로 true인 것만 통과시킨다.
  const breakingTopicFlags = await filterFootballTopicWithLlm(env, breakingCandidatesRaw).catch(() => null);
  const topicFilteredCandidates = breakingCandidatesRaw.filter((n, i) => breakingTopicFlags?.[i] === true);

  // [오피셜] 후보만 "진짜 중요한지" LLM 판단을 거친다 - [속보]/[단독]은 이미 확정이라 그대로 둔다.
  // 판단 실패/불가(null)는 "중요하지 않음"으로 처리해 이번 사이클엔 푸시를 보류한다(newsOfficialImportance.js
  // 설명 참고) - 같은 기사가 다음 사이클에 다시 판정받을 기회가 있다.
  const officialOnly = topicFilteredCandidates.filter((n) => !isDefiniteBreakingNews(n.title));
  const importanceFlags = await filterImportantOfficialNewsWithLlm(env, officialOnly).catch(() => null);
  const importantOfficialLinks = new Set(
    officialOnly.filter((n, i) => importanceFlags?.[i] === true).map((n) => n.link)
  );
  const breakingCandidates = topicFilteredCandidates.filter(
    (n) => isDefiniteBreakingNews(n.title) || importantOfficialLinks.has(n.link)
  );

  const breakingSummaries = await summarizeBreakingNewsWithLlm(env, breakingCandidates).catch(() => null);
  const breakingWithSummary = breakingCandidates.map((n, i) => ({
    ...n,
    isBreakingNews: true,
    breakingSummary: breakingSummaries?.[i] || null,
  }));
  const { items: persistedBreaking, newlyDetected } = await updateBreakingNewsStore(env, breakingWithSummary);
  const summaryByLink = new Map(breakingWithSummary.map((n) => [n.link, n.breakingSummary]));
  // 아래 news.map()의 "isBreakingNews" 배지도 이 최종 확정 목록(링크 기준)과 똑같이 맞춰야 한다 -
  // isOfficialCandidate(title)만으로 다시 판단하면 LLM이 "중요하지 않음"으로 거른 오피셜까지
  // 다시 배지가 붙어버린다.
  const finalBreakingLinks = new Set(breakingWithSummary.map((n) => n.link));

  // "중요한 소식은 이제부터 전체 사용자에게 강제로 쏴달라"는 요청(2026-12-07) - 매 새로고침마다
  // 재처리되는 전체 목록이 아니라 이번에 새로 처음 감지된 것만 보낸다(newlyDetected 참고). 한 건
  // 실패해도 나머지 속보 처리/뉴스 갱신 자체는 계속돼야 하니 개별로 try/catch한다. 설정 탭에서
  // "속보/단독" 알림을 꺼둔 사용자에게는 broadcastPush가 알아서 안 보낸다.
  for (const item of newlyDetected) {
    try {
      await broadcastPush(env, {
        type: "breaking",
        title: "🚨 속보",
        body: item.breakingSummary || item.title,
        link: item.link,
      });
    } catch (err) {
      console.error("auto breaking news broadcast failed:", err);
    }
  }

  // kleague(구단소식)는 하루 몇 건 안 올라오는 게시판이라 날짜가 금방 "어제/그제"가 돼버리는데,
  // 그 상태로 다른 7개 소스(분 단위로 계속 쏟아지는 RSS)와 섞어서 최신순 40개를 자르면 실제로는
  // 거의 항상 40위 밖으로 밀려나 영원히 노출 풀에 못 들어간다(이번에 실측 확인 - 배포 직후 첫
  // 사이클에도 이미 전부 밀림). 그래서 kleague만 이 40개 상한에서 빼고 항상 전부 포함시킨다 -
  // 물량이 페이지당 12개로 작아서 분류/이미지수집 비용 부담도 거의 없다.
  const kleagueAlways = allNormalized.filter((n) => n.source === "kleague");
  const restSorted = allNormalized
    .filter((n) => n.source !== "kleague")
    .sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0))
    .slice(0, 40);
  const deduped = capPhotoCaptions(
    dedupeByLink([...kleagueAlways, ...restSorted]).sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0))
  );

  // 이미지가 없는 소스의 새 기사만 골라 원문에서 og:image를 긁어온다 - 누적 저장소(prevImageByLink)에
  // 이미 있는 기사는 다시 안 긁는다.
  const needsImageFetch = deduped
    .filter((n) => !n.image && IMAGELESS_SOURCES.has(n.source) && !prevImageByLink.has(n.link))
    .slice(0, MAX_IMAGE_FETCHES_PER_CYCLE);
  const fetchedImageByLink = needsImageFetch.length ? await fetchArticleImages(needsImageFetch) : new Map();

  // LLM으로 한 번에 분류를 시도한다(2026-11-28 - 키워드 매칭보다 축약어/암시적 표현을 훨씬 잘
  // 잡는다). llmCodes가 null이면 호출 자체가 실패한 것(이때만 키워드 분류로 대체) - llmCodes가
  // 배열이면 호출은 성공했고 각 기사별 null은 "이 목록 어디에도 안 속한다"는 LLM의 명시적 판단이다.
  // 예전엔 이 명시적 null도 무조건 키워드 분류(classify())로 다시 검사했는데, 그 키워드 매칭은
  // 본문에 등장하는 아무 클럽명이나 걸리면 매칭되는 구조라(글의 주인공이 아니라 그냥 같이 언급된
  // 클럽이어도 매칭됨) 베식타스 기사에 유벤투스(Vlahović 비교 등)가 같이 언급되면 LLM이 이미 null로
  // 올바르게 판단했어도 이 2차 검사가 "세리에A"로 다시 덮어써버렸다 - "터키나 브라질은 기타로
  // 빼줘"(2026-12-09) 요청에도 똑같은 기사가 계속 세리에A로 남아있던 진짜 원인이 이것이었다. 이제
  // LLM 호출이 성공했으면 그 판단(null 포함)을 그대로 믿고, 호출이 완전히 실패했을 때만 키워드
  // 분류로 대체한다.
  const llmCodes = await classifyNewsWithLlm(env, deduped).catch(() => null);
  const labelByCode = Object.fromEntries(leagueCodeOptions().map((o) => [o.code, o.label]));

  // 리그 엠블럼(2026-11-29 요청 - "각 리그에 맞는 엠블럼 넣어서 구분") - config.js COMPETITIONS에
  // 이미 있는 실제 엠블럼 URL을 코드로 바로 찾아 붙인다(새로 만든 이미지 아님).
  const news = deduped.map((n, i) => {
    let classified;
    if (llmCodes) {
      const llmCode = llmCodes[i];
      classified = llmCode && labelByCode[llmCode] ? { leagueCode: llmCode, leagueLabel: labelByCode[llmCode] } : null;
    } else {
      classified = classify(`${n.title} ${n.description}`);
    }
    // 챔스/유로파/유로파컨퍼런스/5대리그/K리그 등 추적 대회 어디에도 안 속하는 기사(터키/브라질 등)를
    // 억지로 비슷한 메이저 코드에 끼워맞추지 말고 전용 코드 없는 기타 리그/국가 뉴스는 전부 이 공통
    // 버킷으로 모은다("터키나, 브라질은 기타로 빼줘" 요청, 2026-12-09).
    classified = classified || { leagueCode: "OTHER", leagueLabel: "기타" };
    const leagueEmblem = classified.leagueCode !== "OTHER" ? findCompetition(classified.leagueCode)?.emblem || null : null;
    const breaking = finalBreakingLinks.has(n.link);
    const image = n.image || prevImageByLink.get(n.link) || fetchedImageByLink.get(n.link) || null;
    return {
      ...n,
      ...classified,
      image,
      leagueEmblem,
      isTransferNews: isTransferNews(n.title, n.description),
      isBreakingNews: breaking,
      breakingSummary: breaking ? summaryByLink.get(n.link) || null : null,
    };
  });

  if (news.length > 0) {
    const accumulatedNews = await accumulateNewsStore(news, prevNewsItems);
    await putJSON(env, KV_KEYS.news, { items: accumulatedNews, breakingItems: persistedBreaking, lastUpdated: new Date().toISOString() });
  }
}
