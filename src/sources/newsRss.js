import { XMLParser } from "fast-xml-parser";
import { fetchKleagueClubNews } from "./kleagueClubNews.js";

const parser = new XMLParser({ ignoreAttributes: false });

// 해외 소식은 BBC(영문), 국내는 이적/영입 보도가 빠른 스포츠동아 + 포털(네이버 등)에도 함께 실리는
// 스포츠경향 축구 섹션을 같이 쓴다. 사용자 다수가 국내(한국어) 독자라 국내 영입 기사가 뉴스 탭에
// 바로 보이는 게 중요하다.
//
// 더쿠/에펨코리아/다모앙 커뮤니티 루머 게시판을 뉴스에 반영해달라는 요청(2026-12-06)이 있었으나,
// 세 사이트 모두 robots.txt에서 ClaudeBot/anthropic-ai를 이름으로 지목해 전면 차단하고 있어
// 자동 스크래핑은 만들지 않기로 했다(출처 없는 루머 위주라 내용 신뢰도 면에서도 적합하지 않음).
// 대신 축구 전문 매체 풋볼리스트(자체 도메인 RSS, robots.txt 제약 없음, K리그/해외축구 이적 기사를
// 빠르게 다룸)를 추가해서 같은 니즈(빠른 이적/영입 소식)를 정당한 경로로 보강한다.
export const NEWS_FEEDS = [
  { source: "bbc", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  // https(TLS)가 아니라 http로만 응답하는 피드라 그대로 http로 요청한다.
  { source: "donga", url: "http://rss.donga.com/sportsdonga/soccer.xml" },
  { source: "khan", url: "https://sports.khan.co.kr/rss/soccer" },
  { source: "footballist", url: "https://www.footballist.co.kr/rss/allArticle.xml" },
  // 윈도우가 닫혀있어도 이적 루머가 실제로 계속 보도되고 있다는 제보(2026-12-07, "이적시장 안열려도
  // 지금 루머들 막 나오고있어") - 베스트일레븐은 순수 축구 전문지라 전부 관련 있고, 이적 관심설/
  // 영입 추진 기사를 특히 자주 다룬다(robots.txt 제약 없음, 확인됨).
  { source: "besteleven", url: "https://www.besteleven.com/rss/allArticle.xml" },
  // 사용자가 직접 제안한 소스(2026-12-07, "sports-g.com 여기는?") - 피드 채널명은 "스포츠니어스",
  // K리그 선수/감독 인터뷰 위주의 축구 전문 매체. robots.txt 제약 없고 정치/도박 등 무관한 콘텐츠도
  // 없음을 확인함(footballist/besteleven과 같은 CMS로 보임).
  { source: "sportsnous", url: "https://www.sports-g.com/rss/allArticle.xml" },
  // "기자들이 운영하는 곳" 서칭 요청(2026-12-07)으로 찾음 - 인터풋볼은 이름과 달리 "전체기사"
  // 피드에 야구/테니스/연예 기사도 섞여 온다(확인됨) - 그래서 다른 소스와 달리 newsTopicFilter.js로
  // 한 번 더 걸러낸다(refreshNews.js 참고). 축구 콘텐츠 자체(해외축구+K리그)는 양도 많고 빠르다.
  { source: "interfootball", url: "https://www.interfootball.co.kr/rss/allArticle.xml" },
];

export async function fetchNewsFeed(feedUrl) {
  const res = await fetch(feedUrl);
  if (!res.ok) {
    throw new Error(`RSS fetch failed (${feedUrl}): ${res.status}`);
  }
  const xml = await res.text();
  const parsed = parser.parse(xml);
  const items = parsed?.rss?.channel?.item || [];
  return Array.isArray(items) ? items : [items];
}

// 피드 하나가 죽어도(개편/일시 장애 등) 나머지 소스는 정상적으로 뉴스를 보여줘야 하므로
// 소스별로 개별 try/catch 후 성공한 것만 모은다. kleague(구단소식)는 RSS가 아니라 HTML 게시판
// 스크래핑이라 별도 모듈(kleagueClubNews.js)이지만, 같은 {item, source} 모양으로 맞춰서 여기서
// 그냥 합친다 - 호출부(refreshNews.js)는 소스가 RSS인지 스크래핑인지 몰라도 된다.
export async function fetchAllNewsFeeds() {
  const [rssResults, kleagueItems] = await Promise.all([
    Promise.all(
      NEWS_FEEDS.map(async ({ source, url }) => {
        try {
          const items = await fetchNewsFeed(url);
          return items.map((item) => ({ item, source }));
        } catch (err) {
          console.error(`news feed fetch failed (${source}):`, err);
          return [];
        }
      })
    ),
    fetchKleagueClubNews().catch((err) => {
      console.error("news feed fetch failed (kleague):", err);
      return [];
    }),
  ]);
  return [...rssResults.flat(), ...kleagueItems];
}
