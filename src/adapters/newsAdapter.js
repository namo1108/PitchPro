// description에 섞여 들어오는 이미지 태그 등 HTML을 걷어내 목록 카드에 순수 텍스트만 보이게 한다.
function stripHtml(text) {
  return text.replace(/<[^>]*>/g, "").trim();
}

// BBC는 media:thumbnail(작은 240px 썸네일)을 따로 주는데, ichef 이미지 서버가 경로의 너비 숫자를
// 그대로 리사이즈 키로 쓰므로 카드 그리드에 덜 흐릿하게 보이도록 480px로 올려서 쓴다.
function extractBbcImage(raw) {
  const url = raw["media:thumbnail"]?.["@_url"];
  return url ? url.replace(/\/standard\/\d+\//, "/standard/480/") : null;
}

// 동아 피드는 별도 이미지 필드 없이 description 안에 <img src="...">로 섞어서 준다.
function extractDongaImage(description) {
  const match = /<img[^>]+src=["']([^"']+)["']/i.exec(description);
  return match ? match[1] : null;
}

// 풋볼리스트/베스트일레븐/스포츠니어스(같은 CMS를 쓰는지 XML 구조가 동일함)는 <pubDate>를
// "2026-12-06 01:58:13"처럼 타임존 표기 없이 준다(실제로는 KST) - 다른 피드처럼 표준 RFC822/UTC
// 표기가 아니라서, 타임존 정보 없는 Date 문자열을 그대로 두면 Workers 런타임(UTC)이 이걸 UTC로
// 오해해 실제보다 9시간 늦은 기사로 취급하고, refreshNews.js가 최신순 40개를 자를 때 정작 방금
// 나온 기사가 밀려날 수 있다 - "+09:00"을 명시해서 고친다.
const BARE_KST_PUBDATE_SOURCES = new Set(["footballist", "besteleven", "sportsnous", "interfootball"]);
function normalizePubDate(rawPubDate, source) {
  if (!BARE_KST_PUBDATE_SOURCES.has(source) || typeof rawPubDate !== "string") return rawPubDate;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(rawPubDate);
  return m ? `${m[1]}T${m[2]}+09:00` : rawPubDate;
}

export function normalizeNewsItem({ item: raw, source }) {
  const rawDescription = typeof raw.description === "string" ? raw.description : raw.description?.["#text"] || "";
  // kleague(구단소식)는 RSS가 아니라 목록 페이지를 직접 긁어서 이미지 URL을 이미 알고 있으니
  // (kleagueClubNews.js) 그대로 쓴다 - bbc/donga처럼 원본 필드에서 다시 추출할 필요가 없다.
  const image = "image" in raw ? raw.image : source === "bbc" ? extractBbcImage(raw) : extractDongaImage(rawDescription);
  return {
    title: typeof raw.title === "string" ? raw.title : raw.title?.["#text"] || "",
    link: typeof raw.link === "string" ? raw.link : raw.link?.["#text"] || "",
    // 스포츠경향(khan)은 <pubDate> 없이 Dublin Core의 <dc:date>만 준다.
    pubDate: normalizePubDate(raw.pubDate || raw["dc:date"] || null, source),
    description: stripHtml(rawDescription),
    image,
    source: source || "bbc",
  };
}
