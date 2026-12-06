// "나의 팀"(favorites.js)은 집관인증/폼배지/포인트 기능까지 딸려있어서 의도적으로 최대 2개까지만
// 등록할 수 있게 막혀있다(2026-08-17 결정). 반면 "리그 하나를 고르면 그 리그 전체 팀을 한 번에
// 알림 구독"(2026-11-24 요청)은 많게는 20팀 가까이 될 수 있어 저 2개 제한과 정면으로 부딪힌다 -
// "나의 팀"을 건드리지 않고, 순수하게 골/카드 등 경기 알림만 받는 별도 목록을 둔다(개수 제한 없음,
// 집관인증 같은 "나의 팀" 전용 기능과는 무관). push.js가 구독 시 이 목록도 teamIds에 합쳐 보낸다.
const STORAGE_KEY = "pitchpro.notifyTeams";

// 2026-11-24에 이 목록에 팀을 "한 번에 전부" 추가하던 "전체 알림 구독" 버튼이 있었는데, 바로 다음
// 커밋들에서 팀 선택형 → 경기 선택형 모달로 연이어 바뀌면서 addNotifyTeams를 부르는 코드 자체가
// 전부 사라졌다(지금은 이 파일 안에서만 정의돼 있을 뿐, 호출하는 곳이 어디에도 없다). 그 짧은
// 기간에 그 버튼을 눌러본 적 있는 사용자는 이 목록에 리그 팀 전체가 그대로 남아있는데, 지금 UI
// 어디에도 이걸 보거나 끄는 화면이 없어서(removeNotifyTeams도 호출하는 곳이 없음) 영원히 못
// 지운다 - 그런데도 push.js는 여전히 이 목록을 teamIds에 합쳐 서버로 보내서, 전혀 응원하지 않는
// 팀 경기에서까지 "골"/"실점"처럼 개인화된 알림이 계속 나가는 원인이 됐다(2026-12-06 제보 - "울산
// 경기인데 실점이라고 알림이 와, 실점이 전체 적용된거 같아"). 되살릴 UI가 없는 죽은 데이터라 한
// 번만 통째로 비운다 - 다음에 push.js가 재구독할 때 서버 쪽 teamIds도 자연히 따라서 줄어든다.
try {
  if (!localStorage.getItem("pitchpro.notifyTeamsCleared.v1")) {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.setItem("pitchpro.notifyTeamsCleared.v1", "1");
  }
} catch {
  // 시크릿 모드 등에서 localStorage 접근이 막혀도 무시하고 계속 진행
}

function readAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeAll(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function listNotifyTeams() {
  return readAll();
}

export function isNotifyTeam(teamId) {
  return readAll().some((t) => t.id === teamId);
}

// team: {id, name, shortName, crest}. 이미 있는 팀은 건너뛰고, 새로 추가된 개수를 돌려준다.
// push.js의 favorites-changed 리스너가 이 이벤트로 구독 teamIds를 다시 서버에 등록한다("나의 팀"
// 즐겨찾기와 이벤트를 공유 - 어차피 둘 다 "구독 대상 팀 목록이 바뀌었다"는 같은 의미).
export function addNotifyTeams(teams) {
  const all = readAll();
  const existingIds = new Set(all.map((t) => t.id));
  const added = teams.filter((t) => !existingIds.has(t.id));
  if (added.length) {
    writeAll([...all, ...added]);
    window.dispatchEvent(new Event("favorites-changed"));
  }
  return added.length;
}

// teamIds(배열) - 리그 전체 알림 해제처럼 여러 팀을 한 번에 지울 때 쓴다.
export function removeNotifyTeams(teamIds) {
  const idSet = new Set(teamIds);
  writeAll(readAll().filter((t) => !idSet.has(t.id)));
  window.dispatchEvent(new Event("favorites-changed"));
}
