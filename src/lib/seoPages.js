// 애드센스 "가치가 별로 없는 콘텐츠" 반려(2026-12-13) 대응 - 조사 결과, 이 앱은 탭을 아무리
// 옮겨다녀도 URL이 "/" 하나로 고정돼 있어서(frontend/js/router.js가 history.pushState를 쓰되 세
// 번째 인자로 항상 location.href를 그대로 넘겨 URL을 안 바꿈) 크롤러 입장에서 "사이트 전체"가
// 뉴스 제목 몇 개짜리 페이지 하나로만 보였다. 실제 앱의 URL 구조(탭 전환 시 "/" 고정)는 그대로
// 둔 채, 크롤러/검색엔진만을 위한 진짜 콘텐츠가 든 별도 URL들을 여기서 만든다 - lib/ssr.js의
// renderServerShell()과 나란히 가는 확장이고, 실앱 네비게이션과는 완전히 분리돼 있다.
import { escapeHtml, FALLBACK_CREST, KST_TIME_ZONE } from "./ssr.js";
import { findCompetition } from "./config.js";
import { handleNews } from "../routes/news.js";
import { handleCompetitions } from "../routes/competitions.js";
import { handleStandings } from "../routes/standings.js";
import { handleAnalysis } from "../routes/analysis.js";

const SITE_URL = "https://originpitchpro.com";
const SEO_CACHE_TTL_SECONDS = 300;

// ssr.js의 renderServerShell과 같은 캐싱 패턴(KST 날짜별 키) - 날짜가 바뀌면 자동으로 새로 만들어진다.
// 크롤러 트래픽이 대상이라 실사용자 SSR 셸(60초)보다 TTL을 넉넉히 잡는다.
async function cachedPage(pathKey, contentType, buildHtml) {
  const cache = caches.default;
  const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cacheKey = new Request(`https://seo-page.internal${pathKey}/${kstDate}`);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const body = await buildHtml();
  const res = new Response(body, {
    headers: { "content-type": contentType, "cache-control": `public, max-age=${SEO_CACHE_TTL_SECONDS}` },
  });
  await cache.put(cacheKey, res.clone());
  return res;
}

// 재심사 전 보강(2026-12-13) - 애드센스가 "이 사이트가 진짜 실체가 있는 서비스인가"도 같이 보는
// 걸로 보여서(4번째 반려), 각 페이지에 Organization/WebSite 구조화 데이터를 심어 검색엔진이 운영
// 주체/사이트명을 명확히 알 수 있게 한다 - 이미 공개돼 있는 정보(개인정보처리방침 페이지)를 그대로
// 요약한 것뿐, 새로 지어낸 내용은 없다.
function structuredDataJsonLd() {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: "PITCH PRO", url: SITE_URL },
      { "@type": "Organization", name: "PITCH PRO", url: SITE_URL, logo: `${SITE_URL}/favicon.png` },
    ],
  });
}

