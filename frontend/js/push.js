import { fetchJSON, API } from "./api.js";
import { listFavorites } from "./favorites.js";
import { listNotifyTeams } from "./notifyTeams.js";
import { getToken } from "./auth.js";

// 구독 대상 팀 id 목록 - "나의 팀" 즐겨찾기(최대 2개, 집관인증 등 포함)와 리그 일괄 알림 구독
// (2026-11-24, 개수 제한 없음)을 합친다. 서버 입장에선 둘 다 그냥 "이 팀 경기 알림을 원하는 구독"
// 이라 구분할 필요가 없다 - teamIds 배열 하나로만 받는다.
function allWatchedTeamIds() {
  return [...new Set([...listFavorites().map((t) => t.id), ...listNotifyTeams().map((t) => t.id)])];
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)));
}

let swRegistration = null;

// navigator.serviceWorker.register가 거부되는 환경(구글봇 크롤러 등 - Search Console URL 검사로
// 확인됨, 2026-11-19)이 있는데, 예전엔 이 reject를 안 잡아서 initPushButton의 .then() 체인까지
// 그대로 터져 처리 안 된 Promise 거부가 됐다 - 그게 index.html의 진단용 에러 배너를 띄워서 화면
// 전체를 가리는 바람에 애드센스 "콘텐츠 없는 화면" 반려로 이어졌다. 등록 자체가 안 되는 것도
// "미지원"과 똑같이 null로 취급해 조용히 넘어가게 한다.
async function getRegistration() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  if (!swRegistration) {
    try {
      swRegistration = await navigator.serviceWorker.register("/sw.js");
    } catch {
      return null;
    }
  }
  return swRegistration;
}

// 서비스워커(sw.js)는 localStorage에 접근할 수 없어서, pushsubscriptionchange로 재구독할 때
// 열린 탭에 즐겨찾기 팀 id 목록을 물어본다 - 여기서 응답해준다.
navigator.serviceWorker?.addEventListener("message", (event) => {
  if (event.data?.type === "request-favorite-team-ids") {
    event.ports[0]?.postMessage({ teamIds: allWatchedTeamIds() });
  }
});

// 브라우저 쪽 구독 객체가 이미 있어도 서버 KV 레코드는 지워졌을 수 있다(만료 구독 자동 정리 등) ->
// 매번 서버에 다시 등록하고, 실제로 저장됐는지 응답을 확인해야 버튼 상태와 실제 알림 수신 여부가
// 어긋나지 않는다(예전엔 서버가 503을 반환해도 버튼은 "켜짐"으로 표시됐었다).
// "내 알림 기기"(설정 탭) 목록에 뜰 라벨 힌트 - 설치된 앱(TWA/홈 화면 추가)인지는 서버가
// User-Agent만 보고는 못 알아낸다(둘 다 그냥 "Chrome"으로 보임). standalone 디스플레이 모드이거나
// 안드로이드 TWA의 Digital Asset Links referrer면 "설치된 앱"으로 확정해서 보내고, 그 외엔 그냥
// 안 보내서 서버가 User-Agent로 브라우저 종류만 추측하게 둔다.
function deviceLabelHint() {
  const isStandalone = window.matchMedia?.("(display-mode: standalone)").matches || document.referrer?.startsWith("android-app://");
  return isStandalone ? "설치된 앱" : undefined;
}

async function postSubscribe(subscription, teamIds) {
  const { ok } = await fetchJSONPost("/push/subscribe", {
    subscription: subscription.toJSON(),
    teamIds,
    deviceLabel: deviceLabelHint(),
  });
  return ok;
}

let permissionPromptedThisSession = false;

