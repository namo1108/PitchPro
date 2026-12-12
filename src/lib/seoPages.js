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
    <a href="/">홈</a> · <a href="/news">뉴스</a> · <a href="/leagues">리그 순위</a> · <a href="/ai-analysis">AI 분석</a>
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
    const { items = [] } = await res.json();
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
    const bodyHtml = `
      <h1 class="section-title">최신 축구 뉴스</h1>
      <p>K리그부터 해외 5대 리그까지, PITCH PRO가 실시간으로 모아 보여주는 최신 축구 뉴스 ${top.length}건입니다.</p>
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

export async function renderSitemapXml() {
  return cachedPage("/sitemap.xml", "application/xml; charset=utf-8", async () => {
    const res = await handleCompetitions();
    const { competitions = [] } = await res.json();
    const paths = ["/", "/news", "/leagues", "/ai-analysis", ...competitions.map((c) => `/leagues/${c.code}`)];
    const urlsXml = paths.map((p) => `<url><loc>${SITE_URL}${p}</loc></url>`).join("");
    return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urlsXml}</urlset>`;
  });
}
