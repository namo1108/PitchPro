// 속보/단독(또는 판결문처럼 무거운 [오피셜]) 기사는 제목만으로는 영어거나(BBC 등) 너무 건조해서
// 바로 이해하기 어렵다는 요청(2026-12-07, "진짜 판결문내용 영문 같은거는 한글로 번역해서 보여주거나
// 요약정리해줘") - newsLlmClassifier.js와 같은 패턴으로 한 번의 호출에 묶어서, 제목+일부 본문을
// 한국어 2~3문장 요약(영어면 번역 겸)으로 바꿔준다. 속보 자체가 하루에 몇 건 안 되니 매 새로고침마다
// 불러도 비용 부담이 적다. API 키가 없거나 호출/파싱이 실패하면 null을 돌려줘서, 호출부
// (refreshNews.js)가 원래 제목을 그대로 보여주게 한다 - 이 기능 하나 때문에 속보 팝업 자체가 안
// 뜨는 일은 없어야 한다.
const MODEL = "claude-haiku-5-5";
const MAX_DESCRIPTION_CHARS = 500;

function buildPrompt(items) {
  const list = items
    .map((n, i) => `${i}. 제목: ${n.title}\n본문: ${(n.description || "").slice(0, MAX_DESCRIPTION_CHARS)}`)
    .join("\n\n");
  return (
    `다음은 축구 속보/단독급 중요 뉴스 목록이다(제목+일부 본문, 영어일 수도 있다). 각 기사를 한국어 ` +
    `2~3문장으로 쉽게 요약해라 - 영어 기사는 번역해서 요약하고, 한국어 기사는 핵심만 추려 요약해라. ` +
    `전문 용어는 풀어서 쓰고, 본문에 없는 내용을 지어내지 마라.\n\n` +
    `기사 목록:\n${list}\n\n` +
    `반드시 아래 JSON 배열 형식으로만 답하라. 설명이나 다른 텍스트는 절대 넣지 마라. 기사 전부를 ` +
    `빠짐없이, 받은 순서 그대로 포함해라.\n` +
    `[{"i":0,"summary":"..."},{"i":1,"summary":"..."}]`
  );
}

function parseResponse(text, count) {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return null;
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const byIndex = new Map();
  for (const entry of parsed) {
    if (entry && typeof entry.i === "number" && typeof entry.summary === "string") byIndex.set(entry.i, entry.summary);
  }
  const result = [];
  for (let i = 0; i < count; i++) result.push(byIndex.get(i) || null);
  return result;
}

// items: 요약할 속보 아이템 배열({title, description}). 반환값은 items와 같은 길이의
// 요약 문자열(또는 null) 배열이거나, 전체 실패 시 null.
export async function summarizeBreakingNewsWithLlm(env, items) {
  if (!env.ANTHROPIC_API_KEY || !items.length) return null;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1500,
        messages: [{ role: "user", content: buildPrompt(items) }],
      }),
    });
    if (!res.ok) {
      console.error("breaking news LLM summarize failed:", res.status, await res.text().catch(() => ""));
      return null;
    }
    const data = await res.json();
    const text = (data.content || []).map((c) => c.text || "").join("");
    return parseResponse(text, items.length);
  } catch (err) {
    console.error("breaking news LLM summarize error:", err);
    return null;
  }
}
