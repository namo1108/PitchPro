import { json } from "../lib/http.js";
import { KV_KEYS, NOTIFICATION_TYPES } from "../lib/config.js";
import { getAuthedUser } from "../lib/auth.js";
import { sendPushToUsername } from "../lib/push.js";
import { sendTossPushToUsername } from "../lib/tossPush.js";
import { addToUsernameIndex, removeFromUsernameIndex, getUsernameIndexKeys, broadcastPush } from "../lib/subscriptions.js";

async function hashEndpoint(endpoint) {
  const data = new TextEncoder().encode(endpoint);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 프론트가 standalone(TWA/홈화면 추가) 여부를 더 정확히 판단할 수 있어 deviceLabel을 직접 보내주면
// 그걸 쓰고, 안 보내면(예전 버전 프론트) User-Agent로 대충 추측한다 - TWA의 UA는 보통 그냥
// "Chrome"이라 "설치된 앱"인지 구분이 안 되는 게 이 추측 방식의 한계.
function guessDeviceLabel(request) {
  const ua = request.headers.get("user-agent") || "";
  if (/SamsungBrowser/i.test(ua)) return "삼성 인터넷";
  if (/FxiOS|Firefox/i.test(ua)) return "파이어폭스";
  if (/EdgA|Edg\//i.test(ua)) return "엣지";
  if (/CriOS/i.test(ua)) return "크롬(iOS)";
  if (/Chrome/i.test(ua)) return "크롬";
  if (/Safari/i.test(ua)) return "사파리";
  return "브라우저";
}

// 이 설정 이전에 만들어진 구독(record.prefs 없음)이든, 새로 만드는 구독이든 항상 이 기본값(전부 켜짐)
// 에서 시작한다 - 사용자가 명시적으로 끈 항목만 false로 남는다.
function defaultPrefs() {
  return { sound: true, types: Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t.id, true])) };
}

function mergePrefs(existing, incoming) {
  const base = defaultPrefs();
  return {
    sound: incoming?.sound ?? existing?.sound ?? base.sound,
    types: { ...base.types, ...existing?.types, ...incoming?.types },
  };
}

export async function handleVapidPublicKey(request, env) {
  return json({ publicKey: env.VAPID_PUBLIC_KEY || null });
}

export async function handleSubscribe(request, env) {
  const body = await request.json();
  if (!body?.subscription?.endpoint) return json({ detail: "subscription이 필요합니다." }, 400);

  const id = await hashEndpoint(body.subscription.endpoint);
  const key = `${KV_KEYS.pushSubscriptionPrefix}${id}`;
  // 즐겨찾기 변경 시 teamIds만 다시 보내오는 경우가 있어(마이팀 동기화),
  // 이미 등록된 경기별 알림(matchIds)을 덮어써서 지우지 않도록 기존 레코드와 합친다.
  const existingRaw = await env.CACHE.get(key);
  const existing = existingRaw ? JSON.parse(existingRaw) : null;

  // 로그인한 상태로 구독하면(Authorization 헤더 있음) username -> 구독 색인도 같이 남겨서,
  // 친구 요청/수락 등 "이 계정에게" 보내는 알림을 나중에 찾을 수 있게 한다.
  const user = await getAuthedUser(request, env);
  // "내 알림 기기" 목록(설정 탭)에서 사용자가 보고 구분할 라벨 - deviceLabel을 매번 다시 받아서
  // 기존 값을 덮어쓴다(기기/브라우저가 바뀔 일은 거의 없지만, 바뀌면 최신 값으로 갱신되게).
  const deviceLabel =
    typeof body.deviceLabel === "string" && body.deviceLabel.trim()
      ? body.deviceLabel.trim().slice(0, 40)
      : existing?.deviceLabel || guessDeviceLabel(request);

  try {
    await env.CACHE.put(
      key,
      JSON.stringify({
        subscription: body.subscription,
        teamIds: body.teamIds || [],
        matchIds: existing?.matchIds || [],
        prefs: mergePrefs(existing?.prefs, null),
        username: user?.username || existing?.username || null,
        deviceLabel,
        updatedAt: new Date().toISOString(),
      })
    );
    if (user) await addToUsernameIndex(env, KV_KEYS.pushUsernameIndexPrefix, user.username, key);
  } catch (err) {
    console.error("push subscribe write failed:", err);
    return json({ detail: "일시적으로 알림 설정을 저장하지 못했습니다. 잠시 후 다시 시도해주세요." }, 503);
  }
  return json({ status: "ok" });
}

