// "나의 팀" 1번 카드를 그 팀 엠블럼 색상으로 꾸며주는 유틸(2026-12-19 사용자 요청 - FM처럼 팀
// 상징색 배경 + 큰 엠블럼 워터마크). 팀 상징색을 따로 갖고 있는 데이터가 없어서, 엠블럼 이미지를
// <canvas>에 그려 픽셀을 직접 뽑아 평균색을 계산하는 방식으로 만든다(API-Football 엠블럼 CDN인
// media.api-sports.io가 access-control-allow-origin: * 를 내려줘서 crossOrigin="anonymous"로
// 캔버스가 오염되지 않고 읽힌다 - 2026-12-19 확인).
const cache = new Map(); // crestUrl -> {light, dark} rgb 문자열, 세션 중 같은 엠블럼 재계산 방지

function rgbString([r, g, b]) {
  return `rgb(${r}, ${g}, ${b})`;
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