async function doEnsureSubscribed() {
  const reg = await getRegistration();
  if (!reg) return null;

  let subscription = await reg.pushManager.getSubscription();

  if (!subscription) {
    // 사용자가 네이티브 팝업을 그냥 닫아버리면(허용/차단 둘 다 안 고르면) 권한 상태가 "거부"가
    // 아니라 여전히 "default"로 남는다 - 그 상태에서 다른 경기의 알림 벨을 누르면 매번
    // requestPermission()이 다시 호출돼 팝업이 계속 뜨는 문제가 있었다(2026-11-24 제보 - "여러
    // 경기 누르면 알림 브라우저 팝업 계속 나옴"). 한 세션에 한 번만 물어보고, 그래도 안 정해졌으면
    // 조용히 실패 처리한다(벨은 원래 상태로 되돌아가고 안내 문구만 뜬다).
    if (permissionPromptedThisSession && Notification.permission === "default") return null;
    permissionPromptedThisSession = true;

    const permission = await Notification.requestPermission();
    if (permission !== "granted") return null;

    const { publicKey } = await fetchJSON("/push/vapid-public-key");
    if (!publicKey) return null;

    try {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    } catch {
      return null;
    }
  }

  const teamIds = allWatchedTeamIds();
  const ok = await postSubscribe(subscription, teamIds);
  syncNotifyButton(ok);
  return ok ? subscription : null;
}

// 경기 알림 벨을 여러 개 빠르게 연달아 누르면 ensureSubscribed가 동시에 여러 번 호출되는데, 첫
// 구독이 아직 안 끝난 사이에 또 getSubscription()이 null을 돌려줘서 권한 요청이 중복으로 나가는
// 레이스 컨디션이 있었다 - 진행 중인 요청을 공유해서 한 번만 실행되게 한다.
let subscribingPromise = null;
export function ensureSubscribed() {
  if (!subscribingPromise) {
    subscribingPromise = doEnsureSubscribed().finally(() => {
      subscribingPromise = null;
    });
  }
  return subscribingPromise;
}