export async function handleUnsubscribe(request, env) {
  const body = await request.json();
  if (!body?.endpoint) return json({ detail: "endpoint가 필요합니다." }, 400);

  const id = await hashEndpoint(body.endpoint);
  const key = `${KV_KEYS.pushSubscriptionPrefix}${id}`;
  const raw = await env.CACHE.get(key);
  const existing = raw ? JSON.parse(raw) : null;
  if (existing?.username) await removeFromUsernameIndex(env, KV_KEYS.pushUsernameIndexPrefix, existing.username, key);

  await env.CACHE.delete(key);
  return json({ status: "ok" });
}

// 즐겨찾기 팀과 무관하게 특정 경기 하나만 골 알림 대상으로 켜거나 끈다.
export async function handleWatchMatch(request, env) {
  const body = await request.json();
  if (!body?.endpoint || !body?.matchId) return json({ detail: "endpoint, matchId가 필요합니다." }, 400);

  const id = await hashEndpoint(body.endpoint);
  const key = `${KV_KEYS.pushSubscriptionPrefix}${id}`;
  const raw = await env.CACHE.get(key);
  if (!raw) return json({ detail: "구독 정보가 없습니다." }, 404);

  const record = JSON.parse(raw);
  const matchIds = new Set(record.matchIds || []);
  if (body.watch) matchIds.add(body.matchId);
  else matchIds.delete(body.matchId);

  record.matchIds = [...matchIds];
  record.updatedAt = new Date().toISOString();

  try {
    await env.CACHE.put(key, JSON.stringify(record));
  } catch (err) {
    console.error("watch-match write failed:", err);
    return json({ detail: "일시적으로 알림 설정을 저장하지 못했습니다. 잠시 후 다시 시도해주세요." }, 503);
  }
  return json({ status: "ok", matchIds: record.matchIds });
}

// 설정 탭에서 "이 기기"의 알림 소리/종류별 켜고 끄기를 조회한다. 구독 자체가 없으면(알림을 아직
// 한 번도 켠 적 없음) 기본값(전부 켜짐)을 그대로 돌려줘서, 프론트가 매번 null 체크를 안 해도 되게 한다.
export async function handleGetPreferences(request, env, url) {
  const endpoint = url.searchParams.get("endpoint");
  if (!endpoint) return json({ detail: "endpoint가 필요합니다." }, 400);

  const id = await hashEndpoint(endpoint);
  const raw = await env.CACHE.get(`${KV_KEYS.pushSubscriptionPrefix}${id}`);
  const record = raw ? JSON.parse(raw) : null;
  // teamTypePrefs(2026-11-24 - 팀마다 알림 종류를 다르게 설정하는 기능)도 같이 내려줘서, 프론트의
  // 팀 선택 모달이 이 팀에 이미 override가 있는지 바로 알 수 있게 한다.
  return json({ prefs: mergePrefs(record?.prefs, null), teamTypePrefs: record?.teamTypePrefs || {} });
}

