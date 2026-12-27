import { json } from "../lib/http.js";
import { getJSON, putJSON } from "../lib/kv.js";
import * as apiFootball from "../sources/apiFootball.js";
import { searchTeamsCore } from "./teamSearch.js";

const MAX_RESULTS = 10;
const SEARCH_CACHE_TTL = 60 * 60 * 24; // 24시간 - 선수/감독 검색은 매번 API-Football 호출이라 쿼터
// 절약용으로 짧게 캐싱한다(팀검색처럼 공짜 캐시 재사용이 안 됨).

// 경기 탭 통합검색(선수/감독/팀, 2026-12-27 요청: "경기 탭에서 선수검색, 감독검색, 팀검색 할 수
// 있게 해줄래?") - 팀검색은 기존 캐시 재사용이라 공짜지만, 선수/감독은 API-Football에 이름으로
// 검색하는 엔드포인트(/players/profiles?search=, /coachs?search=)를 그때그때 호출해야 해서
// KV에 검색어 기준으로 짧게 캐싱한다. API-Football은 search가 4자 미만이면 "The Search field must
// be at least 4 characters in length" 에러를 내므로(실제로 확인함, 문서상 3자가 아니었다) 여기서
// 미리 막아 쓸데없는 호출/에러 로그를 없앤다. 팀검색은 캐시 매칭이라 글자 수 제한이 없어 그대로 둔다.
export async function handleGlobalSearch(request, env, url) {
  const qRaw = (url.searchParams.get("q") || "").trim();
  if (qRaw.length < 4) {
    return json({ players: [], coaches: [], teams: await searchTeamsCore(env, qRaw.toLowerCase()) });
  }
  const q = qRaw.toLowerCase();

  const [players, coaches, teams] = await Promise.all([
    searchPlayersCached(env, qRaw),
    searchCoachesCached(env, qRaw),
    searchTeamsCore(env, q).catch((err) => {
      console.error("global search team search failed:", err);
      return [];
    }),
  ]);

  return json({ players, coaches, teams });
}

async function searchPlayersCached(env, qRaw) {
  const cacheKey = `search:players:v1:${qRaw.toLowerCase()}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached;

  try {
    const data = await apiFootball.searchPlayers(env, qRaw);
    const results = (data.response || []).slice(0, MAX_RESULTS).map((entry) => {
      const stats = entry.statistics?.[0];
      return {
        id: entry.player?.id,
        name: entry.player?.name,
        photo: entry.player?.photo || null,
        nationality: entry.player?.nationality || null,
        age: entry.player?.age || null,
        teamId: stats?.team?.id || null,
        teamName: stats?.team?.name || null,
      };
    });
    await putJSON(env, cacheKey, results, { expirationTtl: SEARCH_CACHE_TTL });
    return results;
  } catch (err) {
    console.error("global search player search failed:", err);
    return [];
  }
}

async function searchCoachesCached(env, qRaw) {
  const cacheKey = `search:coachs:v1:${qRaw.toLowerCase()}`;
  const cached = await getJSON(env, cacheKey);
  if (cached) return cached;

  try {
    const data = await apiFootball.searchCoaches(env, qRaw);
    const results = (data.response || []).slice(0, MAX_RESULTS).map((entry) => ({
      id: entry.id,
      name: entry.name,
      photo: entry.photo || null,
      teamId: entry.team?.id || null,
      teamName: entry.team?.name || null,
    }));
    await putJSON(env, cacheKey, results, { expirationTtl: SEARCH_CACHE_TTL });
    return results;
  } catch (err) {
    console.error("global search coach search failed:", err);
    return [];
  }
}
