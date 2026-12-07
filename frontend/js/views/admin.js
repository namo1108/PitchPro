// 관리자(GOAT 계정, level===99) 전용 페이지 - 알림 테스트/사용 통계/신고 대기함/데이터 백업이
// 예전엔 설정 탭 안에 전부 나열돼 있어서 스크롤이 계속 늘어나고 일반 설정과 섞여 보기 나빴다.
// 그래서 설정 탭에는 진입 버튼 하나만 남기고, 실제 내용은 별도 화면(#view-admin)으로 뺐다.
import { pushDetail } from "../router.js";
import { escapeHtml } from "../format.js";
import { getCurrentUser, onAuthChange, getToken, authFetch } from "../auth.js";
import { API } from "../api.js";

const SAMPLE_TEAM_A = { name: "토트넘", crest: "https://media.api-sports.io/football/teams/47.png" };
const SAMPLE_TEAM_B = { name: "첼시", crest: "https://media.api-sports.io/football/teams/49.png" };

function buildTestPayload(type) {
  const enc = encodeURIComponent;
  switch (type) {
    case "goal":
      return {
        type: "goal",
        title: "⚽ 골! 손흥민",
        body: "토트넘 1 - 0 첼시 · ⌄ 펼쳐서 확인",
        image: `/api/notif-image/goal?team=${enc(SAMPLE_TEAM_A.name)}&crest=${enc(SAMPLE_TEAM_A.crest)}&scorer=${enc("손흥민")}&minute=74`,
      };
    case "concede":
      return {
        type: "concede",
        title: "😢 실점... 콜윌",
        body: "첼시 0 - 1 토트넘 · ⌄ 펼쳐서 확인",
        image: `/api/notif-image/goal?team=${enc(SAMPLE_TEAM_A.name)}&crest=${enc(SAMPLE_TEAM_A.crest)}&scorer=${enc("콜윌")}&minute=12`,
      };
    case "var_cancel":
      return {
        type: "var_cancel",
        title: "🚫 골 취소(VAR)",
        body: "토트넘 1 - 0 첼시 · 스코어가 정정됐습니다",
        image: `/api/notif-image/status?homeTeam=${enc(SAMPLE_TEAM_A.name)}&homeCrest=${enc(SAMPLE_TEAM_A.crest)}&awayTeam=${enc(
          SAMPLE_TEAM_B.name
        )}&awayCrest=${enc(SAMPLE_TEAM_B.crest)}&homeScore=1&awayScore=0&badge=${enc("CANCELLED")}&color=${enc("#ef4444")}`,
      };
    case "yellowcard":
      return {
        type: "yellowcard",
        title: "🟨 경고! 벤 데이비스",
        body: "첼시 · 41'",
        image: `/api/notif-image/goal?team=${enc(SAMPLE_TEAM_B.name)}&crest=${enc(SAMPLE_TEAM_B.crest)}&scorer=${enc(
          "벤 데이비스"
        )}&minute=41&badge=${enc("YELLOW CARD")}&color=${enc("#f5c542")}`,
      };
    case "redcard":
      return {
        type: "redcard",
        title: "🟥 퇴장! 판데벤",
        body: "첼시 · 63'",
        image: `/api/notif-image/goal?team=${enc(SAMPLE_TEAM_B.name)}&crest=${enc(SAMPLE_TEAM_B.crest)}&scorer=${enc(
          "판데벤"
        )}&minute=63&badge=${enc("RED CARD")}&color=${enc("#ef4444")}`,
      };
    case "kickoff":
      return {
        type: "kickoff",
        title: "⚽💨 경기 시작",
        body: "토트넘 vs 첼시 킥오프!",
        image: `/api/notif-image/status?homeTeam=${enc(SAMPLE_TEAM_A.name)}&homeCrest=${enc(SAMPLE_TEAM_A.crest)}&awayTeam=${enc(
          SAMPLE_TEAM_B.name
        )}&awayCrest=${enc(SAMPLE_TEAM_B.crest)}&badge=${enc("KICK OFF")}`,
      };
    case "kickoff_soon":
      return {
        type: "kickoff_soon",
        title: "⏱ 5분 후 킥오프!",
        body: "토트넘 vs 첼시 곧 시작합니다.",
        image: `/api/notif-image/status?homeTeam=${enc(SAMPLE_TEAM_A.name)}&homeCrest=${enc(SAMPLE_TEAM_A.crest)}&awayTeam=${enc(
          SAMPLE_TEAM_B.name
        )}&awayCrest=${enc(SAMPLE_TEAM_B.crest)}&badge=${enc("5 MIN")}`,
      };
    case "halftime":
      return {
        type: "halftime",
        title: "⏸ 전반전 종료",
        body: "토트넘 1 - 0 첼시 · 전반 종료",
        image: `/api/notif-image/status?homeTeam=${enc(SAMPLE_TEAM_A.name)}&homeCrest=${enc(SAMPLE_TEAM_A.crest)}&awayTeam=${enc(
          SAMPLE_TEAM_B.name
        )}&awayCrest=${enc(SAMPLE_TEAM_B.crest)}&homeScore=1&awayScore=0&badge=${enc("HT")}&color=${enc("#9ca3af")}`,
      };
    case "fulltime":
      return {
        type: "fulltime",
        title: "🏁 경기 종료",
        body: "토트넘 2 - 1 첼시 · 경기 종료",
        image: `/api/notif-image/status?homeTeam=${enc(SAMPLE_TEAM_A.name)}&homeCrest=${enc(SAMPLE_TEAM_A.crest)}&awayTeam=${enc(
          SAMPLE_TEAM_B.name
        )}&awayCrest=${enc(SAMPLE_TEAM_B.crest)}&homeScore=2&awayScore=1&badge=${enc("FT")}`,
      };
    case "transfer":
      return {
        type: "transfer",
        title: "🔁 이적 소식: 손흥민",
        body: "토트넘 → 첼시",
        image: `/api/notif-image/transfer?player=${enc("손흥민")}&fromTeam=${enc(SAMPLE_TEAM_A.name)}&fromCrest=${enc(
          SAMPLE_TEAM_A.crest
        )}&toTeam=${enc(SAMPLE_TEAM_B.name)}&toCrest=${enc(SAMPLE_TEAM_B.crest)}`,
      };
    // 실제 속보 기능(breakingNews.js)은 아직 푸시가 아니라 앱 안 팝업뿐이라 서버에 실제 속보용
    // 발송 경로가 없다 - "속보도 푸시로 어떤 느낌인지 보고 싶다"는 요청(2026-12-07)에 맞춰, 당시
    // 실제로 뜬 맨시티 판결문 기사로 미리보기만 테스트 발송한다(이미지 없이 텍스트만, 다른 테스트
    // 타입들과 동일 패턴).
    case "breaking": {
      const link = "https://www.besteleven.com/news/articleView.html?idxno=314663";
      return {
        type: "breaking",
        title: "🚨 속보",
        // 눌렀을 때 기사로 바로 이동하는 것(data.link, sw.js notificationclick)과 별개로, 알림
        // 본문에도 링크를 그대로 보여달라는 요청(2026-12-07) - 알림 본문은 일반 텍스트라 클릭 가능한
        // 하이퍼링크는 아니고 글자 그대로만 보이지만, 눈으로 바로 주소를 확인하고 싶을 때를 위해 추가.
        body: `EPL 사무국, '맨시티 사건' 관련 958쪽 결정문 공개… 구단주 자금 8억 3,069만 파운드를 후원 수입으로 처리, 맨시티는 반박 성명\n${link}`,
        link,
      };
    }
    default:
      return { type: "goal", title: "🔔 테스트 알림", body: "이미지 없는 텍스트 알림 테스트입니다." };
  }
}