// 팀마다 알림 종류를 다르게 설정한다(2026-11-24 요청 - "팀마다 알림 종류를 다르게"). types에 넣은
// 항목만 그 팀 전용으로 덮어쓰고(sparse - 명시한 종류만 저장), 나머지 종류는 전체 설정(설정 탭의
// prefs.types)을 그대로 따른다. types를 빈 객체로 보내면 그 팀의 override를 전부 지워서 다시 전체
// 설정을 따르게 한다("이 팀은 전체 설정대로" 되돌리기).
export async function handleSetTeamPreferences(request, env) {
  const body = await request.json();
  if (!body?.endpoint || !body?.teamId) return json({ detail: "endpoint, teamId가 필요합니다." }, 400);

  const id = await hashEndpoint(body.endpoint);
  const key = `${KV_KEYS.pushSubscriptionPrefix}${id}`;
  const raw = await env.CACHE.get(key);
  if (!raw) return json({ detail: "구독 정보가 없습니다." }, 404);

  const record = JSON.parse(raw);
  const teamTypePrefs = record.teamTypePrefs || {};
  const types = body.types || {};
  if (Object.keys(types).length) teamTypePrefs[body.teamId] = types;
  else delete teamTypePrefs[body.teamId];
  record.teamTypePrefs = teamTypePrefs;
  record.updatedAt = new Date().toISOString();

  try {
    await env.CACHE.put(key, JSON.stringify(record));
  } catch (err) {
    console.error("team push preferences write failed:", err);
    return json({ detail: "일시적으로 알림 설정을 저장하지 못했습니다. 잠시 후 다시 시도해주세요." }, 503);
  }
  return json({ status: "ok", teamTypePrefs: record.teamTypePrefs });
}

export async function handleSetPreferences(request, env) {
  const body = await request.json();
  if (!body?.endpoint) return json({ detail: "endpoint가 필요합니다." }, 400);

  const id = await hashEndpoint(body.endpoint);
  const key = `${KV_KEYS.pushSubscriptionPrefix}${id}`;
  const raw = await env.CACHE.get(key);
  if (!raw) return json({ detail: "구독 정보가 없습니다." }, 404);

  const record = JSON.parse(raw);
  record.prefs = mergePrefs(record.prefs, body.prefs);
  record.updatedAt = new Date().toISOString();

  try {
    await env.CACHE.put(key, JSON.stringify(record));
  } catch (err) {
    console.error("push preferences write failed:", err);
    return json({ detail: "일시적으로 알림 설정을 저장하지 못했습니다. 잠시 후 다시 시도해주세요." }, 503);
  }
  return json({ status: "ok", prefs: record.prefs });
}

// 실제 골/이벤트가 날 때까지 기다리지 않고도 특정 계정 기기로 알림이 실제로(백그라운드에서도) 오는지
// 바로 확인해보고 싶을 때 쓰는 관리자용 테스트 발송 - username 하나만 지정해서 그 계정에만 간다
// (전체 구독자 브로드캐스트가 아님 - 실사용자에게 테스트 알림이 잘못 가는 일이 없게).
export async function handleTestPush(request, env) {
  const body = await request.json();
  if (!body?.username) return json({ detail: "username이 필요합니다." }, 400);

  const payload = {
    type: body.type || "goal",
    title: body.title || "🔔 테스트 알림",
    body: body.body || "이 알림이 보이면 백그라운드 푸시가 정상 동작하는 거예요.",
    ...(body.image ? { image: body.image } : {}),
    // 속보 알림처럼 눌렀을 때 외부 기사로 바로 이동시킬 링크(sw.js notificationclick이 처리).
    ...(body.link ? { link: body.link } : {}),
  };

  // 같은 계정이 웹 푸시/토스 미니앱 양쪽 다 구독해뒀을 수 있어서 둘 다 시도하고, 둘 중 하나라도
  // 성공하면 성공으로 본다 - 어느 쪽으로 갔는지는 응답에 같이 실어서 관리자 화면에서 구분할 수 있게 한다.
  const [webPushSent, tossSent] = await Promise.all([
    sendPushToUsername(env, body.username, payload),
    sendTossPushToUsername(env, body.username, payload),
  ]);

  if (!webPushSent && !tossSent) {
    return json({ detail: "구독을 찾을 수 없거나 발송에 실패했습니다 (자세한 사유는 wrangler tail 로그 참고)." }, 404);
  }
  return json({ status: "ok", webPushSent, tossSent });
}

