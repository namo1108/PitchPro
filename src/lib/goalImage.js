import satori from "satori";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import RESVG_WASM_MODULE from "@resvg/resvg-wasm/index_bg.wasm";

// 폰트/wasm은 요청마다 새로 안 만들고 격리 인스턴스(isolate) 안에서 한 번만 로드해 재사용한다
// (같은 워커 인스턴스가 여러 요청을 처리하는 동안은 캐시가 유지됨 - 콜드스타트 때만 비용 발생).
let fontsPromise = null;
let wasmReadyPromise = null;

async function ensureWasm() {
  if (!wasmReadyPromise) wasmReadyPromise = initWasm(RESVG_WASM_MODULE);
  return wasmReadyPromise;
}

async function loadFonts(env) {
  if (fontsPromise) return fontsPromise;
  fontsPromise = (async () => {
    const [medium, bold] = await Promise.all([
      env.ASSETS.fetch(new Request("http://assets.local/fonts/Pretendard-Medium.otf")).then((r) => r.arrayBuffer()),
      env.ASSETS.fetch(new Request("http://assets.local/fonts/Pretendard-Bold.otf")).then((r) => r.arrayBuffer()),
    ]);
    return [
      { name: "Pretendard", data: medium, weight: 400, style: "normal" },
      { name: "Pretendard", data: bold, weight: 700, style: "normal" },
    ];
  })();
  return fontsPromise;
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// 크레스트가 우리 자체 정적 자산(/img/emblems/...)이면 ASSETS 바인딩으로, 외부 CDN(media.api-sports.io
// 등)이면 그냥 fetch로 가져온다. satori는 img src로 실제 URL을 못 불러오고(자체적으로 이미지를 안
// 페치함) data URI만 받을 수 있어서, 렌더링 전에 미리 통째로 내려받아 base64로 바꿔둬야 한다.
async function toDataUri(env, url) {
  if (!url) return null;
  try {
    const res = url.startsWith("/") ? await env.ASSETS.fetch(new Request(`http://assets.local${url}`)) : await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const contentType = res.headers.get("content-type") || "image/png";
    return `data:${contentType};base64,${arrayBufferToBase64(buf)}`;
  } catch {
    return null;
  }
}

const CARD_WIDTH = 1000;
const CARD_HEIGHT = 340;
const ACCENT = "#24e583";
const CARD_STYLE_BASE = {
  width: CARD_WIDTH,
  height: CARD_HEIGHT,
  display: "flex",
  padding: "36px 48px",
  background: "linear-gradient(135deg, #0d100e 0%, #0a0a0a 55%, #0d1310 100%)",
  borderRadius: 40,
  fontFamily: "Pretendard",
};

async function renderCard(env, element, width = CARD_WIDTH, height = CARD_HEIGHT) {
  await ensureWasm();
  const fonts = await loadFonts(env);
  const svg = await satori(element, { width, height, fonts });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: width } });
  return resvg.render().asPng();
}

function crestNode(crestDataUri, size = 140, imgSize = 96) {
  return {
    type: "div",
    props: {
      style: {
        width: size,
        height: size,
        borderRadius: size / 2,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "radial-gradient(circle at 35% 30%, #ffffff 0%, #e4e9e6 70%)",
      },
      children: crestDataUri
        ? { type: "img", props: { src: crestDataUri, width: imgSize, height: imgSize, style: { objectFit: "contain" } } }
        : { type: "div", props: { style: { width: imgSize * 0.6, height: imgSize * 0.6, borderRadius: imgSize * 0.3, background: "#cfd6d2" } } },
    },
  };
}

function teamColumn(crestDataUri, teamName) {
  return {
    type: "div",
    props: {
      style: { flexShrink: 0, width: 200, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18 },
      children: [
        crestNode(crestDataUri),
        {
          type: "div",
          props: {
            style: { fontSize: 28, fontWeight: 700, color: "#ffffff", textTransform: "uppercase", textAlign: "center", lineHeight: 1.15 },
            children: teamName || "",
          },
        },
      ],
    },
  };
}

