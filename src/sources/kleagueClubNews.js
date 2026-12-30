// K리그 공식 사이트(kleague.com)의 "구단소식" 게시판 - 각 구단이 직접 올리는 영입/방출/감사/행사
// 공지를 리그가 한곳에 모아둔다. 기존 7개 언론사 RSS가 전부 놓치는 공식 영입 발표가 여기 꽤 있다
// (2026-12-30, "화성FC 김결 오피셜도 있는데 이거는 안나와?" 제보 조사 중 발견 - 그 건 자체는 구단
// SNS 전용이라 여기에도 없었지만, 같은 조사에서 "강원FC 장부성 영입"/"서울이랜드 김주성 영입"/
// "전남드래곤즈 에메르손 영입" 등 여러 K리그1/2 공식 영입 발표가 언론사 RSS에도 이 게시판에만
// 있는 걸 확인했다). RSS가 아니라 HTML 게시판이라 직접 긁는다 - 공식 API나 RSS 엔드포인트는 없음을
// 확인함(getNewsList.do/news.do/getBoardList.do 전부 404).
//
// getScheduleList.do(refreshKLeagueResults.js)와 같은 도메인이라 같은 성격의 공개 소스다. 구단소식
// 전부가 사실상 "그 구단의 공식 발표"라서, 영입/방출뿐 아니라 기부/행사 공지도 섞여 들어온다 -
// 걸러내는 건 이 모듈의 역할이 아니라 호출부(refreshNews.js)가 기존 [오피셜] 후보 판정에 이 소스를
// 그대로 편입시켜서 newsOfficialImportance.js의 LLM 중요도 판단에 맡긴다(기부/행사는 false로
// 걸러지고 영입/방출/징계/승강격만 true로 살아남음 - 이미 검증된 로직 재사용, 새로 안 만듦).
const LIST_URL = "https://www.kleague.com/news_list.do?category=club";

// 목록 페이지의 <li> 블록 하나하나를 정규식으로 파싱한다 - 이 사이트도 다른 스크래핑 대상처럼
// HTML 파서 라이브러리 없이 정규식으로 처리한다(newsImageFetch.js의 og:image 추출과 같은 방식,
// 2026-12-30 실제 HTML 구조 확인 후 작성).
const ITEM_RE =
  /<li>\s*<a href="(\/news_view\.do\?seq=\d+[^"]*)">[\s\S]*?<img src="([^"]*)"[\s\S]*?<strong class="name">\s*([\s\S]*?)\s*<\/strong>[\s\S]*?<span>([\d.]+)<\/span>/g;
const SEQ_RE = /seq=(\d+)/;
const NO_THUMBNAIL_RE = /no_thumbnail/;

// 목록 페이지엔 날짜만 있고 시각이 없다(예: "2026.12.29") - 같은 날짜 기사끼리도 목록 순서(최신이
// 맨 위)가 유지되도록, 맨 위부터 23:59에서 1분씩 내려가는 가짜 시각을 붙인다. 실제 작성 시각이
// 아니라 "같은 날짜 안에서의 상대 순서"만 보존하면 되는 용도(accumulateNewsStore의 정렬/보관기간
// 판정)라 이 정도로 충분하다.
function buildPubDate(dateStr, indexFromTop) {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const [, y, mo, d] = m;
  const minutesAgo = Math.min(indexFromTop, 59);
  const mm = String(59 - minutesAgo).padStart(2, "0");
  return `${y}-${mo}-${d}T23:${mm}:00+09:00`;
}

export async function fetchKleagueClubNews() {
  const res = await fetch(LIST_URL, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`kleague club news fetch failed: ${res.status}`);
  const html = await res.text();

  const items = [];
  let match;
  let i = 0;
  ITEM_RE.lastIndex = 0;
  while ((match = ITEM_RE.exec(html))) {
    const [, href, imgSrc, rawTitle, dateStr] = match;
    const seqMatch = SEQ_RE.exec(href);
    if (!seqMatch) continue;
    const link = `https://www.kleague.com/news_view.do?seq=${seqMatch[1]}`;
    const image = imgSrc && !NO_THUMBNAIL_RE.test(imgSrc) ? imgSrc : null;
    items.push({
      item: {
        title: rawTitle.replace(/\s+/g, " ").trim(),
        link,
        pubDate: buildPubDate(dateStr, i),
        description: "",
        image,
      },
      source: "kleague",
    });
    i++;
  }
  return items;
}