// 설정 탭이 "지금 이 기기가 알림을 받고 있는지"만 조용히 확인할 때 쓴다 - ensureSubscribed와 달리
// 권한 요청 팝업을 띄우지 않고, 이미 구독 중이면 그 구독을, 아니면 null을 돌려준다.
export async function getCurrentSubscription() {
  const reg = await getRegistration();
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

// 특정 경기 하나를 알림 대상으로 켜거나 끈다. 구독이 없으면 새로 만든다.
//
// watch=false(끄기)인데 애초에 구독 자체가 없으면(권한을 거부했거나 아직 한 번도 허용 안 한 경우)
// 서버에 알릴 것도 없으니 바로 성공 처리한다 - 예전엔 끄기 요청도 매번 ensureSubscribed()를 타서
// 권한이 없을 때마다 알림 권한 팝업/실패 안내가 뜨는 원인이 됐었다(2026-12-19 제보 - "종모양
// 클릭하면 계속 팝업 뜬다"는 사실 대부분 이미 꺼져 있던 걸 또 끄려다 생긴 헛된 권한 시도였다).
export async function setMatchWatch(matchId, watch) {
  if (!watch) {
    const existing = await getCurrentSubscription();
    if (!existing) return true;
    const { ok, data } = await fetchJSONPost("/push/watch-match", { endpoint: existing.endpoint, matchId, watch });
    return ok && data?.status === "ok";
  }
  const subscription = await ensureSubscribed();
  if (!subscription) return false;
  const { ok, data } = await fetchJSONPost("/push/watch-match", { endpoint: subscription.endpoint, matchId, watch });
  return ok && data?.status === "ok";
}

// 알림 벨/체크박스를 눌렀는데 구독이 끝내 안 되면(권한 거부 등) 호출부가 보여줄 안내 문구 - 예전엔
// 호출부마다 각자 alert()를 띄워서, 이미 거부된 상태에서 경기를 여러 개 고르면(리그 일괄 선택
// 모달 등) 클릭할 때마다 매번 똑같은 팝업이 뜨는 문제가 있었다(2026-12-19 제보). 세션당 한 번만
// 띄우고, 완전히 "차단"된 상태면 설정에서 허용해야 한다는 걸 명확히 알려준다.
let watchFailureAlertShownThisSession = false;
export function explainWatchFailure() {
  if (watchFailureAlertShownThisSession) return;
  watchFailureAlertShownThisSession = true;
  const blocked = typeof Notification !== "undefined" && Notification.permission === "denied";
  alert(
    blocked
      ? "알림이 차단되어 있어요. 브라우저(또는 앱)의 사이트 설정에서 알림 권한을 허용한 뒤 다시 시도해주세요."
      : "알림을 받으려면 브라우저 알림 권한이 필요합니다."
  );
}

function syncNotifyButton(subscribed) {
  const btn = document.getElementById("notify-btn");
  if (btn) updateButton(btn, subscribed);
  window.dispatchEvent(new CustomEvent("push-subscription-changed", { detail: { subscribed } }));
}

export function initPushButton() {
  const btn = document.getElementById("notify-btn");
  if (!btn || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    if (btn) btn.disabled = true;
    return;
  }

  getRegistration().then(async (reg) => {
    if (!reg) {
      btn.disabled = true;
      return;
    }
    const existing = await reg.pushManager.getSubscription();
    if (!existing) {
      syncNotifyButton(false);
      return;
    }
    // 브라우저 구독은 남아 있어도 서버 KV 레코드가 지워졌을 수 있어(만료 구독 자동 정리 등),
    // 페이지를 열 때마다 조용히 재등록해서 버튼 표시와 실제 수신 가능 여부가 어긋나지 않게 한다.
    const teamIds = allWatchedTeamIds();
    const ok = await postSubscribe(existing, teamIds);
    syncNotifyButton(ok);
  });

  btn.addEventListener("click", async () => {
    const reg = await getRegistration();
    if (!reg) return;
    const existing = await reg.pushManager.getSubscription();

    if (existing) {
      await fetchJSONPost("/push/unsubscribe", { endpoint: existing.endpoint }).catch(() => {});
      await existing.unsubscribe();
      syncNotifyButton(false);
      return;
    }

    const subscription = await ensureSubscribed();
    syncNotifyButton(!!subscription);
  });
}

// 이미 구독 중인 상태에서 즐겨찾기 팀이 바뀌면(구독 시점 이후 추가/삭제), 서버의 teamIds도 다시 맞춘다.
// 안 그러면 구독할 때 즐겨찾기가 비어 있던 경우 팀 골 알림이 영영 안 온다.
//
// 아직 구독 중이 아니면(=첫 즐겨찾기 팀 추가), 여기서 바로 알림 권한을 요청한다 - "즐겨찾기 팀
// 등록"이라는 사용자의 진짜 클릭에서 곧바로 이어지는 동기 호출이라 브라우저의 user-activation이
// 살아있어 권한 팝업이 자연스럽게 뜬다("🔔 골 알림 받기" 버튼을 따로 눌러야 하는 불편을 없앤다).
// 단, 브라우저는 권한을 코드로 "자동 허용"시키는 건 절대 허용하지 않는다 - 사용자가 그 네이티브
// 팝업에서 직접 허용/거부를 선택해야 하며, 우리가 할 수 있는 건 그 팝업이 뜨는 타이밍뿐이다.
window.addEventListener("favorites-changed", async () => {
  const reg = await getRegistration();
  if (!reg) return;
  const existing = await reg.pushManager.getSubscription();

  if (!existing) {
    if (Notification.permission === "default") await ensureSubscribed();
    return;
  }

  const teamIds = allWatchedTeamIds();
  await fetchJSONPost("/push/subscribe", { subscription: existing.toJSON(), teamIds }).catch(() => {});
});

// 이미 골 알림을 켜둔 채로 로그인/로그아웃하면, 그 구독을 이 계정과 다시 연결(또는 해제)해야
// 친구 요청/수락 알림을 이 계정 기준으로 보낼 수 있다.
window.addEventListener("auth-changed", async () => {
  const reg = await getRegistration();
  if (!reg) return;
  const existing = await reg.pushManager.getSubscription();
  if (!existing) return;

  const teamIds = allWatchedTeamIds();
  await fetchJSONPost("/push/subscribe", { subscription: existing.toJSON(), teamIds }).catch(() => {});
});

// 로그인 상태면 Authorization 헤더를 실어 보내서, 서버가 이 구독을 계정과 연결할 수 있게 한다.
// fetch 자체는 4xx/5xx에도 정상적으로 resolve하므로(reject 아님), ok를 같이 돌려줘야 호출부가
// "요청은 갔지만 서버가 실패로 응답했다"를 "성공"으로 착각하지 않는다.
async function fetchJSONPost(path, body) {
  const token = getToken();
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

function updateButton(btn, subscribed) {
  btn.textContent = subscribed ? "🔕 골 알림 끄기" : "🔔 골 알림 받기";
  btn.classList.toggle("active", subscribed);
}
