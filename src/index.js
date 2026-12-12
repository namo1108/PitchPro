import { routeApiRequest } from "./router.js";
import { runScheduledTasks } from "./scheduled/index.js";
import { renderServerShell } from "./lib/ssr.js";
import { renderNewsPage, renderLeaguesIndexPage, renderLeagueStandingsPage, renderAnalysisPage, renderAboutPage, renderSitemapXml } from "./lib/seoPages.js";

// 앱인토스(Apps in Toss) 미니앱은 우리 사이트를 그대로 서빙하는 게 아니라 정적 파일을 통째로
// 복사해 자기네 WebView 안(다른 출처)에서 띄우는 방식이라, 상대경로 /api 요청이 우리 서버가
// 아니라 그 WebView 자체 출처로 나가서 다 실패한다(2026-08-17 확인) - 프론트는 절대 URL로
// 고치고, 서버는 그 출처의 요청을 허용해야 한다. Bearer 토큰 인증이라 쿠키가 안 얽혀서 *로
// 열어도 안전하다(자격증명 방식이었다면 특정 출처만 허용해야 했음).
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      try {
        const res = await routeApiRequest(request, env, ctx);
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
        return new Response(res.body, { status: res.status, headers });
      } catch (err) {
        console.error("API request failed:", err);
        return new Response(JSON.stringify({ detail: String(err.message || err) }), {
          status: 502,
          headers: { "content-type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
    }
    // 애드센스 심사용 서버사이드 렌더링(2026-11-12, src/lib/ssr.js 참고) - 루트 경로만 가로채서
    // 오늘 경기/최신 뉴스를 미리 HTML에 심어 보낸다. 그 외 정적 파일(/style.css, /js/* 등)은
    // 평소처럼 ASSETS가 그대로 서빙한다(여기서 가로채면 괜히 느려지기만 함).
    if (url.pathname === "/") {
      try {
        return await renderServerShell(request, env);
      } catch (err) {
        console.error("SSR shell failed, falling back to static index.html:", err);
        return env.ASSETS.fetch(request);
      }
    }

    // 애드센스 "가치가 별로 없는 콘텐츠" 재반려(2026-12-13) 대응 - 이 앱 전체가 URL 하나("/")에만
    // 존재해서 생긴 문제라(frontend/js/router.js는 탭을 바꿔도 history.pushState에 늘 location.href를
    // 그대로 넘겨 URL을 안 바꿈), 크롤러 전용으로 실제 콘텐츠가 든 진짜 URL 몇 개를 추가한다
    // (src/lib/seoPages.js). 실제 SPA 라우팅/탭 전환은 전혀 안 건드린 완전히 별개의 경로들이다.
    // 실패하면 기존 "/" 처리와 같은 패턴으로 정적 ASSETS로 폴백한다.
    if (url.pathname === "/news") {
      try {
        return await renderNewsPage(env);
      } catch (err) {
        console.error("SEO news page failed:", err);
        return env.ASSETS.fetch(request);
      }
    }
    if (url.pathname === "/leagues") {
      try {
        return await renderLeaguesIndexPage(env);
      } catch (err) {
        console.error("SEO leagues index page failed:", err);
        return env.ASSETS.fetch(request);
      }
    }
    const leagueCodeMatch = url.pathname.match(/^\/leagues\/([A-Za-z0-9]+)$/);
    if (leagueCodeMatch) {
      try {
        const page = await renderLeagueStandingsPage(env, leagueCodeMatch[1]);
        if (page) return page;
        return new Response("Not found", { status: 404 });
      } catch (err) {
        console.error("SEO league standings page failed:", err);
        return env.ASSETS.fetch(request);
      }
    }
    if (url.pathname === "/ai-analysis") {
      try {
        return await renderAnalysisPage(env);
      } catch (err) {
        console.error("SEO analysis page failed:", err);
        return env.ASSETS.fetch(request);
      }
    }
    if (url.pathname === "/about") {
      try {
        return await renderAboutPage();
      } catch (err) {
        console.error("SEO about page failed:", err);
        return env.ASSETS.fetch(request);
      }
    }
    if (url.pathname === "/sitemap.xml") {
      try {
        return await renderSitemapXml();
      } catch (err) {
        console.error("Sitemap render failed:", err);
        return new Response("Not found", { status: 404 });
      }
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledTasks(env));
  },
};
