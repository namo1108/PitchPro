// "나의 팀" 1번 카드를 그 팀 엠블럼 색상으로 꾸며주는 유틸(2026-12-19 사용자 요청 - FM처럼 팀
// 상징색 배경 + 큰 엠블럼 워터마크). 팀 상징색을 따로 갖고 있는 데이터가 없어서, 엠블럼 이미지를
// <canvas>에 그려 픽셀을 직접 뽑아 평균색을 계산하는 방식으로 만든다(API-Football 엠블럼 CDN인
// media.api-sports.io가 access-control-allow-origin: * 를 내려줘서 crossOrigin="anonymous"로
// 캔버스가 오염되지 않고 읽힌다 - 2026-12-19 확인).
const cache = new Map(); // crestUrl -> {light, dark} rgb 문자열, 세션 중 같은 엠블럼 재계산 방지
const rawColorCache = new Map(); // crestUrl -> hex(순수 추출색, 보정 전) - extractCrestColor 전용

function rgbString([r, g, b]) {
  return `rgb(${r}, ${g}, ${b})`;
}

function toHex([r, g, b]) {
  const h = (n) => n.toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function scaleColor([r, g, b], factor) {
  return [Math.round(r * factor), Math.round(g * factor), Math.round(b * factor)];
}

function mixWithWhite([r, g, b], amount) {
  return [Math.round(r + (255 - r) * amount), Math.round(g + (255 - g) * amount), Math.round(b + (255 - b) * amount)];
}

// 엠블럼은 보통 배경이 흰색/투명이라, 그 픽셀들을 평균에 넣으면 색이 전부 허옇게 묻혀버린다 -
// 거의 흰색이거나 투명에 가까운 픽셀은 평균 계산에서 빼고, 남은(실제 로고 색) 픽셀만 평균낸다.
function dominantColorFromImageData(data) {
  let r = 0,
    g = 0,
    b = 0,
    count = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 120) continue;
    const pr = data[i],
      pg = data[i + 1],
      pb = data[i + 2];
    if (pr > 235 && pg > 235 && pb > 235) continue; // 거의 흰색(배경)
    if (pr < 20 && pg < 20 && pb < 20) continue; // 거의 검정(테두리 선)도 색감이 없어 제외
    r += pr;
    g += pg;
    b += pb;
    count++;
  }
  if (!count) return null;
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

function loadImagePixels(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const size = 48; // 정밀한 색이 필요한 게 아니라 평균만 내면 되므로 작게 그려서 빠르게 처리
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        resolve(data);
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = reject;
    img.src = url;
  });
}

// 엠블럼에서 뽑은 순수 색(보정 없음, hex)만 필요할 때 쓰는 가벼운 버전 - matches.js의 통계/도미넌스
// 차트가 API-Football 유니폼 색이 없을 때(2026-12-20, "앞으로는 초록파랑인데 팀 색상 적용해줘" 제보)
// 이미 있는 chartSafeColor()로 직접 보정하므로, 여기서는 가공 없이 원색만 돌려준다.
export async function extractCrestColor(crestUrl) {
  if (!crestUrl) return null;
  if (rawColorCache.has(crestUrl)) return rawColorCache.get(crestUrl);
  try {
    const pixels = await loadImagePixels(crestUrl);
    const dominant = dominantColorFromImageData(pixels);
    const hex = dominant ? toHex(dominant) : null;
    rawColorCache.set(crestUrl, hex);
    return hex;
  } catch {
    return null;
  }
}

// cardEl에 팀 엠블럼 색상 기반 그라데이션 배경을 입힌다 - 실패(CORS/로드 에러/색 추출 불가)하면
// 조용히 포기하고 기존 기본 배경 그대로 둔다(카드가 깨지면 안 되니 실패를 흔한 경로로 다룬다).
export async function applyTeamColorTheme(cardEl, crestUrl) {
  if (!crestUrl) return;
  try {
    let colors = cache.get(crestUrl);
    if (!colors) {
      const pixels = await loadImagePixels(crestUrl);
      const dominant = dominantColorFromImageData(pixels);
      if (!dominant) return;
      colors = { light: mixWithWhite(dominant, 0.12), dark: scaleColor(dominant, 0.45) };
      cache.set(crestUrl, colors);
    }
    // 팀 색이 밝은 팀(흰색/노란색 위주 유니폼 등)은 흰 글씨가 잘 안 보인다는 제보(2026-12-19,
    // "모바일에서는 잘 안보여") - 추출색이 아무리 밝아도 항상 검정 반투명 막을 한 겹 깔아서 글씨
    // 대비를 보장한다(레이어 중 먼저 적은 쪽이 위에 깔림).
    cardEl.style.background = `linear-gradient(135deg, rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.45)), linear-gradient(135deg, ${rgbString(colors.light)} 0%, ${rgbString(colors.dark)} 100%)`;
    cardEl.classList.add("myteam-card-themed");
  } catch {
    // 색 추출 실패 시 조용히 기본 배경 유지
  }
}

