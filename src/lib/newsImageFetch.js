// interfootball/footballist/besteleven/khan/sportsnous RSS 피드는 이미지 필드가 전혀 없다
// (<enclosure>/<media:thumbnail>/본문 <img> 전부 실측 확인 결과 없음 - bbc/donga만 있었음) - "뉴스
// 기사들 사진도 나오게 해줘, 썸네일이 안나와" 요청(2026-12-09)으로, 기사 원문 페이지를 직접 가져와
// og:image 메타태그를 긁어온다(5개 매체 다 og:image는 있는 걸 실측 확인함). 매 사이클 이미 저장된
// 기사까지 다시 긁으면 낭비라, 호출부(refreshNews.js)가 "아직 이미지가 없는 새 기사"만 골라서
// 넘긴다. 한 사이트가 느리거나 응답이 없어도 전체 뉴스 갱신이 멈추면 안 되니 사이트당 타임아웃을
// 짧게 두고, 실패하면 그냥 이미지 없음으로 남겨서 다음 사이클에 다시 시도되게 한다.
const FETCH_TIMEOUT_MS = 5000;
const OG_IMAGE_TAG_RE = /<meta[^>]*property=["']og:image["'][^>]*>/i;
const CONTENT_ATTR_RE = /content=["']([^"']+)["']/i;

async function fetchOgImage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { "user-agent": "Mozilla/5.0" } });
    if (!res.ok) return null;
    const html = await res.text();
    const tagMatch = OG_IMAGE_TAG_RE.exec(html);
    if (!tagMatch) return null;
    const contentMatch = CONTENT_ATTR_RE.exec(tagMatch[0]);
    return contentMatch ? contentMatch[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// items: {link} 배열. 반환값은 link -> image(성공 시 URL, 실패 시 null) Map.
export async function fetchArticleImages(items, concurrency = 5) {
  const byLink = new Map();
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++];
      byLink.set(item.link, await fetchOgImage(item.link));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return byLink;
}
