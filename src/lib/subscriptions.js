import { KV_KEYS } from "./config.js";
import { sendGoalPush } from "./push.js";
import { sendTossPush } from "./tossPush.js";

// 골/라인업/경기상태 알림 크론이 공통으로 쓰는 구독 로딩 - 예전엔 각 크론 파일이 각자 복붙해서 들고
// 있었는데, 그러다 보니 notifyLineups.js는 matchIds(경기별 개별 알림)를 깜빡 빼먹고 teamIds만 걸러서
// 즐겨찾기하지 않은 팀 경기를 🔔로 개별 지정해도 라인업 알림이 안 오는 문제가 있었다.
//
// 2026-08-22 - 웹 푸시 구독(push:sub:*)과 토스 미니앱 구독(toss:sub:*)을 함께 합쳐서 돌려준다 -
// kind로 어느 쪽인지 표시해두면, sendToSubscriber가 알아서 맞는 전송 방식으로 보내준다. 이렇게 해야
// 골/카드/라인업 알림 크론 코드를 건드리지 않고도 새 채널(토스)이 기존 로직에 자동으로 얹혀간다.
async function loadPrefixedSubs(env, prefix, kind) {
  const list = await env.CACHE.list({ prefix });
  const subs = await Promise.all(
    list.keys.map(async (k) => {
      const raw = await env.CACHE.get(k.name);
      return raw ? { key: k.name, kind, ...JSON.parse(raw) } : null;
    })
  );
  return subs.filter(Boolean);
}

// username -> 구독 색인은 예전엔 "username당 키 하나"(마지막으로 로그인/구독한 기기로 덮어씀)였는데,
// 그러면 같은 계정으로 두 기기(예: 아이폰+갤럭시)에서 로그인하면 나중에 로그인한 기기만 색인에
// 남아서 친구 요청/댓글 알림 등(sendPushToUsername 계열)이 한 기기에만 갔다(2026-09-10 제보 - "두
// 기기 다 접속했는데 한쪽만 알림이 온다"). 이제 배열로 저장해서 계정에 연결된 기기를 전부 남긴다.
export async function getUsernameIndexKeys(env, indexPrefix, username) {
  const raw = await env.CACHE.get(`${indexPrefix}${username}`);
  if (!raw) return [];
  // 배열로 바꾸기 전 예전 레코드는 키 문자열이 그대로 들어있었다(JSON이 아님) - 마이그레이션 없이도
  // 안전하게 배열 하나짜리로 취급한다.
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [raw];
  } catch {
    return [raw];
  }
}

export async function addToUsernameIndex(env, indexPrefix, username, subKey) {
  const keys = await getUsernameIndexKeys(env, indexPrefix, username);
  if (!keys.includes(subKey)) keys.push(subKey);
  await env.CACHE.put(`${indexPrefix}${username}`, JSON.stringify(keys));
}

export async function removeFromUsernameIndex(env, indexPrefix, username, subKey) {
  const keys = await getUsernameIndexKeys(env, indexPrefix, username);
  const remaining = keys.filter((k) => k !== subKey);
  if (remaining.length) await env.CACHE.put(`${indexPrefix}${username}`, JSON.stringify(remaining));
  else await env.CACHE.delete(`${indexPrefix}${username}`);
}

export async function loadSubscriptions(env) {
  const [pushSubs, tossSubs] = await Promise.all([
    loadPrefixedSubs(env, KV_KEYS.pushSubscriptionPrefix, "webpush"),
    loadPrefixedSubs(env, KV_KEYS.tossSubscriptionPrefix, "toss"),
  ]);
  return [...pushSubs, ...tossSubs];
}

// 즐겨찾기한 팀(teamIds)의 경기이거나, 팀과 무관하게 🔔로 개별 지정한 경기(matchIds)면 "관심 있음".
export function filterInterested(subscriptions, match) {
  return subscriptions.filter(
    (s) => s.teamIds?.includes(match.homeTeam.id) || s.teamIds?.includes(match.awayTeam.id) || s.matchIds?.includes(match.id)
  );
}

// 설정 탭에서 종류별로 끈 알림인지 확인한다(record.prefs가 아예 없는 예전 구독은 전부 켜진 것으로
// 취급 - 이 기능 이전부터 있던 구독이 갑자기 알림을 못 받게 되면 안 되니까).
export function isTypeEnabled(sub, type) {
  return sub.prefs?.types?.[type] !== false;
}