function pill(text, color) {
  return {
    type: "div",
    props: {
      style: {
        display: "flex",
        fontSize: 32,
        fontWeight: 700,
        color: "#ffffff",
        border: `3px solid ${color}`,
        borderRadius: 999,
        padding: "10px 28px",
        whiteSpace: "nowrap",
      },
      children: text,
    },
  };
}

// 실제 앱의 골 세리모니 팝업(frontend/style.css .goal-popup)과 같은 색·구도(좌: 엠블럼+팀명,
// 우: 배지+시간 pill / 선수명)를 옮긴 단일 팀 카드 - 골/실점/퇴장처럼 "한 팀의 한 선수"가
// 주인공인 이벤트에 재사용한다(badgeText/badgeColor로 GOAL!/RED CARD 등을 구분).
export async function renderGoalNotificationImage(env, { teamName, crestUrl, scorer, minute, badgeText = "GOAL!", badgeColor = ACCENT }) {
  const crestDataUri = await toDataUri(env, crestUrl);

  const element = {
    type: "div",
    props: {
      style: { ...CARD_STYLE_BASE, alignItems: "stretch", gap: 40, border: `6px solid ${badgeColor}` },
      children: [
        teamColumn(crestDataUri, teamName),
        {
          type: "div",
          props: {
            style: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center", gap: 22 },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 20 },
                  children: [
                    { type: "div", props: { style: { fontSize: 56, fontWeight: 700, color: badgeColor }, children: badgeText } },
                    ...(minute ? [pill(`${minute}'`, badgeColor)] : []),
                  ],
                },
              },
              {
                type: "div",
                props: {
                  style: { display: "flex", fontSize: 60, fontWeight: 700, color: "#ffffff", textTransform: "uppercase" },
                  children: scorer || teamName || "",
                },
              },
            ],
          },
        },
      ],
    },
  };

  return renderCard(env, element);
}

// 킥오프/하프타임/종료/골취소/라인업발표처럼 "두 팀 다" 나와야 하는 이벤트용 - 가운데 배지(예: "KICK
// OFF", "HT", "FT")와 좌우 팀(+선택적으로 스코어)을 보여준다.
export async function renderMatchStatusImage(
  env,
  { homeTeam, homeCrestUrl, awayTeam, awayCrestUrl, homeScore, awayScore, badgeText, badgeColor = ACCENT }
) {
  const [homeCrestDataUri, awayCrestDataUri] = await Promise.all([toDataUri(env, homeCrestUrl), toDataUri(env, awayCrestUrl)]);
  const hasScore = homeScore != null && awayScore != null;

  const element = {
    type: "div",
    props: {
      style: { ...CARD_STYLE_BASE, alignItems: "center", justifyContent: "space-between", border: `6px solid ${badgeColor}` },
      children: [
        teamColumn(homeCrestDataUri, homeTeam),
        {
          type: "div",
          props: {
            style: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16 },
            children: [
              {
                type: "div",
                props: {
                  style: {
                    display: "flex",
                    fontSize: 34,
                    fontWeight: 700,
                    color: badgeColor,
                    border: `3px solid ${badgeColor}`,
                    borderRadius: 999,
                    padding: "10px 32px",
                    letterSpacing: 2,
                  },
                  children: badgeText,
                },
              },
              ...(hasScore
                ? [{ type: "div", props: { style: { display: "flex", fontSize: 64, fontWeight: 700, color: "#ffffff" }, children: `${homeScore} - ${awayScore}` } }]
                : [{ type: "div", props: { style: { display: "flex", fontSize: 40, fontWeight: 700, color: "#ffffff" }, children: "VS" } }]),
            ],
          },
        },
        teamColumn(awayCrestDataUri, awayTeam),
      ],
    },
  };

  return renderCard(env, element);
}