function pageShell({ title, description, path, bodyHtml }) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
<link rel="canonical" href="${SITE_URL}${path}" />
<link rel="stylesheet" href="/style.css" />
<script type="application/ld+json">${structuredDataJsonLd()}</script>
<style>
  body { max-width: 760px; margin: 0 auto; padding: 16px 16px 40px; }
  .seo-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0 20px; border-bottom: 1px solid var(--border); margin-bottom: 16px; }
  .seo-header .seo-home-link { color: var(--text-primary); font-weight: 700; text-decoration: none; font-size: 18px; }
  .seo-cta { background: var(--accent); color: #06120c; padding: 8px 14px; border-radius: 999px; font-weight: 700; font-size: 13px; text-decoration: none; white-space: nowrap; }
  a { color: var(--accent-2); }
  p { color: var(--text-secondary); line-height: 1.6; }
  .seo-footer-nav { margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 13px; text-align: center; }
  .seo-footer-nav a { margin: 0 6px; }
</style>
</head>
<body>
  <header class="seo-header">
    <a class="seo-home-link" href="/">⚽ PITCH PRO</a>
    <a class="seo-cta" href="/">실시간 스코어 앱으로 보기</a>
  </header>
  ${bodyHtml}
  <nav class="seo-footer-nav">
    <a href="/">홈</a> · <a href="/news">뉴스</a> · <a href="/leagues">리그 순위</a> · <a href="/ai-analysis">AI 분석</a> ·
    <a href="/about">소개</a> · <a href="/terms.html">이용약관</a> · <a href="/privacy.html">개인정보처리방침</a>
  </nav>
</body>
</html>`;
}

function formatPubDate(pubDate) {
  if (!pubDate) return "";
  return new Date(pubDate).toLocaleString("ko-KR", { timeZone: KST_TIME_ZONE, month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const NEWS_PAGE_SIZE = 50;

export async function renderNewsPage(env) {
  return cachedPage("/news", "text/html; charset=utf-8", async () => {
    const res = await handleNews(null, env);
    const { items = [], lastUpdated } = await res.json();
    const top = items.slice(0, NEWS_PAGE_SIZE);
    const rowsHtml = top
      .map(
        (n) => `
      <a class="news-card" href="${escapeHtml(n.link)}" target="_blank" rel="noopener">
        <div class="news-body">
          <div class="news-title">${escapeHtml(n.title)}</div>
          <div class="news-meta">${n.leagueLabel ? `<span class="news-league-badge">${escapeHtml(n.leagueLabel)}</span>` : ""}<span class="news-date">${formatPubDate(n.pubDate)}</span></div>
        </div>
      </a>
    `
      )
      .join("");
    // "정기적으로 관리되는 콘텐츠"라는 신호(애드센스 심사가 실제로 보는 기준 중 하나)로, 마지막
    // 갱신 시각을 명시한다 - 5분 주기 크론(refreshNews.js)이 채우는 lastUpdated를 그대로 보여줄 뿐,
    // 새로 계산하는 값은 아니다.
    const updatedHtml = lastUpdated
      ? `<p class="news-date">마지막 업데이트: ${formatPubDate(lastUpdated)} (5분 주기 자동 갱신)</p>`
      : "";
    const bodyHtml = `
      <h1 class="section-title">최신 축구 뉴스</h1>
      <p>K리그부터 해외 5대 리그까지, PITCH PRO가 실시간으로 모아 보여주는 최신 축구 뉴스 ${top.length}건입니다.</p>
      ${updatedHtml}
      <div class="news-list">${rowsHtml || '<div class="empty-state">아직 뉴스가 없습니다.</div>'}</div>
    `;
    return pageShell({
      title: "최신 축구 뉴스 - PITCH PRO",
      description: "K리그·해외 5대 리그 등 실시간 축구 뉴스를 한 곳에서 모아봅니다.",
      path: "/news",
      bodyHtml,
    });
  });
}

export async function renderLeaguesIndexPage(env) {
  return cachedPage("/leagues", "text/html; charset=utf-8", async () => {
    const res = await handleCompetitions();
    const { competitions = [] } = await res.json();
    const rowsHtml = competitions
      .map(
        (c) => `
      <a class="league-row" href="/leagues/${encodeURIComponent(c.code)}" data-code="${escapeHtml(c.code)}">
        <img class="team-crest" src="${escapeHtml(c.emblem || FALLBACK_CREST)}" onerror="this.src='${FALLBACK_CREST}'" alt="" />
        <span class="league-row-name">${escapeHtml(c.name)}</span>
        <span class="league-row-arrow">›</span>
      </a>
    `
      )
      .join("");
    const bodyHtml = `
      <h1 class="section-title">추적 중인 축구 리그/대회</h1>
      <p>PITCH PRO가 실시간으로 순위와 일정을 추적하는 ${competitions.length}개 대회 목록입니다. 대회를 누르면 실제 순위표를 볼 수 있어요.</p>
      <div class="league-list">${rowsHtml}</div>
    `;
    return pageShell({
      title: "리그 순위 - PITCH PRO",
      description: "K리그, 프리미어리그, 라리가 등 PITCH PRO가 추적하는 전체 축구 리그/대회 목록입니다.",
      path: "/leagues",
      bodyHtml,
    });
  });
}

// frontend/js/format.js의 standingsTableRowsHtml/standingsTablesHtml과 같은 구조 - 그쪽은 즐겨찾기
// 강조(isFavorite, localStorage)가 섞여 있어 Workers에서 그대로 import할 수 없어 로직만 복제한다.
// 크롤러용 스냅샷이라 진행 중 표시(live-row)/즐겨찾기 별은 뺐다.
function standingsRowsHtml(table, comp) {
  const promotionSpots = comp?.promotionSpots;
  const relegationSpots = comp?.relegationSpots;
  return table.table
    .map((row) => {
      const isQualify = promotionSpots != null ? row.position <= promotionSpots : row.position <= 4;
      const isRelegate = relegationSpots != null ? row.position > table.table.length - relegationSpots : row.position > table.table.length - 3;
      const badgeClass = isQualify ? "qualify" : isRelegate ? "relegate" : "";
      return `
        <tr>
          <td><div class="pos-cell"><span class="pos-badge ${badgeClass}"></span>${row.position}</div></td>
          <td><div class="team-cell"><img class="team-crest" src="${escapeHtml(row.team?.crest || FALLBACK_CREST)}" onerror="this.src='${FALLBACK_CREST}'" alt="" /><span class="team-name-text">${escapeHtml(
        row.team?.shortName || row.team?.name || ""
      )}</span></div></td>
          <td class="num">${row.playedGames}</td>
          <td class="num">${row.won}</td>
          <td class="num">${row.draw}</td>
          <td class="num">${row.lost}</td>
          <td class="num">${row.goalsFor ?? "-"}</td>
          <td class="num">${row.goalsAgainst ?? "-"}</td>
          <td class="num">${row.goalDifference}</td>
          <td class="pts">${row.points}</td>
        </tr>
      `;
    })
    .join("");
}

function standingsTablesHtml(tables, comp) {
  const nonEmpty = (tables || []).filter((t) => t.table?.length);
  if (!nonEmpty.length) return "";
  const showGroupTitle = nonEmpty.length > 1;
  return nonEmpty
    .map(
      (table) => `
    ${showGroupTitle ? `<div class="standings-group-title">${escapeHtml(table.type)}</div>` : ""}
    <table class="standings-table">
      <thead>
        <tr><th>#</th><th>팀</th><th>경기</th><th>승</th><th>무</th><th>패</th><th>득점</th><th>실점</th><th>득실</th><th>승점</th></tr>
      </thead>
      <tbody>${standingsRowsHtml(table, comp)}</tbody>
    </table>
  `
    )
    .join("");
}

// 알 수 없는/숨김 대회 코드면 null을 돌려줘서 호출부(index.js)가 404로 처리하게 한다.
export async function renderLeagueStandingsPage(env, code) {
  const comp = findCompetition(code);
  if (!comp || comp.hideFromLeagueTab) return null;

  return cachedPage(`/leagues/${code}`, "text/html; charset=utf-8", async () => {
    const res = await handleStandings(null, env, code);
    const { standings = [] } = await res.json();
    const tablesHtml = standingsTablesHtml(standings, comp);
    const bodyHtml = `
      <p><a href="/leagues">← 전체 리그 목록</a></p>
      <h1 class="section-title"><img class="competition-emblem" src="${escapeHtml(comp.emblem || FALLBACK_CREST)}" onerror="this.src='${FALLBACK_CREST}'" alt="" style="width:24px;height:24px;vertical-align:middle;margin-right:6px" />${escapeHtml(
        comp.name
      )} 순위</h1>
      ${tablesHtml || '<div class="empty-state">순위 데이터가 아직 없습니다.</div>'}
    `;
    return pageShell({
      title: `${comp.name} 순위 - PITCH PRO`,
      description: `${comp.name} 실시간 순위표 - 승점, 득실차, 최근 경기 결과를 확인하세요.`,
      path: `/leagues/${code}`,
      bodyHtml,
    });
  });
}

function formatMatchDate(utcDate) {
  if (!utcDate) return "";
  return new Date(utcDate).toLocaleString("ko-KR", { timeZone: KST_TIME_ZONE, month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const MAX_ANALYSIS_CARDS_SHOWN = 15;

export async function renderAnalysisPage(env) {
  return cachedPage("/ai-analysis", "text/html; charset=utf-8", async () => {
    const res = await handleAnalysis(null, env);
    const { analysis = [] } = await res.json();
    const top = analysis.slice(0, MAX_ANALYSIS_CARDS_SHOWN);
    const cardsHtml = top
      .map((card) => {
        const home = card.homeTeam?.shortName || card.homeTeam?.name || "";
        const away = card.awayTeam?.shortName || card.awayTeam?.name || "";
        const notes = [...(card.formNotes || []), ...(card.standingsNotes || []), ...(card.injuryNotes || []), ...(card.h2hNotes || []), card.prediction?.note].filter(
          Boolean
        );
        return `
        <article class="competition-group">
          <h2 class="section-title">${escapeHtml(home)} vs ${escapeHtml(away)}</h2>
          <p class="news-date">${escapeHtml(card.competition?.name || "")} · ${formatMatchDate(card.utcDate)}</p>
          ${notes.map((n) => `<p>${escapeHtml(n)}</p>`).join("")}
        </article>
      `;
      })
      .join("");
    const bodyHtml = `
      <h1 class="section-title">AI 경기 분석</h1>
      <p>PITCH PRO가 각 팀의 최근 폼, 순위, 부상자, 상대 전적 데이터를 바탕으로 자동 생성한 경기 분석입니다.</p>
      ${cardsHtml || '<div class="empty-state">오늘은 분석할 경기가 없습니다.</div>'}
    `;
    return pageShell({
      title: "AI 경기 분석 - PITCH PRO",
      description: "오늘/내일 주요 경기에 대한 AI 데이터 분석 - 최근 폼, 순위, 상대 전적 기반.",
      path: "/ai-analysis",
      bodyHtml,
    });
  });
}

// 서비스 소개 페이지(2026-12-13, 재심사 전 보강) - 애드센스가 "실체가 있는 서비스인가"도 같이
// 판단하는 것으로 보여서(네 번째 반려), 어떤 서비스고 데이터는 어디서 오는지를 솔직하게 설명하는
// 페이지를 추가한다. 여기 적힌 내용은 전부 코드/운영 사실 그대로다(지어낸 내용 없음) - 데이터
// 출처(config.js의 API-Football, sources/newsRss.js의 RSS 매체 목록), 갱신 주기(wrangler.jsonc
// crons, scheduled/pollLiveMatches.js의 라이브 10초 보완)를 그대로 옮겼다.
export async function renderAboutPage() {
  return cachedPage("/about", "text/html; charset=utf-8", async () => {
    const bodyHtml = `
      <h1 class="section-title">PITCH PRO 소개</h1>
      <p>PITCH PRO는 K리그1·2부터 프리미어리그·라리가·분데스리가·세리에A·리그1 등 해외 5대 리그,
      챔피언스리그·유로파리그 등 UEFA 클럽대항전, 국가대표 경기까지 실시간 스코어·순위·일정·이적
      소식을 한 곳에서 보여주는 축구 라이브스코어 서비스입니다.</p>

      <h2 class="section-title">데이터는 어디서 오나요?</h2>
      <p>경기 스코어·순위·일정·선수 정보는 API-Football에서 받아오고, 라이브 경기가 진행 중일 때는
      최대 10초 간격으로 다시 확인해 득점/카드 등 변화를 빠르게 반영합니다. 뉴스는 BBC Sport와
      국내 축구 전문 매체(동아일보, 경향신문, 풋볼리스트, 베스트일레븐, 스포츠니어스, 인터풋볼)의
      RSS 피드를 5분 주기로 모아, 제목·본문을 분석해 어떤 리그 소식인지 자동으로 분류합니다.</p>

      <h2 class="section-title">AI 분석은 어떻게 만들어지나요?</h2>
      <p>각 팀의 최근 10경기 성적, 리그 순위, 부상자 명단, 두 팀의 최근 상대 전적 데이터를 바탕으로
      경기마다 분석 문장을 자동으로 구성합니다. 사람이 쓴 칼럼이 아니라 데이터 기반 통계 분석이라는
      점을 분명히 밝힙니다.</p>

      <h2 class="section-title">이용 안내</h2>
      <p>서비스 이용에 관한 자세한 내용은 <a href="/terms.html">이용약관</a>을, 수집하는 정보에
      관한 내용은 <a href="/privacy.html">개인정보처리방침</a>을 확인해주세요. 문의사항은
      개인정보처리방침 페이지에 안내된 연락처로 보내주시면 됩니다.</p>
    `;
    return pageShell({
      title: "서비스 소개 - PITCH PRO",
      description: "PITCH PRO가 제공하는 데이터의 출처와 갱신 주기, AI 분석 생성 방식을 안내합니다.",
      path: "/about",
      bodyHtml,
    });
  });
}

export async function renderSitemapXml() {
  return cachedPage("/sitemap.xml", "application/xml; charset=utf-8", async () => {
    const res = await handleCompetitions();
    const { competitions = [] } = await res.json();
    const paths = [
      "/",
      "/news",
      "/leagues",
      "/ai-analysis",
      "/about",
      "/terms.html",
      "/privacy.html",
      ...competitions.map((c) => `/leagues/${c.code}`),
    ];
    const urlsXml = paths.map((p) => `<url><loc>${SITE_URL}${p}</loc></url>`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urlsXml}</urlset>`;
  });
}