// 팀마다 알림 종류를 다르게 설정하는 기능(2026-11-24 요청 - "팀마다 알림 종류를 다르게") - teamTypePrefs는
// 그 팀에 대해서만 전체 설정(prefs.types)을 덮어쓰는 "차이점만" 담은 sparse map이다
// ({ [teamId]: { [type]: boolean } }, 명시적으로 넣은 종류만 들어있고 나머지는 전체 설정을 그대로 따름).
// teamId를 모르거나(예: 이적 소식처럼 두 팀 다 관련되거나 애매한 경우, 또는 호출부가 아직 안 넘겨준
// 경우) teamTypePrefs에 그 팀 override가 없으면 그냥 isTypeEnabled(전체 설정)로 떨어진다 - 기존
// 구독은 teamTypePrefs 자체가 없으니 100% 이전과 동일하게 동작한다.
export function isTypeEnabledForTeam(sub, type, teamId) {
  if (teamId != null) {
    const override = sub.teamTypePrefs?.[teamId]?.[type];
    if (override !== undefined) return override;
  }
  return isTypeEnabled(sub, type);
}

// 크론들이 흩어져서 각자 sendGoalPush를 직접 부르던 걸 한 곳으로 모았다 - 종류별 on/off와 소리
// on/off(설정 탭) 둘 다 여기서 한 번에 처리해서, 새 알림 종류가 생겨도 이 체크를 깜빡할 일이 없다.
// 토스 구독(kind: "toss")은 소리/종류별 세부 설정이 아직 없어(콘솔 템플릿이 하나뿐) sound 옵션은
// 무시하고 그대로 보낸다 - image처럼 웹 푸시 전용 필드는 tossPush.js가 알아서 title/body만 쓴다.
// teamId: 이 알림이 어느 팀 때문에 가는 건지(호출부가 알면 넘겨준다) - 팀별 알림 종류 override를
// 확인하는 데만 쓰인다. 안 넘기면(null) 예전처럼 전체 설정만 본다.
export async function sendToSubscriber(env, sub, payload, teamId = null) {
  if (!isTypeEnabledForTeam(sub, payload.type, teamId)) return null;
  if (sub.kind === "toss") {
    const result = await sendTossPush(env, sub, payload);
    return { status: result.ok ? 200 : 500 };
  }
  const finalPayload = sub.prefs?.sound === false ? { ...payload, silent: true } : payload;
  return sendGoalPush(env, sub.subscription, finalPayload);
}

// 브라우저/OS 푸시 서비스가 구독을 만료시키면 발송이 404/410으로 실패하는데, 정리하지 않으면
// 그 구독은 매번 실패만 반복한다. 발견 즉시 KV에서 지워서 다음 접속 시 프론트가(push.js의 재구독
// 로직으로) 깨끗한 구독을 새로 등록하게 한다. 토스 구독은 sendToSubscriber가 절대 404/410을
// 돌려주지 않으므로(위 참고) 호출부의 상태 코드 체크로는 여기까지 안 오지만, username 인덱스
// prefix는 kind별로 다르니 혹시 몰라 분기해둔다.
export async function cleanupDeadSubscription(env, sub) {
  try {
    await env.CACHE.delete(sub.key);
    if (sub.username) {
      // 색인 전체를 지우면(예전 방식) 같은 계정의 다른 기기까지 같이 끊긴다 - 이 기기 항목만 뺀다.
      const indexPrefix = sub.kind === "toss" ? KV_KEYS.tossUsernameIndexPrefix : KV_KEYS.pushUsernameIndexPrefix;
      await removeFromUsernameIndex(env, indexPrefix, sub.username, sub.key);
    }
  } catch (err) {
    console.error("dead subscription cleanup failed:", err);
  }
}

// 특정 계정이 아니라 지금 구독 중인 전체 사용자에게 보내는 공지성 발송 - 관리자 수동 발송
// (routes/push.js handleBroadcastPush)과 속보 자동 발송(scheduled/refreshNews.js)이 같은 로직을
// 쓰도록 여기로 뺐다. 타입별 on/off(설정 탭)는 sendToSubscriber가 그대로 지켜준다.
export async function broadcastPush(env, payload) {
  const subscriptions = await loadSubscriptions(env);
  let sent = 0;
  let skipped = 0;
  for (const sub of subscriptions) {
    try {
      const res = await sendToSubscriber(env, sub, payload);
      if (res == null) {
        skipped++; // 이 알림 종류를 설정에서 꺼둔 구독자
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        await cleanupDeadSubscription(env, sub);
        continue;
      }
      if (res.status < 400) sent++;
    } catch (err) {
      console.error(`broadcast push failed (${sub.key}):`, err);
    }
  }
  return { totalSubscribers: subscriptions.length, sent, skipped };
}
