// 인터풋볼(interfootball.co.kr)은 이름과 달리 "전체기사" 피드에 야구/테니스/격투기/연예(아이돌)
// 기사도 섞여 온다(2026-12-07, "스포츠니어스 같은 곳 서칭해줘" 요청으로 추가 소스를 찾다 발견).
// 풋볼리스트/베스트일레븐/스포츠니어스처럼 축구 전용 매체가 아니라 이 소스만 걸러낼 필요가 있다.
// 축구 기사도 고유명사(팀/선수 이름) 위주라("맨유", "이강인", "호날두" 등) 키워드 매칭으로는
// 정확도가 너무 낮다(직접 테스트해보니 정상 축구 기사까지 오탐으로 걸러짐) - newsLlmClassifier.js와
// 같은 패턴으로 LLM에게 "이게 축구 기사 맞냐"만 배치로 물어본다. 호출 실패 시 null을 돌려주고,
// 호출부가 어떻게 처리할지 정한다 - 원래는 "판단 불가 = 일단 통과"였는데, "축구 아니면 다
// 걸러내"(2026-12-27) 요청으로 일반 뉴스 목록 경로(refreshNews.js)도 속보 경로와 같이 명시적으로
// true인 것만 통과시키도록 바뀌었다(이 함수 자체는 그대로, 호출부의 판정 기준만 바뀜).
const MODEL = "claude-haiku-5-5";

// 제목만 주면("수원 삼성 명가 재건... 강준혁, 이정효 품으로 향한다"처럼 "축구"/"이적" 같은 명시적
// 단어 없이 비유적으로 쓴 국내 매체 제목) 작은 모델이 축구 기사인지 확신 못해 false로 잘못
// 판정하는 경우가 있다("[단독] 이적 기사가 속보로 안 뜬다" 제보, 2026-12-14 - 속보 경로가
// 명시적 true만 통과시키도록 바꾼 직후부터 눈에 띔) - 본문 요약 앞부분을 같이 보여주면 맥락이
// 훨씬 분명해진다(위 예시는 설명에 "측면 수비수", "영입한다"가 바로 나옴).
function buildPrompt(items) {
  const list = items
    .map((n, i) => {
      const snippet = n.description ? ` - ${n.description.slice(0, 120)}` : "";
      return `${i}. ${n.title}${snippet}`;
    })
    .join("\n");
  return (
    `다음은 한 스포츠 매체의 기사 제목(과 본문 일부) 목록이다. 제목이 비유적이거나 축구 용어가 ` +
    `안 보여도 본문 내용을 보고 축구(국가대표/클럽/이적 등 축구 관련) 기사면 true, 야구/테니스/` +
    `격투기/연예(아이돌 등)처럼 축구가 아니면 false를 매겨라.\n\n` +
    `기사 목록:\n${list}\n\n` +
    `반드시 아래 JSON 배열 형식으로만 답하라. 설명이나 다른 텍스트는 절대 넣지 마라. 기사 전부를 ` +
    `빠짐없이, 받은 순서 그대로 포함해라.\n` +
    `[{"i":0,"isFootball":true},{"i":1,"isFootball":false}]`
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
    if (entry && typeof entry.i === "number" && typeof entry.isFootball === "boolean") byIndex.set(entry.i, entry.isFootball);
  }
  const result = [];
  for (let i = 0; i < count; i++) result.push(byIndex.has(i) ? byIndex.get(i) : null); // null = 판단 불가(통과)
  return result;
}

// items: 판정할 아이템 배열({title}). 반환값은 items와 같은 길이의 boolean(또는 null=판단불가)
// 배열이거나, 전체 실패 시 null.
export async function filterFootballTopicWithLlm(env, items) {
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
      console.error("football topic filter LLM failed:", res.status, await res.text().catch(() => ""));
      return null;
    }
    const data = await res.json();
    const text = (data.content || []).map((c) => c.text || "").join("");
    return parseResponse(text, items.length);
  } catch (err) {
    console.error("football topic filter LLM error:", err);
    return null;
  }
}