// "공유용 결과 카드"(2026-11-10 추가) - 골 알림 카드와 같은 satori+resvg 파이프라인을 재사용하되,
// 더 큰 캔버스에 득점자 목록 + 내 승부예측까지 한 장에 담는다. 알림 이미지들과 달리 쿼리스트링이
// 아니라 matchId로 서버에서 데이터를 직접 조회해 만든다(routes/shareImage.js).
//
// 매치데이 원탭 공유 카드 "시안 B"(2027-01 지시서) - 프론트 홈 화면 매트 리디자인과 같은 배경색
// (#0a120f)으로 통일하고, 예정 경기(mode="pre")는 초록 테두리 대신 시안(#00d4ff) 테두리로 구분해서
// 결과 카드와 예고 카드를 한눈에 구별할 수 있게 한다. 이 카드 전용 배경이라 CARD_STYLE_BASE(골/상태
// 알림 등 다른 카드가 공유하는 어두운 회색 배경)는 그대로 두고 이 함수에서만 덮어쓴다.
const SHARE_CARD_WIDTH = 1000;
const SHARE_CARD_HEIGHT = 560;
const SHARE_CARD_BG = "linear-gradient(135deg, #0a120f 0%, #0a120f 55%, #0f1915 100%)";
const SHARE_BORDER_COLOR = { pre: "#00d4ff", post: ACCENT };

function scorerLine(g, align) {
  return {
    type: "div",
    props: {
      style: { display: "flex", fontSize: 20, color: "#c8cfcb", justifyContent: align === "right" ? "flex-end" : "flex-start", gap: 6 },
      // Pretendard 폰트엔 컬러 이모지 글리프가 없어서 satori+resvg 렌더링에선 "⚽"가 네모 박스(tofu)로
      // 나온다(2027-01 공유 카드 프리뷰에서 발견 - 공유 카드 기능 자체는 이전부터 있었지만 실제
      // 렌더링 결과를 이미지로 직접 본 건 이번이 처음이라 뒤늦게 발견됨) - 점 기호로 대체.
      children: `• ${g.scorer}${g.ownGoal ? "(자책)" : ""} ${g.minute}'`,
    },
  };
}

export async function renderShareCardImage(
  env,
  {
    mode = "post",
    competitionName,
    homeTeam,
    homeCrestUrl,
    awayTeam,
    awayCrestUrl,
    homeScore,
    awayScore,
    statusLabel,
    homeScorers = [],
    awayScorers = [],
    predictionLabel,
    kickoffLabel,
    shotXgLabel,
  }
) {
  const [homeCrestDataUri, awayCrestDataUri] = await Promise.all([toDataUri(env, homeCrestUrl), toDataUri(env, awayCrestUrl)]);
  const borderColor = SHARE_BORDER_COLOR[mode] || ACCENT;
  const hasScore = homeScore != null && awayScore != null;

  const centerChildren = hasScore
    ? [
        { type: "div", props: { style: { display: "flex", fontSize: 26, fontWeight: 700, color: borderColor, letterSpacing: 2 }, children: statusLabel || "FT" } },
        { type: "div", props: { style: { display: "flex", fontSize: 72, fontWeight: 700, color: "#ffffff" }, children: `${homeScore} - ${awayScore}` } },
      ]
    : [
        { type: "div", props: { style: { display: "flex", fontSize: 26, fontWeight: 700, color: borderColor, letterSpacing: 2 }, children: "KICK OFF" } },
        { type: "div", props: { style: { display: "flex", fontSize: 48, fontWeight: 700, color: "#ffffff" }, children: "VS" } },
        ...(kickoffLabel ? [{ type: "div", props: { style: { display: "flex", fontSize: 22, color: "#c8cfcb" }, children: kickoffLabel } }] : []),
      ];

  const element = {
    type: "div",
    props: {
      style: { ...CARD_STYLE_BASE, background: SHARE_CARD_BG, height: SHARE_CARD_HEIGHT, flexDirection: "column", gap: 20, border: `6px solid ${borderColor}` },
      children: [
        {
          type: "div",
          props: {
            style: { display: "flex", justifyContent: "center", fontSize: 22, fontWeight: 700, color: "#9fb0a8", letterSpacing: 1 },
            children: competitionName || "PITCH PRO",
          },
        },
        {
          type: "div",
          props: {
            style: { display: "flex", alignItems: "center", justifyContent: "space-between" },
            children: [
              teamColumn(homeCrestDataUri, homeTeam),
              {
                type: "div",
                props: {
                  style: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 10 },
                  children: centerChildren,
                },
              },
              teamColumn(awayCrestDataUri, awayTeam),
            ],
          },
        },
        ...(hasScore
          ? [
              {
                type: "div",
                props: {
                  style: { display: "flex", justifyContent: "space-between", padding: "0 20px", gap: 20 },
                  children: [
                    { type: "div", props: { style: { flex: 1, display: "flex", flexDirection: "column", gap: 8 }, children: homeScorers.map((g) => scorerLine(g, "left")) } },
                    { type: "div", props: { style: { flex: 1, display: "flex", flexDirection: "column", gap: 8 }, children: awayScorers.map((g) => scorerLine(g, "right")) } },
                  ],
                },
              },
            ]
          : []),
        ...(shotXgLabel
          ? [
              {
                type: "div",
                props: {
                  style: { display: "flex", justifyContent: "center", fontSize: 18, color: "#9fb0a8" },
                  children: shotXgLabel,
                },
              },
            ]
          : []),
        ...(predictionLabel
          ? [
              {
                type: "div",
                props: {
                  style: { display: "flex", justifyContent: "center", marginTop: "auto" },
                  children: pill(predictionLabel, borderColor),
                },
              },
            ]
          : []),
        {
          type: "div",
          props: {
            style: { display: "flex", justifyContent: "center", fontSize: 18, color: "#6b7a72", marginTop: predictionLabel ? 0 : "auto" },
            children: "originpitchpro.com",
          },
        },
      ],
    },
  };

  return renderCard(env, element, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT);
}