// ---------- 앱 전체 메인 테마(2026-12-20 사용자 요청) ----------
// "나의 팀" 1번 색으로 --accent 계열 CSS 변수를 전부 덮어써서, 통계 막대/버튼/배경 글로우 등
// var(--accent)·rgba(var(--accent-rgb))를 쓰는 곳이 전부 자동으로 그 팀 색을 따라오게 한다.
// --accent-2(시안)는 앱 공용 보조색으로 남겨두고 건드리지 않는다 - 사용자가 지적한 건 "메인
// 배경이 초록"이라는 점이라, 그 초록(accent)만 팀 색으로 바꾸면 된다.
function rgbToHsl([r, g, b]) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  let h,
    s,
    l = (max + min) / 2;
  if (max === min) {
    h = s = 0;
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hslToRgb(h, s, l) {
  h /= 360;
  s /= 100;
  l /= 100;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [Math.round(hue2rgb(p, q, h + 1 / 3) * 255), Math.round(hue2rgb(p, q, h) * 255), Math.round(hue2rgb(p, q, h - 1 / 3) * 255)];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 팀 상징색을 그대로 쓰면 너무 어둡거나(남색 유니폼 등) 채도가 낮아(회색/흰색 위주) 다크/라이트
// 배경 둘 다에서 기존 --accent(밝은 네온 그린)만큼 눈에 띄지 않는다 - 색상(hue)은 유지한 채 채도/
// 명도만 기존 accent와 비슷한 "선명하고 밝은" 범위로 당겨온다.
function toSafeAccent(dominant) {
  const [h, s] = rgbToHsl(dominant);
  const safeS = clamp(Math.max(s, 55), 55, 92);
  const mainL = 56; // 기본 --accent(#24e583)의 명도(HSL L≈56)와 맞춤
  const darkL = 35; // 기본 --accent-dark(#12a35c)의 명도(HSL L≈35)와 맞춤
  return { main: hslToRgb(h, safeS, mainL), dark: hslToRgb(h, safeS, darkL) };
}

let appliedCrestUrl = null;

// 즐겨찾기(나의 팀) 1번의 엠블럼 색으로 앱 메인 테마(--accent 계열)를 덮어쓴다. 즐겨찾기가 없으면
// 조용히 넘어가 기본 그린 테마를 유지한다(새 사용자/팀 미설정 상태의 기본값은 그대로 둔다).
export async function applyGlobalTeamTheme(crestUrl) {
  if (!crestUrl) return;
  if (crestUrl === appliedCrestUrl) return; // 이미 이 팀으로 적용된 상태면 재계산 생략
  try {
    const pixels = await loadImagePixels(crestUrl);
    const dominant = dominantColorFromImageData(pixels);
    if (!dominant) return;
    const { main, dark } = toSafeAccent(dominant);
    const root = document.documentElement.style;
    root.setProperty("--accent", rgbString(main));
    root.setProperty("--accent-rgb", main.join(", "));
    root.setProperty("--accent-dark", rgbString(dark));
    appliedCrestUrl = crestUrl;
  } catch {
    // 색 추출 실패 시 조용히 기본 그린 테마 유지
  }
}

// 즐겨찾기 1번 팀이 바뀔 때마다(앱 시작 시 + favorites-changed 이벤트) 메인 테마를 다시 적용한다.
// favorites.js를 여기서 직접 import하면 순환 참조가 생길 수 있어(myTeam.js가 이미 양쪽을 다 참조),
// 호출 측(app.js)이 즐겨찾기 목록을 읽어 크레스트 URL만 넘겨주는 형태로 분리했다.
export function clearGlobalTeamTheme() {
  const root = document.documentElement.style;
  root.removeProperty("--accent");
  root.removeProperty("--accent-rgb");
  root.removeProperty("--accent-dark");
  appliedCrestUrl = null;
}
