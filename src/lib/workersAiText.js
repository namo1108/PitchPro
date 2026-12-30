// 뉴스 LLM 판단(필터/분류/요약/중복그룹핑) 5곳이 전부 Anthropic Claude API를 썼는데, 계정 크레딧이
// 떨어지면서(2026-12-27 제보 - "오피셜도 팝업도 안오고") 전부 조용히 무력화됐다. 돈이 꼭 들어가야
// 하냐는 질문(2026-12-30)에 Cloudflare Workers AI(같은 계정, 하루 1만 뉴런 무료 할당, 별도 결제
// 설정 없이 바로 사용 가능)로 옮기기로 했다 - wrangler.jsonc의 "ai" 바인딩 참고. 5개 파일이 전부
// 똑같이 "프롬프트 하나 보내고 텍스트 하나 받기" 패턴이라 여기 하나로 묶는다.
//
// 모델: @cf/meta/llama-3.3-70b-instruct-fp8-fast - Workers AI 카탈로그에서 폐기(deprecated) 표시가
// 없는 안정적인 범용 instruct 모델 중 하나(2026-12-30 확인). Claude Haiku보다 작은 모델이라 비유적인
// 한국어 제목처럼 미묘한 판단에서 정확도가 떨어질 수 있으니, 배포 후 오탐/누락이 늘면 이 상수만
// 바꿔서 다른 모델로 교체하면 된다.
const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

// prompt 하나를 보내고 텍스트 응답을 받는다. env.AI가 없거나(바인딩 누락) 호출이 실패하면 null -
// 호출부(newsTopicFilter.js 등)가 전부 "판단 불가" 처리를 이미 갖추고 있어 여기서 더 손댈 필요 없다.
export async function runTextLlm(env, prompt, { maxTokens = 1500 } = {}) {
  if (!env.AI) return null;

  try {
    const response = await env.AI.run(MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxTokens,
      temperature: 0,
    });
    // choices[0].message.content가 항상 원본 문자열이다 - response 필드는 모델이 JSON처럼 보이는
    // 답을 내면 문자열이 아니라 이미 파싱된 배열/객체로 올 때가 있어서(직접 호출로 확인, 2026-12-30)
    // 그걸 먼저 보면 호출부의 "문자열에서 [...] 정규식 추출" 파싱이 전부 깨진다.
    const text = response?.choices?.[0]?.message?.content ?? (typeof response?.response === "string" ? response.response : null);
    return typeof text === "string" && text.trim() ? text : null;
  } catch (err) {
    console.error("Workers AI text call failed:", err);
    return null;
  }
}
