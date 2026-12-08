// 같은 사건(예: 감독 경질/계약 해지)을 여러 매체가 1~2시간 안에 거의 같은 제목으로 동시 보도하면,
// 링크가 다 달라서 dedupeByLink로는 안 걸러지고, 매체마다 리그 분류까지 다르게(또는 아예 안) 되면
// 경기 탭 하단 배너의 round-robin-by-league 로직이 "서로 다른 리그 소식"으로 착각해 슬롯을 여러 개
// 먹어버린다 - 그 사이 진짜 다른 소식(예: 다른 구단 감독 선임)이 통째로 밀려나는 제보로 발견
// (2026-12-08, "정정용 감독"을 5개 매체가 동시 보도해 "차두리 감독" 소식이 안 보이던 사례).
// 제목만 보고 "같은 사건"인지 판단하는 건 한국어 조사/어순 변형 때문에 키워드 겹침 같은 단순
// 휴리스틱으로는 오탐이 잦다(newsTopicFilter.js와 같은 이유) - LLM에게 배치로 그룹핑만 맡긴다.
//
// 처음엔 "모든 번호가 정확히 하나의 그룹에 속해야 한다"는 형식(싱글톤도 전부 자기 혼자만의 그룹으로
// 나열)으로 시켰는데, 이적시장 후보가 한 사이클에 40개를 넘기면(실측 43개) 모델이 그 많은 번호를
// 빠짐없이 나열하다 하나라도 빠뜨리면 parseResponse가 전체를 무효 처리해서 매번 조용히 아무것도
// 안 걸러지는 문제가 있었다(2026-12-08, 배포 후 첫 사이클에 "정정용" 중복 5개가 그대로 남은 걸로
// 확인). 중복이 "있는" 그룹(2개 이상)만 답하게 바꿔서 - 보통 전체 중 한두 묶음뿐이라 응답이 훨씬
// 짧고 실패할 여지가 적다 - 언급 안 된 번호는 전부 "중복 없음"으로 간주한다.
const MODEL = "claude-haiku-5-5";

function buildPrompt(items) {
  const list = items.map((n, i) => `${i}. ${n.title}`).join("\n");
  return (
    `다음은 이적시장/오피셜 뉴스 기사 제목 목록이다. 여러 매체가 같은 사건(같은 선수/감독의 같은 ` +
    `이적·계약·경질 등)을 각자 다른 제목으로 동시에 보도한 경우를 찾아라.\n\n` +
    `기사 목록:\n${list}\n\n` +
    `중복(2개 이상이 같은 사건)인 묶음만 번호 그룹으로 답하라. 중복이 없는 기사는 언급하지 마라. ` +
    `중복이 하나도 없으면 빈 배열로 답하라. 반드시 아래 JSON 형식으로만 답하라. 설명이나 다른 ` +
    `텍스트는 절대 넣지 마라.\n` +
    `[[0,2,4],[7,9]]`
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
  if (!Array.isArray(parsed) || !parsed.every((g) => Array.isArray(g))) return null;

  const seen = new Set();
  const groups = [];
  for (const group of parsed) {
    if (group.length < 2) continue; // 싱글톤은 애초에 "중복 없음"이라 무시(모델이 실수로 넣었어도 무해)
    const valid = group.every((i) => typeof i === "number" && i >= 0 && i < count && !seen.has(i));
    if (!valid) continue; // 범위를 벗어나거나 이미 다른 그룹에 쓰인 번호가 섞인 그룹만 건너뛴다(통째로 무효 처리하지 않음)
    group.forEach((i) => seen.add(i));
    groups.push(group);
  }
  return groups;
}

// items: 그룹핑할 아이템 배열({title}). 반환값은 "중복 그룹"만 담은 인덱스 배열([[0,2,4],[7,9]],
// 언급 안 된 인덱스는 전부 중복 없음)이거나, 호출 자체가 실패하면 null(호출부가 "그룹핑 없음 =
// 전부 유지"로 처리).
export async function clusterDuplicateStoriesWithLlm(env, items) {
  if (!env.ANTHROPIC_API_KEY || items.length < 2) return null;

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
        max_tokens: 2000,
        messages: [{ role: "user", content: buildPrompt(items) }],
      }),
    });
    if (!res.ok) {
      console.error("duplicate story cluster LLM failed:", res.status, await res.text().catch(() => ""));
      return null;
    }
    const data = await res.json();
    const text = (data.content || []).map((c) => c.text || "").join("");
    return parseResponse(text, items.length);
  } catch (err) {
    console.error("duplicate story cluster LLM error:", err);
    return null;
  }
}
