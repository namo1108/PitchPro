import { json } from "../lib/http.js";
import { getJSON } from "../lib/kv.js";
import { KV_KEYS } from "../lib/config.js";

export async function handleNews(request, env) {
  const cached = await getJSON(env, KV_KEYS.news);
  return json({
    items: cached?.items || [],
    // 속보는 "최근 40개" 풀과 별개로 refreshNews.js가 24시간 누적 보관한다(breakingNews.js 참고) -
    // 그래야 한 이벤트가 몇 시간째 쏟아져도 더 전에 뜬 진짜 속보가 밀려나 사라지지 않는다.
    breakingItems: cached?.breakingItems || [],
    lastUpdated: cached?.lastUpdated || null,
  });
}
