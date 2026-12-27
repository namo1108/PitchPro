// "[오피셜]" 태그는 이적 성사/계약 체결부터 시상식 포토 캡션까지 뭐든 다 붙는 흔한 태그라, 전부
// 속보 팝업+푸시로 내보내면 너무 자주 와서 성가셔진다(2026-12-07 결정 - 판결/징계 같은 무거운
// 키워드 정규식만 통과시켰었음). "판단해서 진짜 중요한거 같은 오피셜(감독, 선수영입, 징계,
// 계약해지, 승격, 강등, PO 같이 주요한 것들)"만 푸시해달라는 요청(2026-12-09)으로, 정규식 대신
// newsTopicFilter.js와 같은 패턴의 LLM 배치 판단으로 바꿨다. 호출 실패/판단 불가 시 null을 주고,
// 호출부(refreshNews.js)가 "판단 불가 = 중요하지 않음(푸시 보류)"으로 처리한다 - 속보 채널은 실제
// 전체 발송이 나가서, 애매하면 일단 평범한 뉴스로만 남기고 다음 새로고침에 다시 판단하는 쪽이
// 전부 통과시키는 쪽보다 안전하다(football topic filter와는 반대 방향의 안전 기본값).
// "오피셜도 팝업 안오는거 같아 서재민 전북 영입 이런것도 안오고 필터가 이상한거 같아"(2026-12-27) -
// 확인해보니 K리그 1군 선수 영입처럼 명백히 "선수 영입" 카테고리에 속하는 기사인데도 LLM이 false로
// 판정했다. 원래 프롬프트의 "주요 선수 영입"이라는 표현을 LLM이 "스타/유명 선수만 해당"으로 너무
// 좁게 해석한 게 원인으로 보여, "주요"를 빼고 K리그 포함 모든 급의 1군 선수 영입이 전부 포함된다고
// 명시했다(재계약은 그대로 제외 - 기존 선수 거취 변경 없는 발표라 이적만큼 긴급하지 않다고 판단).
const MODEL = "claude-haiku-5-5";

function buildPrompt(items) {
  const list = items.map((n, i) => `${i}. ${n.title}`).join("\n");
  return (
    `다음은 "[오피셜]" 태그가 붙은 축구 기사 제목 목록이다. 아래 기준에 해당하는, 팬들이 꼭 바로 ` +
    `알아야 할 만큼 중요한 기사만 true로 표시하라: 감독 선임/경질, 1군 선수 영입/이적/임대 완료 ` +
    `(스타 선수뿐 아니라 K리그 포함 모든 급의 1군 선수 영입·방출·임대가 전부 포함된다 - "주요"나 ` +
    `"유명" 선수로 한정하지 마라, 실제로 계약이 체결/완료됐다는 공식 발표면 그것만으로 충분하다), ` +
    `징계/제재, 계약 해지, 승격, 강등, 플레이오프(PO) 진출/결과. 그 외(기존 선수 재계약, 시상식/` +
    `포토 행사, 단순 홍보·이벤트, 유스/스태프 공지 등)는 false로 표시하라.\n\n` +
    `기사 목록:\n${list}\n\n` +
    `반드시 아래 JSON 배열 형식으로만 답하라. 설명이나 다른 텍스트는 절대 넣지 마라. 기사 전부를 ` +
    `빠짐없이, 받은 순서 그대로 포함해라.\n` +
    `[{"i":0,"important":true},{"i":1,"important":false}]`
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
    if (entry && typeof entry.i === "number" && typeof entry.important === "boolean") byIndex.set(entry.i, entry.important);
  }
  const result = [];
  for (let i = 0; i < count; i++) result.push(byIndex.has(i) ? byIndex.get(i) : null); // null = 판단 불가(푸시 보류)
  return result;
}

// items: 판정할 [오피셜] 후보 배열({title}). 반환값은 items와 같은 길이의 boolean(또는 null=판단불가)
// 배열이거나, 전체 실패 시 null(호출부가 전부 "중요하지 않음"으로 처리).
export async function filterImportantOfficialNewsWithLlm(env, items) {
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
      console.error("official news importance filter LLM failed:", res.status, await res.text().catch(() => ""));
      return null;
    }
    const data = await res.json();
    const text = (data.content || []).map((c) => c.text || "").join("");
    return parseResponse(text, items.length);
  } catch (err) {
    console.error("official news importance filter LLM error:", err);
    return null;
  }
}