// 커리어 시뮬레이터 은퇴 요약 공유카드 - renderShareCardImage와 같은 satori+resvg 파이프라인을
// 재사용하되, 경기 결과 대신 가상 선수의 커리어 전체(최종 OVR/은퇴나이/거쳐온 구단/통산 기록/
// 트로피/국가대표 기록)를 한 장에 담는다.
const CAREER_CARD_WIDTH = 1000;
const CAREER_CARD_HEIGHT = 620;

function careerStatBlock(value, label) {
  return {
    type: "div",
    props: {
      style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 6 },
      children: [
        { type: "div", props: { style: { display: "flex", fontSize: 40, fontWeight: 700, color: "#ffffff" }, children: String(value) } },
        { type: "div", props: { style: { display: "flex", fontSize: 16, color: "#9fb0a8" }, children: label } },
      ],
    },
  };
}

export async function renderCareerShareCardImage(
  env,
  {
    name,
    jerseyNumber,
    nationalityFlag,
    position,
    finalAge,
    finalOvr,
    clubHistory = [],
    totalApps,
    totalGoals,
    totalAssists,
    trophies = [],
    nationalCaps,
    maxTransferFee = 0,
  }
) {
  const [nationalityCrestUri, ...clubCrestUris] = await Promise.all([
    toDataUri(env, nationalityFlag),
    ...clubHistory.slice(-6).map((c) => toDataUri(env, c.crestUrl)),
  ]);

  const trophyShown = trophies.slice(0, 8);
  const trophyOverflow = trophies.length - trophyShown.length;

  const element = {
    type: "div",
    props: {
      style: { ...CARD_STYLE_BASE, height: CAREER_CARD_HEIGHT, flexDirection: "column", gap: 18, border: `6px solid ${ACCENT}` },
      children: [
        {
          type: "div",
          props: {
            style: { display: "flex", alignItems: "center", justifyContent: "center", gap: 14 },
            children: [
              ...(nationalityCrestUri
                ? [{ type: "img", props: { src: nationalityCrestUri, width: 36, height: 36, style: { objectFit: "contain" } } }]
                : []),
              {
                type: "div",
                props: {
                  style: { display: "flex", fontSize: 36, fontWeight: 700, color: "#ffffff", textTransform: "uppercase" },
                  children: `#${jerseyNumber} ${name}`,
                },
              },
              {
                type: "div",
                props: {
                  style: { display: "flex", fontSize: 24, fontWeight: 700, color: ACCENT, border: `2px solid ${ACCENT}`, borderRadius: 999, padding: "4px 16px" },
                  children: position,
                },
              },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 4 },
            children: [
              { type: "div", props: { style: { display: "flex", fontSize: 96, fontWeight: 700, color: ACCENT }, children: String(finalOvr) } },
              { type: "div", props: { style: { display: "flex", fontSize: 22, color: "#c8cfcb" }, children: `은퇴 (나이 ${finalAge}세)` } },
            ],
          },
        },
        {
          type: "div",
          props: {
            style: { display: "flex", justifyContent: "center", alignItems: "center", gap: 10 },
            children: clubCrestUris.map((uri) => crestNode(uri, 70, 48)),
          },
        },
        {
          type: "div",
          props: {
            style: { display: "flex", justifyContent: "center", gap: 50 },
            children: [
              careerStatBlock(totalApps, "통산 출전"),
              careerStatBlock(totalGoals, "통산 득점"),
              careerStatBlock(totalAssists, "통산 도움"),
              ...(maxTransferFee > 0 ? [careerStatBlock(`${maxTransferFee}억`, "최고 이적료")] : []),
            ],
          },
        },
        ...(trophyShown.length
          ? [
              {
                type: "div",
                props: {
                  style: { display: "flex", justifyContent: "center", alignItems: "center", gap: 10, fontSize: 30 },
                  children: [trophyShown.map(() => "🏆").join(""), trophyOverflow > 0 ? ` +${trophyOverflow}` : ""].join(""),
                },
              },
            ]
          : []),
        ...(nationalCaps?.called
          ? [
              {
                type: "div",
                props: {
                  style: { display: "flex", justifyContent: "center" },
                  children: pill(`국가대표 ${nationalCaps.caps}캡 ${nationalCaps.goals}골 ${nationalCaps.assists}도움`, ACCENT),
                },
              },
            ]
          : []),
        {
          type: "div",
          props: {
            style: { display: "flex", justifyContent: "center", fontSize: 18, color: "#6b7a72", marginTop: "auto" },
            children: "PITCH PRO · 축구선수 인생",
          },
        },
      ],
    },
  };

  return renderCard(env, element, CAREER_CARD_WIDTH, CAREER_CARD_HEIGHT);
}