// index.html의 <select id="admin-test-type"> 옵션과 같은 순서 - 새 아이콘 넣고 나서 종류별로
// 하나씩 고르지 않고 한 번에 쭉 받아보며 비교할 수 있게 만든 용도라, 여기 순서가 곧 알림이 오는 순서다.
const ALL_TEST_TYPES = [
  "goal",
  "concede",
  "yellowcard",
  "redcard",
  "var_cancel",
  "kickoff",
  "kickoff_soon",
  "halftime",
  "fulltime",
  "transfer",
  "breaking",
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

document.getElementById("admin-test-send-all-btn")?.addEventListener("click", async (e) => {
  const resultBox = document.getElementById("admin-test-result");
  const username = document.getElementById("admin-test-username").value.trim() || getCurrentUser()?.username;
  if (!username) return;
  e.target.disabled = true;
  try {
    for (let i = 0; i < ALL_TEST_TYPES.length; i++) {
      const type = ALL_TEST_TYPES[i];
      resultBox.className = "auth-find-result";
      resultBox.textContent = `(${i + 1}/${ALL_TEST_TYPES.length}) ${type} 보내는 중...`;
      await authFetch("/admin/test-push", { method: "POST", body: { username, ...buildTestPayload(type) } });
      // 너무 몰아서 보내면 안드로이드가 여러 개를 한 그룹으로 접어버려 아이콘을 비교하기 어려워진다 -
      // 폰에서 하나씩 펼쳐볼 수 있게 텀을 둔다.
      await sleep(2500);
    }
    resultBox.className = "auth-find-result ok";
    resultBox.textContent = `"${username}" 계정으로 ${ALL_TEST_TYPES.length}종류 다 보냈어요. 폰에서 순서대로 확인해보세요.`;
  } catch (err) {
    resultBox.className = "auth-find-result error";
    resultBox.textContent = err.message;
  } finally {
    e.target.disabled = false;
  }
});

document.getElementById("admin-test-send-btn")?.addEventListener("click", async (e) => {
  const resultBox = document.getElementById("admin-test-result");
  const username = document.getElementById("admin-test-username").value.trim() || getCurrentUser()?.username;
  const type = document.getElementById("admin-test-type").value;
  if (!username) return;
  e.target.disabled = true;
  resultBox.className = "auth-find-result";
  resultBox.textContent = "보내는 중...";
  try {
    await authFetch("/admin/test-push", { method: "POST", body: { username, ...buildTestPayload(type) } });
    resultBox.className = "auth-find-result ok";
    resultBox.textContent = `"${username}" 계정으로 보냈어요. 폰에서 확인해보세요.`;
  } catch (err) {
    resultBox.className = "auth-find-result error";
    resultBox.textContent = err.message;
  } finally {
    e.target.disabled = false;
  }
});

// "전체 사용자한테 쏴주자" 요청(2026-12-07, 맨시티 판결 속보 발송이 계기) - 위 테스트 발송은 관리자
// 본인(또는 지정한 한 계정)에게만 가지만, 이건 지금 구독 중인 전체 사용자에게 실제로 나간다.
// 되돌릴 수 없는 액션이라 클릭 한 번으로 바로 쏘지 않고 confirm으로 한 번 더 막는다.
document.getElementById("admin-broadcast-send-btn")?.addEventListener("click", async (e) => {
  const resultBox = document.getElementById("admin-broadcast-result");
  const type = document.getElementById("admin-test-type").value;
  const payload = buildTestPayload(type);
  if (!confirm(`"${payload.title}" 알림을 지금 구독 중인 전체 사용자에게 보냅니다. 취소할 수 없어요. 진행할까요?`)) return;

  e.target.disabled = true;
  resultBox.className = "auth-find-result";
  resultBox.textContent = "전체 발송 중... (구독자 수에 따라 시간이 걸릴 수 있어요)";
  try {
    const res = await authFetch("/admin/broadcast-push", { method: "POST", body: payload });
    resultBox.className = "auth-find-result ok";
    resultBox.textContent = `전체 구독자 ${res.totalSubscribers}명 중 ${res.sent}명에게 발송 완료 (설정에서 꺼둔 사람 ${res.skipped}명 제외).`;
  } catch (err) {
    resultBox.className = "auth-find-result error";
    resultBox.textContent = err.message;
  } finally {
    e.target.disabled = false;
  }
});

// 응답이 JSON을 그대로 반환하되 파일 다운로드용 헤더가 붙어있어(src/routes/backup.js) fetchJSON을
// 못 쓴다(그건 항상 res.json()을 기대함) - 여기선 Blob으로 받아 임시 <a>로 다운로드만 트리거한다.
document.getElementById("admin-backup-btn")?.addEventListener("click", async (e) => {
  const resultBox = document.getElementById("admin-backup-result");
  e.target.disabled = true;
  resultBox.className = "auth-find-result";
  resultBox.textContent = "백업 만드는 중...";
  try {
    const res = await fetch(`${API}/admin/backup-export`, { headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.detail || `백업 실패 (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pitchpro-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 안드로이드 앱(TWA)처럼 다운로드가 비동기 다운로드 매니저로 넘어가는 환경에서는 URL을 바로
    // 지우면 넘겨받기 전에 무효화돼서 다운로드가 조용히 실패한다 - 넉넉히 늦춰서 지운다.
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    resultBox.className = "auth-find-result ok";
    resultBox.textContent = "다운로드했어요. 안전한 곳에 보관해두세요.";
  } catch (err) {
    resultBox.className = "auth-find-result error";
    resultBox.textContent = err.message;
  } finally {
    e.target.disabled = false;
  }
});

// 신고된 게시글/댓글 목록 - 신고 시점 스냅샷(제목/본문/작성자)을 그대로 보여주니, 지금 그 글이
// 수정/삭제됐어도 신고 당시 내용을 그대로 확인할 수 있다. "삭제"는 신고 대상 자체를 지우고,
// "무시"는 신고만 닫는다(글은 그대로 둠) - 둘 다 community.js의 handleResolveReport가 처리한다.
async function loadAdminReports() {
  const body = document.getElementById("admin-reports-body");
  if (!body) return;
  body.textContent = "불러오는 중...";
  try {
    const data = await authFetch("/admin/reports");
    if (!data.reports?.length) {
      body.textContent = "대기 중인 신고가 없습니다.";
      return;
    }
    body.innerHTML = data.reports
      .map((r) => {
        const snap = r.targetSnapshot || {};
        const target = r.commentId ? `댓글 (원글: ${escapeHtml(snap.postTitle || "-")})` : `게시글 "${escapeHtml(snap.title || "-")}"`;
        return `
          <div class="admin-report-row" data-report-id="${r.id}">
            <div class="admin-report-target">${target}</div>
            <div class="admin-report-body">${escapeHtml(snap.body || "")}</div>
            <div class="admin-report-meta">작성자 ${escapeHtml(snap.authorNickname || snap.authorUsername || "-")} · 신고자 ${escapeHtml(r.reporterUsername)}${r.reason ? ` · 사유: ${escapeHtml(r.reason)}` : ""}</div>
            <div class="admin-report-actions">
              <button class="auth-submit-btn" data-report-action="delete">삭제</button>
              <button class="community-delete-btn" data-report-action="dismiss">무시</button>
            </div>
          </div>
        `;
      })
      .join("");
    body.querySelectorAll("[data-report-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const row = btn.closest("[data-report-id]");
        const reportId = row.dataset.reportId;
        const action = btn.dataset.reportAction;
        btn.disabled = true;
        try {
          await authFetch(`/admin/reports/${reportId}/resolve`, { method: "POST", body: { action } });
          row.remove();
          if (!document.querySelector("[data-report-id]")) body.textContent = "대기 중인 신고가 없습니다.";
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    body.textContent = `불러오기 실패: ${err.message}`;
  }
}

// 크론 실패/이상감지(레이트리밋 등) 로그 - 예전엔 발생할 때마다 관리자 계정으로 푸시 알림이 왔는데
// 너무 잦다는 피드백(2026-08-26)으로 조용히 여기에 쌓이도록 바꿨다. "확인 완료"를 누르면 지금까지
// 쌓인 걸 비우고, 그 이후에 새로 실패한 것만 다시 쌓인다.
async function loadAdminAlerts() {
  const body = document.getElementById("admin-alerts-body");
  const clearBtn = document.getElementById("admin-alerts-clear-btn");
  if (!body) return;
  body.textContent = "불러오는 중...";
  try {
    const data = await authFetch("/admin/alerts");
    if (!data.entries?.length) {
      body.textContent = "쌓인 로그가 없습니다.";
      if (clearBtn) clearBtn.style.display = "none";
      return;
    }
    if (clearBtn) clearBtn.style.display = "";
    body.innerHTML = data.entries
      .map((e) => {
        const time = new Date(e.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
        return `
          <div class="admin-report-row">
            <div class="admin-report-target">${escapeHtml(e.taskName)}</div>
            <div class="admin-report-body">${escapeHtml(e.message)}</div>
            <div class="admin-report-meta">${time}</div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    body.textContent = `불러오기 실패: ${err.message}`;
  }
}

document.getElementById("admin-alerts-clear-btn")?.addEventListener("click", async (e) => {
  e.target.disabled = true;
  try {
    await authFetch("/admin/alerts/clear", { method: "POST" });
    await loadAdminAlerts();
  } catch (err) {
    alert(err.message);
  } finally {
    e.target.disabled = false;
  }
});

// GA 등 외부 분석 도구 없이 서버(src/routes/track.js)가 KV에 날짜별로 더해둔 익명 집계를 보여준다.
// 개인 식별 없이 "탭 조회수/가입/로그인/집관인증" 횟수만 있는 요약이라 큰 대시보드가 아니라
// 간단한 표로 끝낸다.
const VIEW_LABELS = {
  matches: "경기",
  news: "뉴스",
  leagues: "리그",
  transfers: "이적",
  ai: "AI분석",
  myteam: "나의팀",
  hof: "명예의전당",
  community: "커뮤니티",
  settings: "설정",
  soccerschool: "축구교실",
};

async function loadAdminAnalytics() {
  const body = document.getElementById("admin-analytics-body");
  if (!body) return;
  body.textContent = "불러오는 중...";
  try {
    const data = await authFetch("/admin/analytics?days=7");
    if (!data.days?.length) {
      body.textContent = "데이터가 없습니다.";
      return;
    }
    body.innerHTML = data.days
      .map((d) => {
        const totalViews = Object.values(d.views).reduce((a, b) => a + b, 0);
        const topViews = Object.entries(d.views)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([k, v]) => `${VIEW_LABELS[k] || k} ${v}`)
          .join(" · ");
        const events = ["signup", "login", "checkin"].map((k) => `${k === "signup" ? "가입" : k === "login" ? "로그인" : "집관인증"} ${d.events[k] || 0}`).join(" · ");
        return `
          <div class="admin-analytics-row">
            <div class="admin-analytics-date">${d.date} <span class="admin-analytics-total">조회 ${totalViews}회</span></div>
            <div class="admin-analytics-detail">${topViews || "—"}</div>
            <div class="admin-analytics-detail">${events}</div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    body.textContent = `불러오기 실패: ${err.message}`;
  }
}

// 설정 탭 진입 버튼 - 관리자가 아니면 아예 안 보인다.
function syncAdminLinkVisibility() {
  const link = document.getElementById("admin-page-link");
  if (!link) return;
  const isAdmin = getCurrentUser()?.progress?.level === 99;
  link.style.display = isAdmin ? "block" : "none";
}

export function openAdminPage() {
  const user = getCurrentUser();
  document.getElementById("admin-test-username").placeholder = `보낼 아이디 (기본: ${user?.username || ""})`;
  pushDetail("admin");
  loadAdminAnalytics();
  loadAdminReports();
  loadAdminAlerts();
}

document.getElementById("admin-page-open-btn")?.addEventListener("click", openAdminPage);

syncAdminLinkVisibility();
onAuthChange(syncAdminLinkVisibility);