// 속보처럼 "전체 사용자에게" 보내야 하는 공지성 알림용(2026-12-07 요청, 맨시티 판결 속보 발송이
// 계기) - 특정 계정이 아니라 가입 여부와 무관하게 푸시 구독 전체(웹 푸시+토스)를 대상으로 한다.
// sendToSubscriber가 설정 탭의 종류별 on/off(NOTIFICATION_TYPES에 이 타입이 등록돼 있어야 꺼짐이
// 적용된다)를 그대로 지켜주므로, 여기서 따로 필터링하지 않는다 - 끄고 싶은 사용자는 설정에서
// 끄면 된다. admin 전용(router.js의 /api/admin/* 게이트가 이미 막아줌).
export async function handleBroadcastPush(request, env) {
  const body = await request.json();
  if (!body?.title || !body?.body) return json({ detail: "title, body가 필요합니다." }, 400);

  const payload = {
    type: body.type || "breaking",
    title: body.title,
    body: body.body,
    ...(body.image ? { image: body.image } : {}),
    ...(body.link ? { link: body.link } : {}),
  };

  const result = await broadcastPush(env, payload);
  return json({ status: "ok", ...result });
}

// 설정 탭의 "내 알림 기기" - 같은 계정으로 여러 브라우저/기기(삼성 인터넷 + 설치된 앱 등)에서 각각
// 알림을 켜면 전부 별개의 Web Push 구독이라 자동으로는 합칠 수 없다(2026-12-14, 중복 속보 푸시
// 제보가 계기) - 대신 본인이 직접 보고 지울 수 있는 목록을 제공한다.
export async function handleListMyDevices(request, env) {
  const user = await getAuthedUser(request, env);
  if (!user) return json({ detail: "로그인이 필요합니다." }, 401);

  const [pushKeys, tossKeys] = await Promise.all([
    getUsernameIndexKeys(env, KV_KEYS.pushUsernameIndexPrefix, user.username),
    getUsernameIndexKeys(env, KV_KEYS.tossUsernameIndexPrefix, user.username),
  ]);

  const devices = (
    await Promise.all([
      ...pushKeys.map(async (key) => {
        const raw = await env.CACHE.get(key);
        if (!raw) return null;
        const record = JSON.parse(raw);
        return { key, kind: "webpush", label: record.deviceLabel || "브라우저", updatedAt: record.updatedAt || null };
      }),
      ...tossKeys.map(async (key) => {
        const raw = await env.CACHE.get(key);
        if (!raw) return null;
        const record = JSON.parse(raw);
        return { key, kind: "toss", label: "토스 미니앱", updatedAt: record.updatedAt || null };
      }),
    ])
  ).filter(Boolean);

  devices.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  return json({ devices });
}

export async function handleRemoveMyDevice(request, env) {
  const user = await getAuthedUser(request, env);
  if (!user) return json({ detail: "로그인이 필요합니다." }, 401);

  const body = await request.json().catch(() => null);
  const key = body?.key;
  const isPush = typeof key === "string" && key.startsWith(KV_KEYS.pushSubscriptionPrefix);
  const isToss = typeof key === "string" && key.startsWith(KV_KEYS.tossSubscriptionPrefix);
  if (!isPush && !isToss) return json({ detail: "잘못된 key입니다." }, 400);

  const raw = await env.CACHE.get(key);
  if (!raw) return json({ status: "ok" }); // 이미 지워짐

  // 이 레코드가 정말 요청한 본인 계정 것인지 확인 - username 색인에 있는 키라고 그대로 믿지 않고
  // 레코드 자체의 username과도 다시 대조해서, 색인이 잘못 꼬였을 때도 남의 구독을 지우지 못하게 한다.
  const record = JSON.parse(raw);
  if (record.username !== user.username) return json({ detail: "권한이 없습니다." }, 403);

  await env.CACHE.delete(key);
  const indexPrefix = isToss ? KV_KEYS.tossUsernameIndexPrefix : KV_KEYS.pushUsernameIndexPrefix;
  await removeFromUsernameIndex(env, indexPrefix, user.username, key);

  return json({ status: "ok" });
}