// 이적 소식용 - 선수명 + 이전팀 -> 이적팀(화살표) 구도.
export async function renderTransferImage(env, { playerName, fromTeam, fromCrestUrl, toTeam, toCrestUrl }) {
  const [fromCrestDataUri, toCrestDataUri] = await Promise.all([toDataUri(env, fromCrestUrl), toDataUri(env, toCrestUrl)]);

  const element = {
    type: "div",
    props: {
      style: { ...CARD_STYLE_BASE, flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 26, border: `6px solid ${ACCENT}` },
      children: [
        { type: "div", props: { style: { display: "flex", fontSize: 50, fontWeight: 700, color: "#ffffff", textTransform: "uppercase" }, children: playerName || "" } },
        {
          type: "div",
          props: {
            style: { display: "flex", alignItems: "center", gap: 36 },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 12 },
                  children: [crestNode(fromCrestDataUri, 110, 76), { type: "div", props: { style: { fontSize: 24, fontWeight: 400, color: "#c8cfcb" }, children: fromTeam || "" } }],
                },
              },
              { type: "div", props: { style: { display: "flex", fontSize: 48, fontWeight: 700, color: ACCENT }, children: "→" } },
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 12 },
                  children: [crestNode(toCrestDataUri, 110, 76), { type: "div", props: { style: { fontSize: 24, fontWeight: 700, color: "#ffffff" }, children: toTeam || "" } }],
                },
              },
            ],
          },
        },
      ],
    },
  };

  return renderCard(env, element);
}
