// 3D 工作室：等距视角的虚拟办公室。
//
// 调度员（调度）坐镇中央调度台，调研 / 写作 / 开发 / 运营 / 质检
// 五个工种各有按工作区分的工位（调研多屏+资料、写作书籍台灯、
// 开发双屏代码、运营日历看板电话、质检清单红笔），屏幕内容与
// 桌上文件堆随真实子任务状态变化（忙碌/排队/待验收/受阻/待机）。
// 办公室按真实企业布置：玻璃会议室（长桌、投影屏、白板）、茶水间
// （咖啡机、饮水机、吧台高脚凳、零食架）、前台接待、打印区、
// 文件柜与书架、绿植墙、公告栏与企业文化墙、休息沙发区、时钟。
// 员工是精致现代职场卡通风（自然比例、衬衫西装感、不同发型与
// 服装配色、工种配饰），有关节可走动。行为按真实企业节奏：
// 定期召集空闲员工进会议室围坐开会（投影亮起、轮流发言气泡讨论
// 当前真实任务，无任务时开晨会/周会式简短讨论，散会回工位）；
// 平时茶水间接水聊天、串工位讨论、打印文件、沙发休息；有真实
// 任务时优先干活，开会不打断受阻上报。没有任务就如实显示空闲/0。
//
// 玩法（借鉴 AI 团队办公室、原创实现）：点任意员工，他快步走到
// 调度台前站好听令，同时打开预选该工种的派单面板，点调度员 总
// 派单，点工位看详情；员工走道相遇会停下打招呼冒气泡、侧身让路，
// 串工位递咖啡/文件，茶水间与休闲角偶遇聊天；沙发休闲角 + 阳光
// 休闲角（凉棚/扶手椅/书架/落地灯/绿植）供员工轮换看书喝咖啡；
// 头顶标签与成员卡实时显示动态（听令路上/开会中/递咖啡/干活中/
// 受阻），与真实任务状态一致；视角全景/飞到员工/双击跟随。
// 拖动旋转、滚轮/双指缩放；可切换 2D 列表降级，
// prefers-reduced-motion 时小人静坐工位、停掉所有动画，页面不可
// 见时暂停渲染。

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { Archive, Bot, Box, ClipboardList, List, LocateFixed, MousePointerClick, Send } from "lucide-react";

export type StudioDept = {
  id: string;
  /** Trade label shown on the person, sign and lists （调度/调研/…). */
  name: string;
  /** One-character badge for the trade. */
  glyph: string;
  lead: string;
  floor: string;
  duty: string;
  color: string;
  statusLabel: string;
  busy: boolean;
  blocked: boolean;
  doingTitle: string | null;
  queued: number;
  blockedCount: number;
  done: number;
  /** Done subtasks whose task is waiting for the owner's review. */
  review: number;
  /** Done subtasks whose task has been accepted/delivered. */
  deliveredDone: number;
};

type Counts = { active: number; review: number; delivered: number; automation: number; blocked: number; attention: number };

/** What a scene object opens in the studio drawer. `summon:<id>` is a
 *  click on the employee themself: they walk to the dispatch desk and
 *  stand ready while the dispatch panel opens preselected to their trade. */
export type StudioAction =
  | "dispatch"
  | "board"
  | "archive"
  | "automation"
  | `dept:${string}`
  | `summon:${string}`;

/* Zone layout on the office floor. Camera looks in from (+x, +z), so the
   back wall is -z and the left wall is -x; front/right stay open like a
   diorama. Each zone group is rotated slightly toward the centre. */
const ZONES: Record<string, { x: number; z: number; rotY: number; side: 1 | -1 }> = {
  coordinator: { x: 0, z: -2.0, rotY: 0, side: 1 },
  research: { x: -9.6, z: -5.8, rotY: 0.07, side: 1 },
  content: { x: 9.6, z: -5.8, rotY: -0.07, side: -1 },
  dev: { x: -9.6, z: 4.4, rotY: 0.07, side: 1 },
  ops: { x: 9.6, z: 4.4, rotY: -0.07, side: -1 },
  qa: { x: 0, z: 7.4, rotY: 0, side: 1 },
};

const SKIN = ["#f2c9a4", "#e8b48c", "#d99e73", "#f6d3ae", "#c98a5e", "#eebd97"];
const HAIR = ["#2b2118", "#17130f", "#4a3220", "#241a12", "#5b4632", "#100d0a"];

function mat(color: string, roughness = 0.75, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function roundedBox(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  radius = 0.04,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(radius, h / 2.01)), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function box(
  w: number,
  h: number,
  d: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function cylinder(
  rTop: number,
  rBottom: number,
  h: number,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  segments = 24,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, segments), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function ball(r: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(r, r < 0.12 ? 18 : 28, r < 0.12 ? 12 : 20),
    material,
  );
  mesh.position.set(x, y, z);
  mesh.castShadow = r >= 0.09;
  return mesh;
}

function capsule(r: number, length: number, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(r, length, 8, 16), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  return mesh;
}

function canvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) draw(ctx, w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  return texture;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Trade pill floating above an employee's head: trade name on top,
 *  live activity （听令路上 / 开会中 / 递咖啡 / 干活中 / 受阻…） below.
 *  Hi-res canvas, redrawn only when the activity actually changes. */
function makeNameLabel(
  name: string,
  color: string,
): { sprite: THREE.Sprite; draw: (activity: string, tone: string) => void } {
  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 288;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const draw = (activity: string, tone: string) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.97)";
    roundRectPath(ctx, 10, 14, w - 20, h - 28, 72);
    ctx.fill();
    ctx.strokeStyle = "rgba(17,17,17,0.28)";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(96, 104, 36, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111111";
    ctx.font = "800 92px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, 158, 108);
    ctx.fillStyle = tone;
    ctx.beginPath();
    ctx.arc(96, 216, 17, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#3f4750";
    ctx.font = "700 60px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    const text = activity.length > 9 ? `${activity.slice(0, 9)}…` : activity;
    ctx.fillText(text, 132, 220);
    texture.needsUpdate = true;
  };
  draw("待命", "#b9b2a2");
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.set(2.3, 0.86, 1);
  sprite.renderOrder = 10;
  return { sprite, draw };
}

/** Red exclamation badge shown over a blocked employee's head. */
function alertSprite(): THREE.Sprite {
  const texture = canvasTexture(256, 256, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 104, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 14;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 150px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("!", w / 2, h / 2 + 8);
  });
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.set(0.62, 0.62, 1);
  sprite.renderOrder = 12;
  sprite.visible = false;
  return sprite;
}

/** Floating entrance label above a functional scene object (task wall,
 *  archive, automation robot...). Text redraws when real counts change. */
function actionPill(color: string): { sprite: THREE.Sprite; draw: (text: string) => void } {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 256;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const draw = (text: string) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(17,17,17,0.92)";
    roundRectPath(ctx, 14, 26, canvas.width - 28, canvas.height - 52, 102);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(124, canvas.height / 2, 40, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 88px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 208, canvas.height / 2 + 4);
    texture.needsUpdate = true;
  };
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.set(3.9, 0.78, 1);
  sprite.renderOrder = 11;
  return { sprite, draw };
}

/** Flat text sign for rooms / areas （会议室 / 茶水间 / 前台 …). */
function textSign(
  text: string,
  w: number,
  h: number,
  opts: { bg?: string; fg?: string; fontPx?: number } = {},
): THREE.Mesh {
  const texture = canvasTexture(1024, Math.max(128, Math.round((1024 * h) / w)), (ctx, cw, ch) => {
    ctx.clearRect(0, 0, cw, ch);
    if (opts.bg) {
      ctx.fillStyle = opts.bg;
      roundRectPath(ctx, 8, 8, cw - 16, ch - 16, 42);
      ctx.fill();
    }
    ctx.fillStyle = opts.fg ?? "#14532d";
    ctx.font = `800 ${opts.fontPx ?? 150}px 'PingFang SC', 'Microsoft YaHei', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cw / 2, ch / 2 + 6);
  });
  return new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, side: THREE.DoubleSide }),
  );
}

/** A potted plant: terracotta pot + layered leaves. */
function plant(scale = 1, potColor = "#b4653f"): THREE.Group {
  const group = new THREE.Group();
  group.add(cylinder(0.3, 0.23, 0.44, mat(potColor, 0.85), 0, 0.22, 0));
  group.add(cylinder(0.32, 0.32, 0.08, mat(potColor, 0.85), 0, 0.45, 0));
  group.add(cylinder(0.035, 0.05, 0.55, mat("#5b4632", 0.9), 0, 0.72, 0));
  const leafColors = ["#2e7d46", "#3c9957", "#256b3a", "#48a866"];
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    const leaf = ball(0.3, mat(leafColors[i % leafColors.length] ?? "#2e7d46", 0.8));
    leaf.scale.set(0.45, 1.15, 0.16);
    const tilt = 0.55 + (i % 3) * 0.18;
    leaf.position.set(Math.cos(angle) * 0.24, 1.18 + (i % 3) * 0.13, Math.sin(angle) * 0.24);
    leaf.rotation.set(Math.sin(angle) * tilt, 0, -Math.cos(angle) * tilt);
    group.add(leaf);
  }
  group.scale.setScalar(scale);
  return group;
}

type EmployeeRig = {
  /** Root at floor level; position/yaw are driven by the agent system. */
  group: THREE.Group;
  /** Upper body + hips; y offset lowers when sitting, bobs when walking. */
  body: THREE.Group;
  head: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  elbowL: THREE.Group;
  elbowR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  kneeL: THREE.Group;
  kneeR: THREE.Group;
  torso: THREE.Mesh;
  book: THREE.Group;
  mug: THREE.Group;
  /** Trade prop in hand (magnifier / pencil / megaphone / clipboard). */
  prop: THREE.Group | null;
  phase: number;
};

/** Office chair that stays at the desk while its owner walks around. */
function chairUnit(accent = "#3f4a56"): THREE.Group {
  const group = new THREE.Group();
  const chairMat = mat("#3f4a56", 0.65);
  group.add(roundedBox(0.95, 0.14, 0.9, chairMat, 0, 0.68, 0.02, 0.06));
  const chairBack = roundedBox(0.9, 1.0, 0.14, chairMat, 0, 1.22, -0.45, 0.06);
  chairBack.rotation.x = 0.1;
  group.add(chairBack);
  group.add(roundedBox(0.62, 0.16, 0.1, chairMat, 0, 1.82, -0.5, 0.05)); // headrest
  group.add(box(0.66, 0.07, 0.03, mat(accent, 0.55), 0, 1.42, -0.53)); // trade stripe
  for (const side of [-1, 1]) {
    group.add(roundedBox(0.11, 0.07, 0.58, chairMat, side * 0.54, 0.98, 0.02, 0.03));
    group.add(box(0.07, 0.26, 0.07, chairMat, side * 0.54, 0.84, -0.18));
  }
  group.add(cylinder(0.06, 0.06, 0.55, mat("#8b9099", 0.35, 0.8), 0, 0.34, -0.05));
  group.add(cylinder(0.48, 0.52, 0.07, chairMat, 0, 0.05, -0.05));
  return group;
}

/**
 * Modern workplace cartoon employee, standing and facing +z: natural
 * proportions, blazer + shirt + tie/scarf + ID lanyard, distinct
 * hairstyle and outfit palette per person, and a trade prop
 * （调度耳麦 / 调研放大镜+眼镜 / 写作贝雷帽+铅笔 / 开发耳机 /
 * 运营帽子+喇叭 / 质检检查牌+记录板）. The agent system poses it
 * every frame — walking (arm swing, leg stride, body bob), standing,
 * seated at a desk typing, or seated in a meeting speaking/listening.
 * Standing height ~2.5 units.
 */
const OUTFITS = [
  { blazer: "#23272e", shirt: "#f7f5ef", trousers: "#1c1c1e", shoes: "#3a2a1c" }, // coordinator suit
  { blazer: "#1f3a5f", shirt: "#eef4fb", trousers: "#334155", shoes: "#5b3a24" }, // 调研 navy
  { blazer: "#5b3a4a", shirt: "#fdf3ec", trousers: "#4a3b47", shoes: "#2b2118" }, // 写作 plum
  { blazer: "#24505c", shirt: "#e8f4f2", trousers: "#263238", shoes: "#f7f5ef" }, // 开发 teal
  { blazer: "#14532d", shirt: "#f0f7ee", trousers: "#3f4a3a", shoes: "#f7f5ef" }, // 运营 green
  { blazer: "#6d2438", shirt: "#fdf0f2", trousers: "#3d2b33", shoes: "#2b2118" }, // 质检 burgundy
];

function employee(index: number, tradeColor: string, tradeId: string): EmployeeRig {
  const isCoordinator = tradeId === "coordinator";
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const skin = mat(SKIN[index % SKIN.length] ?? "#f2c9a4", 0.55);
  const hair = mat(HAIR[index % HAIR.length] ?? "#2b2118", 0.92);
  const outfit = OUTFITS[index % OUTFITS.length] ?? { blazer: "#374151", shirt: "#f7f5ef", trousers: "#263238", shoes: "#2b2118" };
  const blazer = mat(outfit.blazer, 0.85);
  const shirtMat = mat(outfit.shirt, 0.8);
  const trousers = mat(outfit.trousers, 0.88);
  const shoeMat = mat(outfit.shoes, 0.6);
  const accent = mat(isCoordinator ? "#166534" : tradeColor, 0.6);
  const torus = (
    r: number,
    tube: number,
    material: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    arc = Math.PI * 2,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 12, 36, arc), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    return mesh;
  };

  // Legs pivoting at the hips, knees halfway down (slim trousers)
  const makeLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group } => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.155, 1.12, 0);
    hip.add(capsule(0.125, 0.24, trousers, 0, -0.24, 0));
    const knee = new THREE.Group();
    knee.position.set(0, -0.48, 0);
    knee.add(capsule(0.1, 0.28, trousers, 0, -0.25, 0));
    knee.add(capsule(0.085, 0.06, shirtMat, 0, -0.47, 0)); // sock / cuff
    knee.add(roundedBox(0.19, 0.12, 0.4, shoeMat, 0, -0.59, 0.07, 0.05));
    knee.add(roundedBox(0.2, 0.045, 0.42, mat("#ffffff", 0.7), 0, -0.645, 0.07, 0.02));
    hip.add(knee);
    body.add(hip);
    return { hip, knee };
  };
  const legL = makeLeg(-1);
  const legR = makeLeg(1);

  // Hips + blazer torso with shirt front, lapels, tie/scarf, ID badge
  const hips = capsule(0.27, 0.12, trousers, 0, 1.13, 0);
  hips.scale.set(1.1, 0.85, 0.86);
  body.add(hips);
  const belt = cylinder(0.3, 0.31, 0.09, mat("#26282d", 0.7), 0, 1.25, 0);
  belt.scale.set(1.08, 1, 0.84);
  body.add(belt);
  body.add(roundedBox(0.13, 0.08, 0.03, mat("#c9a227", 0.35, 0.7), 0, 1.25, 0.26, 0.01));
  const torso = capsule(0.3, 0.26, blazer, 0, 1.46, 0);
  torso.scale.set(1.14, 1, 0.84);
  body.add(torso);
  // Shirt V + lapels
  body.add(roundedBox(0.26, 0.52, 0.05, shirtMat, 0, 1.52, 0.235, 0.03));
  for (const side of [-1, 1]) {
    const lapel = roundedBox(0.13, 0.44, 0.04, blazer, side * 0.17, 1.56, 0.25, 0.02);
    lapel.rotation.z = side * 0.32;
    body.add(lapel);
  }
  if (index % 2 === 0) {
    // Tie in the trade colour
    body.add(roundedBox(0.09, 0.4, 0.035, accent, 0, 1.47, 0.27, 0.015));
    body.add(ball(0.045, accent, 0, 1.7, 0.26));
  } else {
    // Scarf / collar accent
    const scarf = torus(0.17, 0.045, accent, 0, 1.74, 0.03);
    scarf.rotation.x = Math.PI / 2.25;
    scarf.scale.set(1, 0.85, 1);
    body.add(scarf);
  }
  body.add(ball(0.032, mat("#c9ccd2", 0.4, 0.6), 0.14, 1.32, 0.26));
  body.add(roundedBox(0.11, 0.05, 0.03, accent, -0.2, 1.62, 0.24, 0.01)); // pocket square
  // ID lanyard + badge card
  for (const side of [-1, 1]) {
    const strap = cylinder(0.014, 0.014, 0.34, accent, side * 0.07, 1.58, 0.27);
    strap.rotation.z = side * 0.38;
    body.add(strap);
  }
  body.add(roundedBox(0.15, 0.2, 0.025, mat("#ffffff", 0.55), 0, 1.36, 0.29, 0.02));
  body.add(box(0.15, 0.055, 0.028, accent, 0, 1.43, 0.29));
  body.add(cylinder(0.1, 0.115, 0.2, skin, 0, 1.86, 0)); // neck

  // Arms pivoting at the shoulders, elbows halfway down
  const makeArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.4, 1.7, 0);
    shoulder.add(ball(0.135, blazer, 0, -0.02, 0));
    shoulder.add(capsule(0.105, 0.22, blazer, 0, -0.2, 0));
    const elbow = new THREE.Group();
    elbow.position.set(0, -0.42, 0);
    elbow.add(capsule(0.095, 0.05, shirtMat, 0, -0.03, 0)); // shirt cuff
    elbow.add(capsule(0.088, 0.2, blazer, 0, -0.19, 0));
    elbow.add(ball(0.105, skin, 0, -0.4, 0.01));
    shoulder.add(elbow);
    shoulder.rotation.z = side * 0.07;
    body.add(shoulder);
    return { shoulder, elbow };
  };
  const armL = makeArm(-1);
  const armR = makeArm(1);

  // Head: natural oval face, distinct hairstyle per person
  const head = new THREE.Group();
  head.position.set(0, 2.16, 0);
  const skull = ball(0.345, skin);
  skull.scale.set(0.94, 1.06, 0.97);
  head.add(skull);
  for (const side of [-1, 1]) {
    const ear = ball(0.085, skin, side * 0.325, -0.02, 0);
    ear.scale.set(0.5, 1, 0.72);
    head.add(ear);
  }
  const hairCap = ball(0.355, hair, 0, 0.085, -0.055);
  hairCap.scale.set(0.97, 1.0, 0.99);
  head.add(hairCap);
  const style = index % 6;
  if (style === 0) {
    // Side-part sweep
    const sweep = ball(0.16, hair, 0.05, 0.24, 0.2);
    sweep.scale.set(1.85, 0.55, 0.75);
    sweep.rotation.z = -0.14;
    head.add(sweep);
  } else if (style === 1) {
    // Bun + centre fringe
    head.add(ball(0.15, hair, 0, 0.42, -0.2));
    const fringe = ball(0.15, hair, 0, 0.25, 0.21);
    fringe.scale.set(1.7, 0.5, 0.7);
    head.add(fringe);
  } else if (style === 2) {
    // Bob: side panels to the jaw
    for (const side of [-1, 1]) {
      const panel = capsule(0.11, 0.3, hair, side * 0.3, -0.1, -0.02);
      panel.scale.set(0.75, 1, 1.05);
      head.add(panel);
    }
    const fringe = ball(0.15, hair, 0, 0.26, 0.2);
    fringe.scale.set(1.75, 0.5, 0.72);
    head.add(fringe);
  } else if (style === 3) {
    // Short crop
    const crop = ball(0.15, hair, 0, 0.3, 0.14);
    crop.scale.set(1.8, 0.45, 0.9);
    head.add(crop);
  } else if (style === 4) {
    // Ponytail
    const tail = capsule(0.1, 0.36, hair, 0, -0.05, -0.38);
    tail.rotation.x = 0.3;
    head.add(tail);
    head.add(ball(0.07, accent, 0, 0.24, -0.3));
    const fringe = ball(0.15, hair, -0.04, 0.25, 0.21);
    fringe.scale.set(1.7, 0.5, 0.7);
    fringe.rotation.z = 0.12;
    head.add(fringe);
  } else {
    // Wavy top
    for (let i = 0; i < 5; i++) {
      const wave = ball(0.115, hair, -0.22 + i * 0.11, 0.32 + (i % 2) * 0.045, 0.1);
      wave.scale.set(1, 0.8, 1);
      head.add(wave);
    }
  }
  const eyeMat = mat("#1c1a17", 0.3);
  for (const side of [-1, 1]) {
    const eye = ball(0.038, eyeMat, side * 0.118, 0.015, 0.315);
    eye.scale.set(0.85, 1.25, 0.5);
    head.add(eye);
    head.add(ball(0.013, mat("#ffffff", 0.25), side * 0.118 + 0.014, 0.04, 0.345));
    const brow = roundedBox(0.105, 0.024, 0.024, hair, side * 0.12, 0.125, 0.32, 0.01);
    brow.rotation.z = side * -0.1;
    head.add(brow);
    const blush = ball(0.05, mat("#eeb39d", 0.85), side * 0.2, -0.11, 0.27);
    blush.scale.set(1, 0.5, 0.32);
    head.add(blush);
  }
  head.add(ball(0.035, skin, 0, -0.065, 0.335)); // nose
  const smile = torus(0.075, 0.016, mat("#8a5a3b", 0.55), 0, -0.135, 0.305, Math.PI);
  smile.rotation.z = Math.PI;
  head.add(smile);

  // Trade headwear / eyewear
  if (tradeId === "coordinator") {
    const headset = mat("#166534", 0.55);
    head.add(torus(0.375, 0.035, headset, 0, 0.05, 0, Math.PI));
    for (const side of [-1, 1]) {
      head.add(roundedBox(0.13, 0.22, 0.19, headset, side * 0.35, -0.02, 0, 0.06));
    }
    const boom = cylinder(0.02, 0.02, 0.36, headset, 0.26, -0.16, 0.2);
    boom.rotation.set(0.55, 0, 1.05);
    head.add(boom);
    head.add(ball(0.048, mat("#26282d", 0.5), 0.13, -0.21, 0.32));
  } else if (tradeId === "research") {
    const frame = mat("#374151", 0.45);
    for (const side of [-1, 1]) {
      head.add(torus(0.105, 0.016, frame, side * 0.122, 0.02, 0.325));
      const temple = cylinder(0.013, 0.013, 0.32, frame, side * 0.24, 0.06, 0.17);
      temple.rotation.x = Math.PI / 2;
      head.add(temple);
    }
    head.add(box(0.09, 0.02, 0.02, frame, 0, 0.055, 0.335));
  } else if (tradeId === "content") {
    const beret = ball(0.27, accent, -0.06, 0.33, -0.02);
    beret.scale.set(1.18, 0.38, 1.05);
    beret.rotation.z = 0.12;
    head.add(beret);
    head.add(cylinder(0.028, 0.028, 0.1, accent, -0.06, 0.45, -0.02));
  } else if (tradeId === "dev") {
    const phones = mat("#26282d", 0.55);
    head.add(torus(0.385, 0.045, phones, 0, 0.06, 0, Math.PI));
    for (const side of [-1, 1]) {
      head.add(roundedBox(0.15, 0.27, 0.22, phones, side * 0.36, -0.02, 0, 0.07));
      head.add(roundedBox(0.05, 0.19, 0.16, accent, side * 0.43, -0.02, 0, 0.03));
    }
  } else if (tradeId === "ops") {
    const cap = ball(0.365, accent, 0, 0.19, -0.03);
    cap.scale.set(1, 0.58, 1);
    head.add(cap);
    const brim = roundedBox(0.44, 0.05, 0.3, accent, 0, 0.2, 0.37, 0.03);
    brim.rotation.x = -0.08;
    head.add(brim);
    head.add(ball(0.05, shirtMat, 0, 0.42, -0.03));
  } else if (tradeId === "qa") {
    const band = torus(0.355, 0.04, accent, 0, 0.19, 0);
    band.rotation.x = Math.PI / 2;
    band.scale.set(1, 0.94, 1);
    head.add(band);
    head.add(roundedBox(0.19, 0.19, 0.04, mat("#ffffff", 0.6), 0, 0.19, 0.34, 0.04));
    const checkMat = mat("#166534", 0.55);
    const checkA = roundedBox(0.04, 0.1, 0.025, checkMat, -0.035, 0.165, 0.37, 0.015);
    checkA.rotation.z = -0.65;
    head.add(checkA);
    const checkB = roundedBox(0.04, 0.16, 0.025, checkMat, 0.035, 0.2, 0.37, 0.015);
    checkB.rotation.z = 0.65;
    head.add(checkB);
  }
  body.add(head);

  // Props shown only for matching idle activities: a book while reading
  // at the shelf, a mug in the right hand while in the tea room.
  const book = new THREE.Group();
  book.position.set(0, 1.34, 0.44);
  book.rotation.x = -0.55;
  const leftPage = roundedBox(0.32, 0.44, 0.035, mat("#ffffff", 0.85), -0.16, 0, 0.012, 0.01);
  leftPage.rotation.y = 0.32;
  const rightPage = roundedBox(0.32, 0.44, 0.035, mat("#ffffff", 0.85), 0.16, 0, 0.012, 0.01);
  rightPage.rotation.y = -0.32;
  book.add(roundedBox(0.68, 0.48, 0.03, accent, 0, 0, -0.015, 0.01));
  book.add(leftPage);
  book.add(rightPage);
  book.visible = false;
  body.add(book);

  const mug = new THREE.Group();
  mug.position.set(0, -0.42, 0.06);
  mug.add(cylinder(0.085, 0.07, 0.18, accent, 0, 0, 0));
  const mugHandle = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.017, 8, 16, Math.PI), accent);
  mugHandle.position.set(0.095, 0, 0);
  mugHandle.rotation.z = -Math.PI / 2;
  mugHandle.castShadow = true;
  mug.add(mugHandle);
  mug.visible = false;
  armR.elbow.add(mug);

  // Trade prop carried in hand; hidden while reading / drinking.
  let prop: THREE.Group | null = null;
  if (tradeId === "research") {
    prop = new THREE.Group();
    prop.position.set(0, -0.42, 0.08);
    prop.rotation.x = -0.35;
    const handle = cylinder(0.032, 0.037, 0.34, mat("#8a5a3b", 0.7), 0, -0.1, 0);
    handle.rotation.z = 0.25;
    prop.add(handle);
    prop.add(torus(0.175, 0.034, mat("#374151", 0.45), 0.05, 0.18, 0.02));
    const glass = new THREE.Mesh(
      new THREE.CircleGeometry(0.152, 32),
      new THREE.MeshStandardMaterial({
        color: "#bae6fd",
        roughness: 0.15,
        transparent: true,
        opacity: 0.38,
      }),
    );
    glass.position.set(0.05, 0.18, 0.02);
    prop.add(glass);
    armR.elbow.add(prop);
  } else if (tradeId === "content") {
    prop = new THREE.Group();
    prop.position.set(0, -0.42, 0.06);
    prop.rotation.set(-0.3, 0, -0.5);
    prop.add(cylinder(0.05, 0.05, 0.58, mat("#f59e0b", 0.65), 0, 0.12, 0, 6));
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.16, 16), mat("#f2d5ae", 0.8));
    tip.position.y = 0.49;
    tip.castShadow = true;
    prop.add(tip);
    prop.add(ball(0.026, mat("#26282d", 0.5), 0, 0.57, 0));
    prop.add(cylinder(0.053, 0.053, 0.07, mat("#c9ccd2", 0.35, 0.7), 0, -0.22, 0));
    prop.add(cylinder(0.05, 0.05, 0.1, mat("#f9a8d4", 0.8), 0, -0.3, 0));
    armR.elbow.add(prop);
  } else if (tradeId === "ops") {
    prop = new THREE.Group();
    prop.position.set(0, -0.42, 0.1);
    prop.rotation.x = -0.25;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.46, 32, 1, true), accent);
    cone.rotation.x = -Math.PI / 2;
    cone.position.z = 0.18;
    cone.castShadow = true;
    prop.add(cone);
    prop.add(torus(0.22, 0.032, shirtMat, 0, 0, 0.41));
    prop.add(cylinder(0.065, 0.085, 0.15, mat("#26282d", 0.55), 0, 0, -0.08));
    const grip = roundedBox(0.065, 0.22, 0.065, mat("#26282d", 0.55), 0, -0.15, 0.02, 0.03);
    grip.rotation.x = 0.25;
    prop.add(grip);
    armR.elbow.add(prop);
  } else if (tradeId === "qa") {
    prop = new THREE.Group();
    prop.position.set(-0.04, -0.42, 0.14);
    prop.rotation.set(-0.35, 0, 0.14);
    prop.add(roundedBox(0.44, 0.58, 0.05, mat("#a97c50", 0.8), 0, 0.08, 0, 0.03));
    prop.add(roundedBox(0.36, 0.48, 0.025, mat("#ffffff", 0.85), 0, 0.06, 0.04, 0.015));
    prop.add(roundedBox(0.18, 0.08, 0.045, mat("#8b9099", 0.35, 0.7), 0, 0.37, 0.045, 0.02));
    const checkMat = mat("#166534", 0.55);
    const checkA = roundedBox(0.055, 0.16, 0.03, checkMat, -0.055, 0.02, 0.065, 0.02);
    checkA.rotation.z = -0.65;
    prop.add(checkA);
    const checkB = roundedBox(0.055, 0.25, 0.03, checkMat, 0.055, 0.08, 0.065, 0.02);
    checkB.rotation.z = 0.65;
    prop.add(checkB);
    armL.elbow.add(prop);
  }

  return {
    group,
    body,
    head,
    armL: armL.shoulder,
    armR: armR.shoulder,
    elbowL: armL.elbow,
    elbowR: armR.elbow,
    legL: legL.hip,
    legR: legR.hip,
    kneeL: legL.knee,
    kneeR: legR.knee,
    torso,
    book,
    mug,
    prop,
    phase: index * 1.7,
  };
}

/** Live desk visuals the scene refreshes when real task state changes. */
export type DeskVisual = {
  draw: (dept: StudioDept) => void;
  setPile: (layers: number) => void;
};

/** Monitor content per trade, driven by the real subtask state:
 *  busy shows the current work, blocked goes red, queued/review show
 *  their counts, idle shows standby. Body pattern differs by trade —
 *  调研 charts, 写作 document, 开发 code, 运营 calendar/kanban,
 *  质检 checklist, 调度 dashboard. */
function drawTradeScreen(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dept: StudioDept,
  variant: number,
) {
  const light = dept.id === "content" || dept.id === "ops" || dept.id === "qa";
  ctx.fillStyle = dept.blocked ? "#2a1214" : light ? "#fdfcf8" : "#10151c";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = dept.blocked ? "#dc2626" : dept.color;
  ctx.fillRect(0, 0, w, 54);
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 30px 'PingFang SC', 'Microsoft YaHei', sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const status = dept.blocked
    ? "⚠ 受阻 · 需负责人决定"
    : dept.busy
      ? `进行中${dept.doingTitle ? ` · ${dept.doingTitle.slice(0, 11)}` : ""}`
      : dept.queued > 0
        ? `排队 ${dept.queued} 项`
        : dept.review > 0
          ? `待验收 ${dept.review} 项`
          : "待机 · 空闲";
  ctx.fillText(`${dept.name} · ${status}`, 22, 29);
  ctx.beginPath();
  ctx.arc(w - 34, 27, 11, 0, Math.PI * 2);
  ctx.fillStyle = dept.blocked ? "#ffffff" : dept.busy ? "#4ade80" : "rgba(255,255,255,0.55)";
  ctx.fill();

  let seed = 17 + variant * 131 + dept.id.length * 57;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  const ink = light ? "rgba(17,17,17,0.55)" : "rgba(255,255,255,0.62)";
  const bar = (x: number, y: number, bw: number, color: string, bh = 13) => {
    ctx.fillStyle = color;
    roundRectPath(ctx, x, y, bw, bh, 6);
    ctx.fill();
  };
  if (dept.id === "research") {
    // Bar chart + trend line + source rows
    for (let i = 0; i < 6; i++) {
      const bh = 46 + rand() * 110;
      ctx.fillStyle = i % 2 ? dept.color : "rgba(255,255,255,0.5)";
      roundRectPath(ctx, 42 + i * 52, 238 - bh, 34, bh, 6);
      ctx.fill();
    }
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(42, 190);
    ctx.lineTo(150, 150);
    ctx.lineTo(250, 168);
    ctx.lineTo(350, 104);
    ctx.stroke();
    for (let row = 0; row < 3; row++) bar(392, 92 + row * 44, 70 + rand() * 40, ink);
    bar(42, 262, 300, ink);
    bar(42, 288, 210, ink);
  } else if (dept.id === "content") {
    // Document page with title, paragraphs, image block
    bar(150, 82, 212, dept.color, 22);
    for (let row = 0; row < 6; row++) {
      bar(56, 132 + row * 27, row === 5 ? 180 : 400 - rand() * 60, ink, 11);
    }
    ctx.fillStyle = "rgba(0,0,0,0.08)";
    roundRectPath(ctx, 356, 226, 104, 66, 8);
    ctx.fill();
    ctx.fillStyle = dept.color;
    ctx.beginPath();
    ctx.arc(388, 248, 13, 0, Math.PI * 2);
    ctx.fill();
  } else if (dept.id === "dev") {
    // Code lines with syntax colours + terminal strip
    const codeColors = ["#7dd3fc", "#4ade80", "#fbbf24", "#f9a8d4", "rgba(255,255,255,0.65)"];
    for (let row = 0; row < 7; row++) {
      const indent = (row % 3) * 38;
      bar(34 + indent, 80 + row * 27, 60 + rand() * 90, codeColors[row % codeColors.length] ?? ink, 12);
      bar(120 + indent + rand() * 40, 80 + row * 27, 90 + rand() * 150, ink, 12);
    }
    ctx.fillStyle = "rgba(74,222,128,0.16)";
    ctx.fillRect(0, 272, w, 48);
    bar(34, 290, 190, "#4ade80", 12);
    bar(240, 290, 90, ink, 12);
  } else if (dept.id === "ops") {
    // Calendar grid with marked days + reminder rows
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 7; c++) {
        const marked = rand() > 0.72;
        ctx.fillStyle = marked ? dept.color : "rgba(0,0,0,0.07)";
        roundRectPath(ctx, 36 + c * 42, 78 + r * 42, 34, 34, 7);
        ctx.fill();
      }
    }
    for (let row = 0; row < 4; row++) {
      ctx.fillStyle = row === 0 ? "#dc2626" : dept.color;
      ctx.beginPath();
      ctx.arc(368, 94 + row * 48, 9, 0, Math.PI * 2);
      ctx.fill();
      bar(390, 88 + row * 48, 70 + rand() * 30, ink, 12);
    }
  } else if (dept.id === "qa") {
    // Checklist with green ticks and one red mark
    for (let row = 0; row < 5; row++) {
      const y = 84 + row * 44;
      ctx.strokeStyle = "rgba(17,17,17,0.35)";
      ctx.lineWidth = 3;
      roundRectPath(ctx, 44, y, 26, 26, 6);
      ctx.stroke();
      if (row < 3 || dept.done > 0) {
        ctx.strokeStyle = "#166534";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(49, y + 14);
        ctx.lineTo(56, y + 21);
        ctx.lineTo(67, y + 5);
        ctx.stroke();
      }
      if (row === 3 && dept.blocked) {
        ctx.strokeStyle = "#dc2626";
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(50, y + 6);
        ctx.lineTo(64, y + 20);
        ctx.moveTo(64, y + 6);
        ctx.lineTo(50, y + 20);
        ctx.stroke();
      }
      bar(92, y + 7, 240 + rand() * 110, ink, 12);
    }
  } else {
    // Coordinator dashboard: queue / done / review numbers
    const stats: [number, string][] = [
      [dept.queued, "排队"],
      [dept.done, "已完成"],
      [dept.review, "待验收"],
    ];
    stats.forEach(([value, label], i) => {
      const x = 48 + i * 158;
      ctx.fillStyle = i === 2 && value > 0 ? "#fbbf24" : "#4ade80";
      ctx.font = "800 84px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText(String(value), x, 150);
      ctx.fillStyle = ink;
      ctx.font = "28px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText(label, x + 4, 196);
    });
    for (let row = 0; row < 3; row++) bar(48, 232 + row * 28, 300 - row * 60, ink, 11);
  }
  if (!dept.busy && !dept.blocked && dept.queued === 0) {
    // Standby dimming so idle screens read as asleep from across the room
    ctx.fillStyle = light ? "rgba(253,252,248,0.45)" : "rgba(16,21,28,0.45)";
    ctx.fillRect(0, 54, w, h - 54);
  }
}

/** Desk per trade: monitors (live screens), keyboard, trade props and
 *  a paper pile whose height follows the real workload. */
function deskUnit(
  dept: StudioDept,
  register: (id: string, visual: DeskVisual) => void,
): THREE.Group {
  const group = new THREE.Group();
  const wide = dept.id === "coordinator";
  const color = dept.color;
  const w = wide ? 3.6 : 2.6;
  group.add(roundedBox(w, 0.12, 1.15, mat(wide ? "#ffffff" : "#f7f3ea", 0.5), 0, 1.06, 0, 0.04));
  const legMat = mat("#9aa3ad", 0.35, 0.7);
  for (const side of [-1, 1]) {
    group.add(box(0.09, 1.0, 0.95, legMat, side * (w / 2 - 0.18), 0.5, 0));
  }
  group.add(box(w - 0.3, 0.07, 0.03, mat(color, 0.5), 0, 0.98, 0.59));
  if (wide) {
    group.add(roundedBox(w - 0.5, 0.82, 0.08, mat("#166534", 0.55), 0, 0.52, 0.52, 0.03));
    const sign = textSign("调度台", 2.4, 0.45, { fg: "#ffffff", fontPx: 170 });
    sign.position.set(0, 0.52, 0.57);
    group.add(sign);
  }

  // Monitors: screen faces the employee (-z), trade-colour back + glyph
  const screenDrawers: ((d: StudioDept) => void)[] = [];
  const glyphTexture = canvasTexture(256, 256, (ctx, cw, ch) => {
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(cw / 2, ch / 2, 104, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.font = "800 128px 'PingFang SC', 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(dept.glyph, cw / 2, ch / 2 + 6);
  });
  const monitorAt = (x: number, rotY: number, scale = 1, variant = 0) => {
    const m = new THREE.Group();
    m.position.set(x, 1.12, 0.16);
    m.rotation.y = rotY;
    m.scale.setScalar(scale);
    m.add(box(0.09, 0.42, 0.09, legMat, 0, 0.21, 0.05));
    m.add(roundedBox(0.55, 0.05, 0.34, legMat, 0, 0.03, 0.05, 0.02));
    m.add(roundedBox(1.25, 0.78, 0.06, mat("#17191d", 0.45), 0, 0.72, 0, 0.03));
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 320;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const draw = (d: StudioDept) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      drawTradeScreen(ctx, 512, 320, d, variant);
      texture.needsUpdate = true;
    };
    draw(dept);
    screenDrawers.push(draw);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(1.14, 0.67),
      new THREE.MeshStandardMaterial({
        map: texture,
        emissive: "#ffffff",
        emissiveMap: texture,
        emissiveIntensity: 0.55,
        roughness: 0.4,
      }),
    );
    screen.position.set(0, 0.72, -0.035);
    screen.rotation.y = Math.PI;
    m.add(screen);
    const back = new THREE.Mesh(new THREE.PlaneGeometry(1.14, 0.67), mat(color, 0.55));
    back.position.set(0, 0.72, 0.035);
    m.add(back);
    const badge = new THREE.Mesh(
      new THREE.CircleGeometry(0.16, 28),
      new THREE.MeshBasicMaterial({ map: glyphTexture, transparent: true }),
    );
    badge.position.set(0, 0.72, 0.04);
    m.add(badge);
    group.add(m);
  };
  if (dept.id === "coordinator") {
    monitorAt(-1.15, 0.32, 1, 1);
    monitorAt(0, 0, 1, 0);
    monitorAt(1.15, -0.32, 1, 2);
  } else if (dept.id === "research") {
    monitorAt(-0.42, 0.14, 1, 0);
    monitorAt(0.72, -0.42, 0.82, 1); // chart screen
  } else if (dept.id === "dev") {
    monitorAt(-0.62, 0.3, 1, 0);
    monitorAt(0.62, -0.3, 1, 1); // code + terminal
  } else if (dept.id === "content") {
    monitorAt(-0.28, 0.05, 1.1, 0);
  } else if (dept.id === "ops") {
    monitorAt(-0.38, 0.1, 1, 0);
    monitorAt(0.78, -0.45, 0.72, 1); // calendar tablet screen
  } else {
    monitorAt(-0.34, 0.08, 1, 0);
    monitorAt(0.8, -0.45, 0.72, 1); // checklist screen
  }

  // Keyboard + mouse (dev gets a colourful mechanical board)
  const kbColor = dept.id === "content" ? "#e8e2d4" : "#26282d";
  group.add(roundedBox(0.95, 0.045, 0.34, mat(kbColor, 0.5), -0.15, 1.15, -0.2, 0.02));
  if (dept.id === "dev") {
    const keyColors = ["#7dd3fc", "#4ade80", "#fbbf24", "#f9a8d4"];
    keyColors.forEach((kc, i) => {
      group.add(box(0.8, 0.02, 0.055, mat(kc, 0.5), -0.15, 1.18, -0.3 + i * 0.07));
    });
  }
  const mouse = ball(0.09, mat("#26282d", 0.45), 0.55, 1.15, -0.18);
  mouse.scale.set(0.8, 0.55, 1.15);
  group.add(mouse);
  group.add(cylinder(0.09, 0.075, 0.2, mat(color, 0.5), wide ? -1.55 : 1.08, 1.22, 0.36));

  // Paper pile that grows with the real workload (queued/busy/review)
  const pile = new THREE.Group();
  pile.position.set(wide ? 1.55 : -1.04, 1.12, -0.22);
  const pileLayers: THREE.Mesh[] = [];
  for (let i = 0; i < 5; i++) {
    const sheet = box(0.46, 0.035, 0.62, mat(i % 2 ? "#f3ead9" : "#ffffff", 0.85), 0, 0.02 + i * 0.037, 0);
    sheet.rotation.y = (i - 2) * 0.09;
    pile.add(sheet);
    pileLayers.push(sheet);
  }
  const clip = box(0.3, 0.03, 0.08, mat(color, 0.55), 0, 0.21, -0.24);
  pile.add(clip);
  group.add(pile);

  // Trade props on the desktop
  if (dept.id === "research") {
    // Globe + report binder stack
    const globe = new THREE.Group();
    globe.position.set(1.02, 1.12, -0.28);
    globe.add(cylinder(0.16, 0.2, 0.06, mat("#374151", 0.5), 0, 0.03, 0));
    globe.add(cylinder(0.03, 0.03, 0.22, mat("#8b9099", 0.35, 0.7), 0, 0.16, 0));
    const earth = ball(0.24, mat("#7dd3fc", 0.45), 0, 0.42, 0);
    globe.add(earth);
    globe.add(ball(0.13, mat("#4ade80", 0.6), 0.12, 0.5, 0.14));
    globe.add(ball(0.1, mat("#4ade80", 0.6), -0.14, 0.34, 0.15));
    group.add(globe);
    group.add(roundedBox(0.42, 0.3, 0.34, mat(color, 0.75), -0.62, 1.27, 0.38, 0.02));
    group.add(roundedBox(0.38, 0.24, 0.3, mat("#374151", 0.75), -0.62, 1.54, 0.38, 0.02));
  } else if (dept.id === "content") {
    // Book stack + desk lamp + notebook
    const bookCols = ["#c2410c", "#166534", "#1e40af", "#b45309"];
    bookCols.forEach((bc, i) => {
      const bk = roundedBox(0.44 - i * 0.03, 0.09, 0.32, mat(bc, 0.8), 0.92, 1.17 + i * 0.095, 0.3, 0.015);
      bk.rotation.y = (i - 1.5) * 0.14;
      group.add(bk);
    });
    const lamp = new THREE.Group();
    lamp.position.set(-0.72, 1.12, 0.36);
    lamp.add(cylinder(0.16, 0.19, 0.05, mat("#26282d", 0.5), 0, 0.03, 0));
    const lampArm = cylinder(0.025, 0.025, 0.72, mat("#26282d", 0.5), 0.1, 0.38, 0);
    lampArm.rotation.z = -0.35;
    lamp.add(lampArm);
    const shade = cylinder(0.09, 0.19, 0.26, mat(color, 0.5), 0.26, 0.74, 0, 24);
    shade.rotation.z = 0.5;
    lamp.add(shade);
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 14, 10),
      new THREE.MeshStandardMaterial({ color: "#fff3d6", emissive: "#ffca7a", emissiveIntensity: 2.4 }),
    );
    bulb.position.set(0.32, 0.68, 0);
    lamp.add(bulb);
    group.add(lamp);
    const notebook = box(0.52, 0.03, 0.38, mat("#ffffff", 0.85), 0.62, 1.14, -0.24);
    notebook.rotation.y = -0.3;
    group.add(notebook);
  } else if (dept.id === "dev") {
    // Headphone stand + mini tower with LEDs + drink can
    const stand = new THREE.Group();
    stand.position.set(1.08, 1.12, 0.34);
    stand.add(cylinder(0.14, 0.17, 0.05, mat("#26282d", 0.5), 0, 0.03, 0));
    stand.add(cylinder(0.025, 0.025, 0.52, mat("#26282d", 0.5), 0, 0.3, 0));
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.035, 10, 24, Math.PI), mat("#26282d", 0.55));
    band.position.y = 0.56;
    band.castShadow = true;
    stand.add(band);
    for (const side of [-1, 1]) {
      stand.add(roundedBox(0.1, 0.2, 0.16, mat(color, 0.55), side * 0.19, 0.48, 0, 0.04));
    }
    group.add(stand);
    const tower = roundedBox(0.34, 0.62, 0.5, mat("#1c1f24", 0.5), -1.08, 0.42, 0.1, 0.03);
    group.add(tower);
    for (let i = 0; i < 3; i++) {
      const led = new THREE.Mesh(
        new THREE.CircleGeometry(0.028, 12),
        new THREE.MeshStandardMaterial({
          color: "#bbf7d0",
          emissive: i === 1 ? "#f59e0b" : "#22c55e",
          emissiveIntensity: 1.6,
        }),
      );
      led.position.set(-1.08, 0.62 - i * 0.14, 0.36);
      group.add(led);
    }
    group.add(cylinder(0.06, 0.06, 0.2, mat("#38bdf8", 0.4, 0.4), 0.86, 1.22, -0.34));
  } else if (dept.id === "ops") {
    // Desk phone + tent calendar + sticky notes
    const phone = new THREE.Group();
    phone.position.set(-0.78, 1.12, -0.3);
    phone.rotation.y = 0.35;
    phone.add(roundedBox(0.42, 0.09, 0.34, mat("#26282d", 0.5), 0, 0.05, 0, 0.03));
    phone.add(roundedBox(0.36, 0.07, 0.11, mat("#374151", 0.5), 0, 0.13, -0.09, 0.03));
    const phoneScreen = box(0.2, 0.02, 0.12, mat("#7dd3fc", 0.35), 0.06, 0.11, 0.06);
    phone.add(phoneScreen);
    group.add(phone);
    const calendarTexture = canvasTexture(384, 384, (ctx, cw, ch) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, cw, 74);
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 44px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("日程", cw / 2, 52);
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 7; c++) {
          ctx.fillStyle = (r * 7 + c) % 9 === 3 ? color : "rgba(0,0,0,0.08)";
          roundRectPath(ctx, 22 + c * 49, 96 + r * 66, 40, 52, 8);
          ctx.fill();
        }
      }
    });
    const calendar = new THREE.Group();
    calendar.position.set(0.98, 1.12, 0.36);
    calendar.rotation.y = -0.35;
    const calFace = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.52),
      new THREE.MeshStandardMaterial({ map: calendarTexture, roughness: 0.7 }),
    );
    calFace.position.set(0, 0.3, -0.06);
    calFace.rotation.x = -0.22;
    calFace.rotation.y = Math.PI;
    calendar.add(calFace);
    calendar.add(box(0.54, 0.05, 0.3, mat(color, 0.6), 0, 0.03, 0));
    group.add(calendar);
    const stickyCols = ["#fde68a", "#bbf7d0", "#fbcfe8"];
    stickyCols.forEach((sc, i) => {
      const note = box(0.17, 0.02, 0.17, mat(sc, 0.85), 0.34 + i * 0.05, 1.14 + i * 0.02, 0.42);
      note.rotation.y = i * 0.3;
      group.add(note);
    });
  } else if (dept.id === "qa") {
    // Clipboard stack + red pen + checklist board
    for (let i = 0; i < 3; i++) {
      const board = roundedBox(0.44, 0.045, 0.6, mat(i === 1 ? "#ffffff" : "#a97c50", 0.8), 0.88, 1.15 + i * 0.05, -0.18, 0.015);
      board.rotation.y = (i - 1) * 0.16;
      group.add(board);
    }
    const redPen = cylinder(0.028, 0.028, 0.44, mat("#dc2626", 0.5), 0.6, 1.16, -0.42);
    redPen.rotation.set(Math.PI / 2, 0, 0.5);
    group.add(redPen);
    const checkTexture = canvasTexture(384, 512, (ctx, cw, ch) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = color;
      ctx.font = "800 52px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("检查清单", cw / 2, 72);
      for (let row = 0; row < 6; row++) {
        const y = 120 + row * 60;
        ctx.strokeStyle = "rgba(17,17,17,0.4)";
        ctx.lineWidth = 4;
        roundRectPath(ctx, 44, y, 34, 34, 8);
        ctx.stroke();
        if (row < 4) {
          ctx.strokeStyle = "#166534";
          ctx.lineWidth = 8;
          ctx.beginPath();
          ctx.moveTo(50, y + 18);
          ctx.lineTo(60, y + 28);
          ctx.lineTo(76, y + 6);
          ctx.stroke();
        }
        ctx.fillStyle = "rgba(17,17,17,0.4)";
        roundRectPath(ctx, 104, y + 9, 200 - (row % 3) * 36, 15, 7);
        ctx.fill();
      }
    });
    const checkBoard = new THREE.Group();
    checkBoard.position.set(-0.82, 1.12, 0.36);
    checkBoard.rotation.y = 0.4;
    const checkFace = new THREE.Mesh(
      new THREE.PlaneGeometry(0.5, 0.66),
      new THREE.MeshStandardMaterial({ map: checkTexture, roughness: 0.7 }),
    );
    checkFace.position.set(0, 0.38, -0.05);
    checkFace.rotation.x = -0.18;
    checkFace.rotation.y = Math.PI;
    checkBoard.add(checkFace);
    checkBoard.add(box(0.54, 0.05, 0.28, mat("#a97c50", 0.8), 0, 0.03, 0));
    group.add(checkBoard);
  } else {
    // Coordinator: document tray + desk phone
    const tray = new THREE.Group();
    tray.position.set(-1.5, 1.12, -0.25);
    for (let i = 0; i < 3; i++) {
      tray.add(box(0.56, 0.04, 0.42, mat("#374151", 0.55), 0, 0.06 + i * 0.17, 0));
      tray.add(box(0.48, 0.025, 0.36, mat("#ffffff", 0.85), 0, 0.1 + i * 0.17, 0));
    }
    group.add(tray);
    const phone = roundedBox(0.44, 0.1, 0.36, mat("#166534", 0.5), 1.02, 1.17, -0.3, 0.03);
    phone.rotation.y = -0.3;
    group.add(phone);
  }

  register(dept.id, {
    draw: (d) => screenDrawers.forEach((draw) => draw(d)),
    setPile: (layers) => {
      pileLayers.forEach((sheet, i) => {
        sheet.visible = i < layers;
      });
      clip.visible = layers > 0;
      clip.position.y = 0.045 + Math.max(0, layers - 1) * 0.037;
    },
  });
  return group;
}

export function Studio3D({
  departments,
  counts,
  onOpen,
  paused = false,
  summon = null,
  onActivity,
}: {
  departments: StudioDept[];
  counts: Counts;
  onOpen: (action: StudioAction) => void;
  /** Drawer panel open: freeze the scene behind it (saves GPU/battery).
   *  The dispatch panel keeps the scene running so the summoned
   *  employee can be seen walking to the dispatch desk. */
  paused?: boolean;
  /** 点人听令 request from the app (panel trade picker / dept panel). */
  summon?: { id: string; nonce: number } | null;
  /** Live per-employee activity text, for member cards in the app. */
  onActivity?: (activities: Record<string, string>) => void;
}) {
  const [mode, setMode] = useState<"3d" | "2d">("3d");
  const [selectedId, setSelectedId] = useState("coordinator");
  const [presetId, setPresetId] = useState("overview");
  const [followId, setFollowId] = useState<string | null>(null);
  const [activities, setActivities] = useState<Record<string, string>>({});
  const [webglFailed, setWebglFailed] = useState(false);
  const mountRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<{
    flyTo: (id: string) => void;
    summon: (id: string) => void;
    releaseSummon: () => void;
    setFollow: (id: string | null) => void;
  } | null>(null);
  const dataRef = useRef({ departments, counts });
  dataRef.current = { departments, counts };
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const summonRef = useRef(summon);
  summonRef.current = summon;
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const followRef = useRef<string | null>(null);

  const setFollow = (id: string | null) => {
    followRef.current = id;
    setFollowId(id);
    if (id) {
      setSelectedId(id);
      setPresetId(id);
    }
    apiRef.current?.setFollow(id);
  };

  const goPreset = (id: string) => {
    setPresetId(id);
    if (id !== "overview") setSelectedId(id);
    if (id === "overview" && followRef.current) setFollow(null);
    apiRef.current?.flyTo(id);
  };

  // App-driven summon (trade picker / dept panel / Coordinator dispatch):
  // the named employee walks to the dispatch desk; clearing releases him.
  useEffect(() => {
    if (summon) apiRef.current?.summon(summon.id);
    else apiRef.current?.releaseSummon();
  }, [summon]);

  useEffect(() => {
    if (mode !== "3d") return;
    const mount = mountRef.current;
    if (!mount) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        stencil: false,
        powerPreference: "high-performance",
      });
    } catch {
      setWebglFailed(true);
      setMode("2d");
      return;
    }
    const debugInfo = renderer.getContext().getExtension("WEBGL_debug_renderer_info");
    const rendererName = debugInfo
      ? String(renderer.getContext().getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : "";
    const softwareRenderer = /swiftshader|llvmpipe|software/i.test(rendererName);
    // Software rasterizers choke on the shadow pass; real GPUs keep it.
    renderer.shadowMap.enabled = !softwareRenderer;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Neutral tone mapping keeps clay colours true instead of washed out
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = dark ? 1.16 : 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Render at the device pixel ratio so retina phones/desktops stay
    // sharp; software renderers get a lighter budget so the main thread
    // never stalls (headless / low-end GPUs).
    const pixelRatioCap = softwareRenderer ? 0.8 : 2.25;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
    renderer.domElement.style.display = "block";
    renderer.domElement.setAttribute("aria-hidden", "true");
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bg = dark ? "#31413a" : "#edf2ea";
    scene.background = new THREE.Color(bg);
    // No fog: it only washed out the far wall and labels

    // Narrower FOV from farther away: same framing, far less perspective
    // distortion at the room edges
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 180);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reduceMotion;
    controls.dampingFactor = 0.08;
    controls.minDistance = 6;
    controls.maxDistance = 78;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minPolarAngle = Math.PI * 0.12;
    controls.target.set(0, 1.0, 0.8);
    controls.enablePan = true;
    controls.screenSpacePanning = false;

    const aspectFactor = () => {
      const a = mount.clientWidth / Math.max(mount.clientHeight, 1);
      return a < 0.8 ? 1.55 : a < 1.15 ? 1.28 : 1;
    };
    const overviewPos = () =>
      new THREE.Vector3(22.5, 20.8, 29.5).multiplyScalar(aspectFactor());
    camera.position.copy(overviewPos());

    // ---- Lights: warm key with shadows, soft fill, hemisphere ambience
    scene.add(new THREE.HemisphereLight(dark ? "#ffe9c4" : "#fff4e0", dark ? "#9a8663" : "#d8cbb2", dark ? 0.95 : 0.55));
    const key = new THREE.DirectionalLight(dark ? "#ffdca6" : "#fff1d6", dark ? 2.65 : 2.8);
    key.position.set(17, 27, 12);
    key.castShadow = !softwareRenderer;
    const shadowSize = softwareRenderer || window.innerWidth < 700 ? 2048 : 3072;
    key.shadow.mapSize.set(shadowSize, shadowSize);
    key.shadow.camera.left = -26;
    key.shadow.camera.right = 26;
    key.shadow.camera.top = 26;
    key.shadow.camera.bottom = -26;
    key.shadow.camera.far = 75;
    key.shadow.bias = -0.0002;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 2;
    scene.add(key);
    const fill = new THREE.DirectionalLight(dark ? "#ffe8cc" : "#dbeafe", dark ? 0.55 : 0.35);
    fill.position.set(-16, 12, 14);
    scene.add(fill);
    const warm = new THREE.PointLight("#ffd9a0", dark ? 85 : 18, 34, 1.8);
    warm.position.set(0, 6.2, 1);
    scene.add(warm);
    // Night: every ceiling light on — warm pools over the desk rows,
    // meeting room and tea corner so the office stays bright after dark
    if (dark) {
      for (const [lx, lz] of [[-9.6, -5.8], [9.6, -5.8], [-9.6, 4.4], [9.6, 4.4], [-12.5, 9.6], [13.2, -0.9]] as const) {
        const ceiling = new THREE.PointLight("#ffdca6", 60, 20, 1.8);
        ceiling.position.set(lx, 7.6, lz);
        scene.add(ceiling);
      }
    }

    // Objects that open a studio panel when clicked.
    const pickables: THREE.Object3D[] = [];
    const tagAction = (obj: THREE.Object3D, action: StudioAction) => {
      obj.traverse((child) => {
        child.userData.action = action;
      });
      pickables.push(obj);
    };

    // Meeting state shared by the big screen, the meeting-room
    // projection screen and the agent scheduler (declared here because
    // the room is built before the agents).
    const meetingInfo = {
      phase: "idle" as "idle" | "gathering" | "session",
      topic: "",
      speakerName: "",
      speakerLine: "",
    };
    let drawProjection: () => void = () => {};

    // ---- Room shell: floor slab, two walls, windows
    const room = new THREE.Group();
    scene.add(room);
    const floorTexture = canvasTexture(1024, 1024, (ctx, w, h) => {
      ctx.fillStyle = dark ? "#dcba8c" : "#e6cfa8";
      ctx.fillRect(0, 0, w, h);
      const plankH = h / 6;
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i % 2 === 0 ? (dark ? "#e4c496" : "#ecd8b4") : dark ? "#d2ae7a" : "#dfc49c";
        ctx.fillRect(0, i * plankH, w, plankH);
        ctx.strokeStyle = dark ? "rgba(120,84,44,0.35)" : "rgba(120,84,44,0.35)";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(0, i * plankH);
        ctx.lineTo(w, i * plankH);
        ctx.stroke();
        ctx.beginPath();
        const joint = ((i * 394) % 760) + 120;
        ctx.moveTo(joint, i * plankH);
        ctx.lineTo(joint, (i + 1) * plankH);
        ctx.stroke();
        ctx.strokeStyle = dark ? "rgba(140,100,55,0.12)" : "rgba(140,100,55,0.12)";
        for (let g = 0; g < 5; g++) {
          const y = i * plankH + 24 + g * 30;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.bezierCurveTo(w * 0.3, y + 6, w * 0.7, y - 6, w, y + 4);
          ctx.stroke();
        }
      }
    });
    floorTexture.wrapS = THREE.RepeatWrapping;
    floorTexture.wrapT = THREE.RepeatWrapping;
    floorTexture.repeat.set(4, 3);
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(32, 0.4, 22),
      new THREE.MeshStandardMaterial({ map: floorTexture, roughness: 0.8 }),
    );
    floor.position.set(0, -0.2, 1);
    floor.receiveShadow = true;
    room.add(floor);
    // Slab edge trim in deep green
    room.add(box(32.06, 0.14, 22.06, mat("#166534", 0.6), 0, -0.34, 1));

    const wallMat = mat(dark ? "#f2e8d5" : "#f7f5ef", 0.95);
    const backWall = box(32, 10.5, 0.35, wallMat, 0, 5.25, -9.85);
    backWall.castShadow = false;
    room.add(backWall);
    const leftWall = box(0.35, 10.5, 22, mat(dark ? "#eadfc9" : "#f1eee4", 0.95), -16.2, 5.25, 1);
    leftWall.castShadow = false;
    room.add(leftWall);
    // Skirting boards
    room.add(box(32, 0.32, 0.08, mat(dark ? "#e3d7bd" : "#ffffff", 0.8), 0, 0.16, -9.65));
    room.add(box(0.08, 0.32, 22, mat(dark ? "#e3d7bd" : "#ffffff", 0.8), -16.0, 0.16, 1));

    // Windows on the back wall with daylight glass
    const glassMat = new THREE.MeshStandardMaterial({
      color: dark ? "#274b63" : "#dceef2",
      emissive: dark ? "#1b364e" : "#cfe6ee",
      emissiveIntensity: dark ? 0.75 : 0.85,
      roughness: 0.25,
    });
    const frameMat = mat(dark ? "#faf5ea" : "#ffffff", 0.6);
    for (const wx of [-10.4, 0, 10.4]) {
      const win = new THREE.Group();
      win.position.set(wx, 6.5, -9.64);
      win.scale.setScalar(1.24);
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.5), glassMat);
      win.add(glass);
      win.add(box(4.6, 0.14, 0.1, frameMat, 0, 1.82, 0.02));
      win.add(box(4.6, 0.14, 0.1, frameMat, 0, -1.82, 0.02));
      win.add(box(0.14, 3.7, 0.1, frameMat, -2.27, 0, 0.02));
      win.add(box(0.14, 3.7, 0.1, frameMat, 2.27, 0, 0.02));
      win.add(box(0.09, 3.5, 0.08, frameMat, 0, 0, 0.02));
      win.add(box(4.4, 0.09, 0.08, frameMat, 0, 0.4, 0.02));
      // Distant rooftops silhouette in the glass
      const skyline = canvasTexture(512, 400, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = dark ? "rgba(140,175,205,0.4)" : "rgba(110,140,160,0.35)";
        const heights = [140, 220, 110, 260, 170, 120, 200];
        heights.forEach((bh, i) => ctx.fillRect(i * 76 + 4, h - bh, 64, bh));
        ctx.fillStyle = dark ? "rgba(255,240,200,0.9)" : "rgba(255,214,120,0.95)";
        ctx.beginPath();
        ctx.arc(w - 96, 84, 40, 0, Math.PI * 2);
        ctx.fill();
      });
      const sky = new THREE.Mesh(
        new THREE.PlaneGeometry(4.4, 3.5),
        new THREE.MeshBasicMaterial({ map: skyline, transparent: true }),
      );
      sky.position.z = 0.015;
      win.add(sky);
      room.add(win);
    }

    // Wall clock
    const clock = new THREE.Group();
    clock.position.set(14.3, 8.5, -9.62);
    clock.scale.setScalar(1.15);
    const clockFace = cylinder(0.55, 0.55, 0.08, mat("#ffffff", 0.6));
    clockFace.rotation.x = Math.PI / 2;
    clock.add(clockFace);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.045, 10, 36), mat("#166534", 0.5));
    rim.position.z = 0.04;
    clock.add(rim);
    const hourHand = box(0.05, 0.3, 0.02, mat("#111111", 0.5), 0, 0.1, 0.06);
    hourHand.rotation.z = -0.9;
    clock.add(hourHand);
    const minHand = box(0.04, 0.44, 0.02, mat("#111111", 0.5), 0.08, 0.14, 0.06);
    minHand.rotation.z = 0.7;
    clock.add(minHand);
    room.add(clock);
    tagAction(clock, "automation");

    // Whiteboard on the left wall
    const boardTexture = canvasTexture(1024, 640, (ctx, w, h) => {
      ctx.fillStyle = "#fdfdfa";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#111111";
      ctx.font = "800 68px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText("本周目标", 56, 104);
      ctx.strokeStyle = "#166534";
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(72, 500);
      ctx.lineTo(300, 410);
      ctx.lineTo(510, 444);
      ctx.lineTo(740, 280);
      ctx.lineTo(940, 192);
      ctx.stroke();
      ctx.strokeStyle = "rgba(17,17,17,0.18)";
      ctx.lineWidth = 4;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo(72, 220 + i * 92);
        ctx.lineTo(952, 220 + i * 92);
        ctx.stroke();
      }
      const notes = ["#fde68a", "#bbf7d0", "#fbcfe8", "#bfdbfe"];
      notes.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.save();
        ctx.translate(120 + i * 116, 168);
        ctx.rotate((i - 1.5) * 0.06);
        ctx.fillRect(-48, -48, 96, 96);
        ctx.restore();
      });
    });
    const whiteboard = new THREE.Group();
    whiteboard.position.set(-15.98, 4.3, -4.2);
    whiteboard.scale.setScalar(1.18);
    whiteboard.rotation.y = Math.PI / 2;
    whiteboard.add(roundedBox(4.6, 2.9, 0.1, mat("#3a3d42", 0.5), 0, 0, -0.04, 0.04));
    const boardFace = new THREE.Mesh(
      new THREE.PlaneGeometry(4.4, 2.7),
      new THREE.MeshStandardMaterial({ map: boardTexture, roughness: 0.35 }),
    );
    boardFace.position.z = 0.02;
    whiteboard.add(boardFace);
    room.add(whiteboard);
    tagAction(whiteboard, "board");

    // Bookshelf against the left wall
    const shelf = new THREE.Group();
    shelf.position.set(-15.45, 0, 3.2);
    shelf.rotation.y = Math.PI / 2;
    const shelfMat = mat(dark ? "#c49a5e" : "#c8a06b", 0.8);
    shelf.add(box(0.12, 4.4, 0.7, shelfMat, -1.5, 2.2, 0));
    shelf.add(box(0.12, 4.4, 0.7, shelfMat, 1.5, 2.2, 0));
    const bookColors = ["#166534", "#0e7490", "#c2410c", "#1e40af", "#6d28d9", "#be185d", "#b45309", "#374151"];
    let bookSeed = 7;
    const nextRand = () => {
      bookSeed = (bookSeed * 9301 + 49297) % 233280;
      return bookSeed / 233280;
    };
    for (let level = 0; level < 4; level++) {
      const y = 0.35 + level * 1.05;
      shelf.add(box(3.1, 0.1, 0.7, shelfMat, 0, y, 0));
      let bx = -1.38;
      while (bx < 1.25) {
        const bw = 0.13 + nextRand() * 0.12;
        const bh = 0.62 + nextRand() * 0.3;
        const book = box(bw, bh, 0.48, mat(bookColors[Math.floor(nextRand() * bookColors.length)] ?? "#374151", 0.8), bx + bw / 2, y + 0.05 + bh / 2, 0);
        if (nextRand() > 0.88) book.rotation.z = 0.16;
        shelf.add(book);
        bx += bw + 0.025;
      }
    }
    shelf.add(box(3.1, 0.12, 0.7, shelfMat, 0, 4.45, 0));
    room.add(shelf);
    tagAction(shelf, "archive");

    // Filing cabinet beside the shelf: delivered work + retrospectives
    const archiveCabinet = new THREE.Group();
    archiveCabinet.position.set(-15.35, 0, 6.9);
    archiveCabinet.rotation.y = Math.PI / 2;
    archiveCabinet.add(roundedBox(1.7, 2.3, 0.75, mat(dark ? "#e3d7bd" : "#e8e2d4", 0.65), 0, 1.15, 0, 0.05));
    for (let i = 0; i < 3; i++) {
      const y = 0.45 + i * 0.72;
      archiveCabinet.add(box(1.45, 0.58, 0.04, mat(dark ? "#faf5ea" : "#ffffff", 0.6), 0, y, 0.39));
      archiveCabinet.add(roundedBox(0.55, 0.07, 0.05, mat("#166534", 0.5), 0, y + 0.12, 0.42, 0.02));
      archiveCabinet.add(box(0.42, 0.16, 0.03, mat("#fde68a", 0.8), 0, y - 0.12, 0.41));
    }
    const archiveBox = roundedBox(0.85, 0.55, 0.6, mat("#b4653f", 0.85), -0.35, 2.58, 0, 0.03);
    archiveCabinet.add(archiveBox);
    archiveCabinet.add(box(0.87, 0.08, 0.62, mat("#8a4b2a", 0.85), -0.35, 2.88, 0));
    room.add(archiveCabinet);
    tagAction(archiveCabinet, "archive");

    // ---- Formal meeting room (front-left, glass-walled): long table,
    // seven seats, projection screen on the left wall, flipchart.
    // Employees walk in through the door gap on the east glass run and
    // sit around the table for periodic meetings.
    const meetingSeats: { pos: { x: number; z: number }; yaw: number }[] = [
      { pos: { x: -15.05, z: 9.6 }, yaw: Math.PI / 2 }, // Coordinator at the head
      { pos: { x: -14.2, z: 8.28 }, yaw: 0 },
      { pos: { x: -12.5, z: 8.28 }, yaw: 0 },
      { pos: { x: -10.8, z: 8.28 }, yaw: 0 },
      { pos: { x: -14.2, z: 10.92 }, yaw: Math.PI },
      { pos: { x: -12.5, z: 10.92 }, yaw: Math.PI },
      { pos: { x: -10.8, z: 10.92 }, yaw: Math.PI },
    ];
    const meetingRoom = new THREE.Group();
    const meetingCarpet = new THREE.Mesh(
      new THREE.BoxGeometry(7.1, 0.03, 4.2),
      mat(dark ? "#d9e6dc" : "#dbe7e2", 0.95),
    );
    meetingCarpet.position.set(-12.45, 0.015, 9.65);
    meetingCarpet.receiveShadow = true;
    meetingRoom.add(meetingCarpet);
    // Long conference table
    meetingRoom.add(roundedBox(4.9, 0.14, 1.75, mat(dark ? "#cfa96f" : "#e9dcc4", 0.45), -12.5, 1.02, 9.6, 0.05));
    meetingRoom.add(box(4.9, 0.05, 0.06, mat("#166534", 0.5), -12.5, 0.93, 10.48));
    for (const lx of [-14.5, -10.5]) {
      meetingRoom.add(box(0.14, 0.95, 1.35, mat("#3f4a56", 0.45, 0.5), lx, 0.48, 9.6));
    }
    // Conference speakerphone, water glasses, notebooks, centre plant
    meetingRoom.add(cylinder(0.3, 0.34, 0.09, mat("#26282d", 0.5), -12.5, 1.14, 9.6, 24));
    const confLight = new THREE.Mesh(
      new THREE.CircleGeometry(0.09, 18),
      new THREE.MeshStandardMaterial({ color: "#bbf7d0", emissive: "#22c55e", emissiveIntensity: 1.4 }),
    );
    confLight.rotation.x = -Math.PI / 2;
    confLight.position.set(-12.5, 1.19, 9.6);
    meetingRoom.add(confLight);
    meetingSeats.forEach((seat, i) => {
      const toward = seat.yaw === 0 ? 0.62 : seat.yaw === Math.PI ? -0.62 : 0;
      const notebook = box(0.42, 0.03, 0.3, mat(i % 2 ? "#ffffff" : "#f3ead9", 0.85),
        seat.pos.x + (seat.yaw === Math.PI / 2 ? 0.85 : 0), 1.11, seat.pos.z + toward);
      notebook.rotation.y = seat.yaw + (i % 3 - 1) * 0.15;
      meetingRoom.add(notebook);
      meetingRoom.add(cylinder(0.055, 0.045, 0.14,
        new THREE.MeshStandardMaterial({ color: "#bae6fd", roughness: 0.2, transparent: true, opacity: 0.75 }),
        seat.pos.x + 0.34, 1.16, seat.pos.z + toward));
    });
    const tablePlant = plant(0.5, "#ffffff");
    tablePlant.position.set(-13.6, 1.09, 9.6);
    meetingRoom.add(tablePlant);
    const tablePlant2 = plant(0.5, "#ffffff");
    tablePlant2.position.set(-11.4, 1.09, 9.6);
    meetingRoom.add(tablePlant2);
    // Chairs around the table
    const seatAccents = ["#166534", "#b45309", "#4338ca", "#0f766e", "#1d4ed8", "#be123c", "#374151"];
    meetingSeats.forEach((seat, i) => {
      const chair = chairUnit(seatAccents[i] ?? "#3f4a56");
      chair.position.set(seat.pos.x, 0, seat.pos.z);
      chair.rotation.y = seat.yaw;
      chair.scale.setScalar(0.92);
      meetingRoom.add(chair);
    });
    // Projection screen on the left wall (live meeting topic / counts)
    const projectionCanvas = document.createElement("canvas");
    projectionCanvas.width = 1280;
    projectionCanvas.height = 720;
    const projectionTexture = new THREE.CanvasTexture(projectionCanvas);
    projectionTexture.colorSpace = THREE.SRGBColorSpace;
    projectionTexture.anisotropy = 16;
    drawProjection = () => {
      const ctx = projectionCanvas.getContext("2d");
      if (!ctx) return;
      const c = dataRef.current.counts;
      const inMeeting = meetingInfo.phase !== "idle";
      ctx.fillStyle = inMeeting ? "#0d2b1a" : "#132018";
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = inMeeting ? "#22c55e" : "rgba(255,255,255,0.25)";
      ctx.fillRect(0, 0, 1280, 16);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "rgba(255,255,255,0.65)";
      ctx.font = "600 46px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText(inMeeting ? (meetingInfo.phase === "gathering" ? "会议召集中…" : "会议进行中") : "会议室 · 空闲", 72, 118);
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 76px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      const topic = inMeeting ? meetingInfo.topic : "下一次会议待召集";
      ctx.fillText(topic.slice(0, 16), 72, 232);
      if (topic.length > 16) ctx.fillText(topic.slice(16, 32), 72, 330);
      if (inMeeting && meetingInfo.speakerName) {
        ctx.fillStyle = "#4ade80";
        ctx.font = "800 56px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.fillText(`${meetingInfo.speakerName} 发言中`, 72, 452);
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.font = "50px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.fillText(meetingInfo.speakerLine.slice(0, 20), 72, 536);
      }
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.font = "48px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText(`进行中 ${c.active} · 待验收 ${c.review} · 受阻 ${c.blocked} · 已交付 ${c.delivered}`, 72, 656);
      projectionTexture.needsUpdate = true;
    };
    drawProjection();
    const projection = new THREE.Group();
    projection.position.set(-15.96, 3.55, 9.6);
    projection.rotation.y = Math.PI / 2;
    projection.add(roundedBox(3.9, 2.3, 0.1, mat("#14171b", 0.45), 0, 0, -0.04, 0.04));
    const projectionFace = new THREE.Mesh(
      new THREE.PlaneGeometry(3.7, 2.08),
      new THREE.MeshStandardMaterial({
        map: projectionTexture,
        emissive: "#ffffff",
        emissiveMap: projectionTexture,
        emissiveIntensity: 0.8,
        roughness: 0.4,
      }),
    );
    projectionFace.position.z = 0.02;
    projection.add(projectionFace);
    meetingRoom.add(projection);
    // Flipchart easel in the corner
    const flipchart = new THREE.Group();
    flipchart.position.set(-15.1, 0, 7.95);
    flipchart.rotation.y = 0.65;
    for (const side of [-1, 1]) {
      const leg = cylinder(0.03, 0.03, 2.2, mat("#8b9099", 0.35, 0.7), side * 0.42, 1.05, -0.12);
      leg.rotation.x = 0.14;
      flipchart.add(leg);
    }
    flipchart.add(roundedBox(1.15, 1.45, 0.06, mat("#ffffff", 0.7), 0, 1.85, 0, 0.03));
    const flipTexture = canvasTexture(512, 640, (ctx, cw, ch) => {
      ctx.fillStyle = "#fdfdfa";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = "#111111";
      ctx.font = "800 58px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText("议程", 44, 92);
      ctx.strokeStyle = "#166534";
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(52, 500);
      ctx.lineTo(180, 400);
      ctx.lineTo(290, 440);
      ctx.lineTo(450, 260);
      ctx.stroke();
      ctx.fillStyle = "rgba(17,17,17,0.35)";
      for (let i = 0; i < 4; i++) {
        roundRectPath(ctx, 52, 150 + i * 62, 340 - i * 44, 22, 11);
        ctx.fill();
      }
    });
    const flipFace = new THREE.Mesh(
      new THREE.PlaneGeometry(1.05, 1.35),
      new THREE.MeshStandardMaterial({ map: flipTexture, roughness: 0.6 }),
    );
    flipFace.position.set(0, 1.85, 0.04);
    flipchart.add(flipFace);
    meetingRoom.add(flipchart);
    const meetingPlant = plant(1.25, "#1f3d2a");
    meetingPlant.position.set(-15.35, 0, 11.35);
    meetingRoom.add(meetingPlant);
    // Pendant lights over the table
    for (const px of [-14.2, -12.5, -10.8]) {
      const pendant = new THREE.Group();
      pendant.position.set(px, 0, 9.6);
      pendant.add(cylinder(0.02, 0.02, 2.2, mat("#2a2d33", 0.5), 0, 8.6, 0));
      pendant.add(cylinder(0.14, 0.48, 0.5, mat(dark ? "#2e7d4f" : "#ffffff", 0.45, 0.25), 0, 7.35, 0, 24));
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 16, 12),
        new THREE.MeshStandardMaterial({ color: "#fff3d6", emissive: "#ffca7a", emissiveIntensity: dark ? 3.2 : 1.6 }),
      );
      bulb.position.y = 7.12;
      pendant.add(bulb);
      meetingRoom.add(pendant);
    }
    room.add(meetingRoom);
    tagAction(meetingRoom, "board");

    // Glass walls around the meeting room, door gap on the east run
    const glassPanelMat = new THREE.MeshStandardMaterial({
      color: dark ? "#3d6478" : "#cfe6ee",
      transparent: true,
      opacity: dark ? 0.32 : 0.26,
      roughness: 0.12,
      metalness: 0.1,
    });
    const glassFrameMat = mat(dark ? "#faf5ea" : "#ffffff", 0.5);
    const glassRun = (cx: number, cz: number, length: number, alongZ: boolean) => {
      const run = new THREE.Group();
      run.position.set(cx, 0, cz);
      if (alongZ) run.rotation.y = Math.PI / 2;
      const pane = new THREE.Mesh(new THREE.BoxGeometry(length, 3.3, 0.06), glassPanelMat);
      pane.position.y = 1.72;
      run.add(pane);
      run.add(box(length, 0.1, 0.1, glassFrameMat, 0, 3.42, 0));
      run.add(box(length, 0.1, 0.1, glassFrameMat, 0, 0.06, 0));
      run.add(box(length, 0.07, 0.09, glassFrameMat, 0, 1.05, 0)); // frosted band rail
      const posts = Math.max(2, Math.round(length / 1.8));
      for (let i = 0; i <= posts; i++) {
        run.add(box(0.09, 3.42, 0.1, glassFrameMat, -length / 2 + (i * length) / posts, 1.72, 0));
      }
      room.add(run);
    };
    glassRun(-12.45, 7.55, 7.1, false); // north run
    glassRun(-8.9, 8.15, 1.2, true); // east run, north of the door gap
    glassRun(-8.9, 10.95, 1.7, true); // east run, south of the door gap
    const meetingSign = textSign("会议室", 1.9, 0.62, { bg: "#14532d", fg: "#ffffff", fontPx: 210 });
    meetingSign.position.set(-12.45, 2.85, 7.46);
    meetingSign.rotation.y = Math.PI;
    room.add(meetingSign);
    const doorSign = textSign("会议室 →", 1.5, 0.5, { bg: "#ffffff", fg: "#14532d", fontPx: 190 });
    doorSign.position.set(-8.82, 2.9, 9.42);
    doorSign.rotation.y = Math.PI / 2;
    room.add(doorSign);

    // Rest lounge (front, facing into the office): sofa + coffee table
    const lounge = new THREE.Group();
    lounge.position.set(-5.7, 0, 10.3);
    lounge.rotation.y = Math.PI;
    const loungeRug = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.03, 3.4), mat(dark ? "#e8dfc8" : "#e9e2cf", 0.95));
    loungeRug.position.y = 0.015;
    loungeRug.receiveShadow = true;
    lounge.add(loungeRug);
    const sofaMat = mat(dark ? "#82b294" : "#8fb8a0", 0.9);
    lounge.add(roundedBox(3.4, 0.75, 1.5, sofaMat, 0, 0.55, 0, 0.16));
    lounge.add(roundedBox(3.4, 1.1, 0.42, sofaMat, 0, 1.25, -0.58, 0.16));
    lounge.add(roundedBox(0.45, 0.95, 1.5, sofaMat, -1.6, 0.85, 0, 0.16));
    lounge.add(roundedBox(0.45, 0.95, 1.5, sofaMat, 1.6, 0.85, 0, 0.16));
    lounge.add(roundedBox(0.75, 0.75, 0.22, mat("#e8dcc3", 0.9), -0.8, 1.05, -0.32, 0.1));
    const cushion2 = roundedBox(0.75, 0.75, 0.22, mat("#c2410c", 0.9), 0.85, 1.05, -0.32, 0.1);
    cushion2.rotation.z = 0.12;
    lounge.add(cushion2);
    lounge.add(cylinder(0.85, 0.85, 0.08, mat(dark ? "#cfa96f" : "#c8a06b", 0.65), 0, 0.62, 1.75));
    lounge.add(cylinder(0.07, 0.09, 0.58, mat("#3a3d42", 0.4, 0.6), 0, 0.3, 1.75));
    lounge.add(roundedBox(0.55, 0.07, 0.4, mat("#166534", 0.8), -0.2, 0.7, 1.7, 0.02));
    lounge.add(cylinder(0.09, 0.075, 0.2, mat("#ffffff", 0.5), 0.4, 0.76, 1.9));
    // Floor lamp + side table with magazines
    lounge.add(cylinder(0.26, 0.3, 0.06, mat("#26282d", 0.5), 2.35, 0.03, -0.3));
    lounge.add(cylinder(0.03, 0.03, 2.5, mat("#26282d", 0.5), 2.35, 1.28, -0.3));
    lounge.add(cylinder(0.3, 0.42, 0.55, mat("#f3ead9", 0.7), 2.35, 2.65, -0.3, 24));
    const lampBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 14, 10),
      new THREE.MeshStandardMaterial({ color: "#fff3d6", emissive: "#ffca7a", emissiveIntensity: dark ? 2.8 : 1.7 }),
    );
    lampBulb.position.set(2.35, 2.5, -0.3);
    lounge.add(lampBulb);
    lounge.add(cylinder(0.42, 0.42, 0.06, mat(dark ? "#cfa96f" : "#c8a06b", 0.65), -2.3, 0.72, 0.2));
    lounge.add(cylinder(0.05, 0.07, 0.7, mat("#3a3d42", 0.4, 0.6), -2.3, 0.36, 0.2));
    lounge.add(roundedBox(0.5, 0.05, 0.36, mat("#be185d", 0.8), -2.3, 0.78, 0.2, 0.015));
    lounge.add(roundedBox(0.46, 0.05, 0.33, mat("#0e7490", 0.8), -2.28, 0.83, 0.22, 0.015));
    room.add(lounge);
    const loungeSign = textSign("休闲角", 1.5, 0.5, { bg: "#ffffff", fg: "#14532d", fontPx: 210 });
    loungeSign.position.set(-5.7, 3.6, 11.15);
    room.add(loungeSign);

    // Sun terrace corner (front-centre): deck, pergola with string
    // lights, two armchairs, coffee table, bookshelf, floor lamp and
    // plants — the fresh, formal stand-in for a beach break area.
    // Employees rotate here to read / drink coffee / chat.
    const terrace = new THREE.Group();
    const deck = roundedBox(4.9, 0.1, 2.9, mat(dark ? "#d9b47e" : "#e3c491", 0.75), 4.4, 0.05, 10.65, 0.03);
    terrace.add(deck);
    terrace.add(box(4.94, 0.05, 2.94, mat("#166534", 0.6), 4.4, 0.012, 10.65));
    const sunPatch = new THREE.Mesh(
      new THREE.PlaneGeometry(3.6, 2.0),
      new THREE.MeshBasicMaterial({
        color: dark ? "#ffd9a0" : "#fff3c4",
        transparent: true,
        opacity: dark ? 0.14 : 0.3,
        depthWrite: false,
      }),
    );
    sunPatch.rotation.x = -Math.PI / 2;
    sunPatch.rotation.z = 0.35;
    sunPatch.position.set(4.2, 0.115, 10.55);
    terrace.add(sunPatch);
    const rug = cylinder(1.55, 1.55, 0.03, mat(dark ? "#cfe3d2" : "#dcead9", 0.95), 4.0, 0.12, 10.45, 36);
    terrace.add(rug);
    // Pergola posts + beams + slats
    const pergolaMat = mat(dark ? "#f2e8d5" : "#ffffff", 0.6);
    for (const [px, pz] of [[2.25, 9.55], [6.55, 9.55], [2.25, 11.75], [6.55, 11.75]] as const) {
      terrace.add(roundedBox(0.16, 3.3, 0.16, pergolaMat, px, 1.65, pz, 0.03));
    }
    terrace.add(box(4.6, 0.16, 0.18, pergolaMat, 4.4, 3.32, 9.55));
    terrace.add(box(4.6, 0.16, 0.18, pergolaMat, 4.4, 3.32, 11.75));
    for (let i = 0; i < 7; i++) {
      terrace.add(box(0.14, 0.1, 2.5, mat(dark ? "#cfa96f" : "#c8a06b", 0.65), 2.55 + i * 0.62, 3.48, 10.65));
    }
    // String lights under the pergola (bright at night too)
    for (let i = 0; i < 6; i++) {
      const bx = 2.7 + i * 0.68;
      const sag = Math.sin((i / 5) * Math.PI) * 0.22;
      terrace.add(cylinder(0.015, 0.015, 0.24 + sag, mat("#3a3d42", 0.5), bx, 3.2 - sag / 2, 10.65));
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 14, 10),
        new THREE.MeshStandardMaterial({
          color: "#fff3d6",
          emissive: "#ffca7a",
          emissiveIntensity: dark ? 3.2 : 1.4,
        }),
      );
      bulb.position.set(bx, 3.02 - sag, 10.65);
      terrace.add(bulb);
    }
    // Two armchairs facing into the office + coffee table between
    const armchair = (x: number, z: number, rotY: number, color: string) => {
      const chair = new THREE.Group();
      chair.position.set(x, 0.1, z);
      chair.rotation.y = rotY;
      const fabric = mat(color, 0.9);
      chair.add(roundedBox(1.05, 0.42, 0.95, fabric, 0, 0.42, 0, 0.12));
      chair.add(roundedBox(1.05, 0.95, 0.3, fabric, 0, 0.92, -0.42, 0.12));
      chair.add(roundedBox(0.26, 0.62, 0.95, fabric, -0.55, 0.68, 0, 0.1));
      chair.add(roundedBox(0.26, 0.62, 0.95, fabric, 0.55, 0.68, 0, 0.1));
      chair.add(roundedBox(0.5, 0.5, 0.16, mat("#e8dcc3", 0.9), 0.18, 0.82, -0.26, 0.08));
      for (const [lx, lz] of [[-0.42, 0.36], [0.42, 0.36], [-0.42, -0.36], [0.42, -0.36]] as const) {
        chair.add(cylinder(0.035, 0.035, 0.24, mat("#5b4632", 0.7), lx, 0.12, lz));
      }
      return chair;
    };
    terrace.add(armchair(2.95, 10.6, Math.PI + 0.18, dark ? "#82b294" : "#8fb8a0"));
    terrace.add(armchair(5.15, 10.6, Math.PI - 0.18, dark ? "#d9a05b" : "#e0aa6e"));
    terrace.add(cylinder(0.52, 0.52, 0.07, mat(dark ? "#cfa96f" : "#c8a06b", 0.6), 4.05, 0.62, 10.35, 28));
    terrace.add(cylinder(0.06, 0.08, 0.52, mat("#3a3d42", 0.4, 0.6), 4.05, 0.36, 10.35));
    terrace.add(roundedBox(0.42, 0.06, 0.3, mat("#0e7490", 0.8), 3.92, 0.69, 10.3, 0.015));
    terrace.add(cylinder(0.08, 0.065, 0.18, mat("#ffffff", 0.5), 4.28, 0.75, 10.48));
    // Bookshelf on the east side with colourful spines
    const terraceShelf = new THREE.Group();
    terraceShelf.position.set(6.42, 0.1, 11.05);
    terraceShelf.rotation.y = -Math.PI / 2;
    const terraceShelfMat = mat(dark ? "#e3d7bd" : "#f3ead9", 0.7);
    terraceShelf.add(box(0.08, 2.0, 0.34, terraceShelfMat, -0.62, 1.0, 0));
    terraceShelf.add(box(0.08, 2.0, 0.34, terraceShelfMat, 0.62, 1.0, 0));
    const spineColors = ["#166534", "#0e7490", "#c2410c", "#1e40af", "#be185d", "#b45309", "#6d28d9"];
    for (let level = 0; level < 4; level++) {
      const sy = 0.18 + level * 0.5;
      terraceShelf.add(box(1.32, 0.07, 0.36, terraceShelfMat, 0, sy, 0));
      let bx = -0.52;
      for (let b = 0; b < 7; b++) {
        const bw = 0.09 + ((level * 7 + b * 3) % 4) * 0.025;
        const bh = 0.3 + ((level + b * 2) % 3) * 0.05;
        terraceShelf.add(
          roundedBox(bw, bh, 0.24, mat(spineColors[(level * 3 + b) % spineColors.length] ?? "#166534", 0.8), bx + bw / 2, sy + 0.035 + bh / 2, 0, 0.012),
        );
        bx += bw + 0.035;
      }
    }
    terraceShelf.add(box(1.32, 0.08, 0.38, terraceShelfMat, 0, 2.04, 0));
    terrace.add(terraceShelf);
    // Floor lamp + plants
    terrace.add(cylinder(0.24, 0.28, 0.06, mat("#26282d", 0.5), 2.5, 0.13, 11.45));
    terrace.add(cylinder(0.03, 0.03, 2.3, mat("#26282d", 0.5), 2.5, 1.28, 11.45));
    terrace.add(cylinder(0.28, 0.4, 0.5, mat("#f3ead9", 0.7), 2.5, 2.6, 11.45, 24));
    const terraceBulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 14, 10),
      new THREE.MeshStandardMaterial({ color: "#fff3d6", emissive: "#ffca7a", emissiveIntensity: dark ? 2.8 : 1.6 }),
    );
    terraceBulb.position.set(2.5, 2.46, 11.45);
    terrace.add(terraceBulb);
    const terracePlant = plant(1.15);
    terracePlant.position.set(6.15, 0.1, 9.85);
    terrace.add(terracePlant);
    const terracePlant2 = plant(0.9, "#1f3d2a");
    terracePlant2.position.set(2.55, 0.1, 9.9);
    terrace.add(terracePlant2);
    room.add(terrace);
    const terraceSign = textSign("阳光休闲角", 2.1, 0.56, { bg: "#14532d", fg: "#ffffff", fontPx: 190 });
    terraceSign.position.set(4.4, 2.92, 9.48);
    room.add(terraceSign);

    // Linear ceiling lights over the desk rows (regular office grid)
    const linearLightMat = new THREE.MeshStandardMaterial({
      color: "#ffffff",
      emissive: "#fff6e0",
      emissiveIntensity: dark ? 2.8 : 0.9,
      roughness: 0.4,
    });
    for (const lx of [-9.6, 0, 9.6]) {
      for (const lz of [-5.8, 4.4]) {
        const bar = new THREE.Group();
        bar.position.set(lx, 8.7, lz);
        bar.add(roundedBox(3.8, 0.09, 0.34, linearLightMat, 0, 0, 0, 0.03));
        for (const side of [-1, 1]) {
          bar.add(cylinder(0.02, 0.02, 1.1, mat("#9aa3ad", 0.4, 0.6), side * 1.6, 0.58, 0));
        }
        room.add(bar);
      }
    }

    // Clean wall signage above the windows
    const wallSignTexture = canvasTexture(2048, 256, (ctx, cw, ch) => {
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = "#14532d";
      ctx.font = "800 96px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AI 公司 · 调度 / 调研 / 写作 / 开发 / 运营 / 质检", cw / 2, ch / 2 + 4);
    });
    const wallSign = new THREE.Mesh(
      new THREE.PlaneGeometry(11.5, 1.45),
      new THREE.MeshBasicMaterial({ map: wallSignTexture, transparent: true }),
    );
    wallSign.position.set(0, 9.6, -9.64);
    room.add(wallSign);

    // Pendant lamps over the centre aisle
    for (const px of [-8.2, 0, 8.2]) {
      const pendant = new THREE.Group();
      pendant.position.set(px, 0, 1.4);
      pendant.add(cylinder(0.025, 0.025, 2.6, mat("#2a2d33", 0.5), 0, 9.0, 0));
      const shade = cylinder(0.18, 0.62, 0.62, mat(dark ? "#2e7d4f" : "#ffffff", 0.45, 0.25), 0, 7.55, 0, 28);
      pendant.add(shade);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.17, 18, 14),
        new THREE.MeshStandardMaterial({
          color: "#fff3d6",
          emissive: "#ffca7a",
          emissiveIntensity: dark ? 3.4 : 1.5,
        }),
      );
      bulb.position.y = 7.28;
      pendant.add(bulb);
      room.add(pendant);
    }

    // Corner plants
    const bigPlant = plant(1.7);
    bigPlant.position.set(14.3, 0, -8.0);
    room.add(bigPlant);
    const plant2 = plant(1.35, "#3f6212");
    plant2.position.set(-14.4, 0, -8.1);
    room.add(plant2);
    const plant3 = plant(1.5, "#7c4a2d");
    plant3.position.set(14.4, 0, 10.3);
    room.add(plant3);
    const plant4 = plant(1.1);
    plant4.position.set(-2.85, 0, 11.15);
    room.add(plant4);

    // Walkway runners: the aisles employees actually walk along
    const runnerMat = mat(dark ? "#e8dfc8" : "#e3e9dc", 0.95);
    const runner = (w: number, d: number, x: number, z: number) => {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(w, 0.016, d), runnerMat);
      strip.position.set(x, 0.008, z);
      strip.receiveShadow = true;
      room.add(strip);
    };
    runner(27, 1.9, 0, 0.8); // central corridor between the desk rows
    runner(1.8, 18.5, -5.5, 0.7); // left aisle
    runner(1.8, 18.5, 5.5, 0.7); // right aisle
    runner(27, 1.5, 0, -8.5); // back corridor behind the chairs
    runner(16, 1.6, 1.8, 10.0); // front corridor
    runner(1.6, 9.5, -13.3, 1.3); // along the whiteboard / shelf wall
    runner(1.6, 12, 13.4, 1.5); // along the tea corner

    // Tea corner: water cooler employees visit when idle
    const cooler = new THREE.Group();
    cooler.position.set(14.9, 0, -1.0);
    cooler.add(roundedBox(0.66, 1.18, 0.66, mat(dark ? "#faf5ea" : "#ffffff", 0.55), 0, 0.59, 0, 0.06));
    cooler.add(roundedBox(0.5, 0.34, 0.05, mat("#166534", 0.55), -0.32, 0.86, 0, 0.02));
    const bottle = cylinder(
      0.25,
      0.27,
      0.66,
      new THREE.MeshStandardMaterial({
        color: "#7dd3fc",
        roughness: 0.2,
        transparent: true,
        opacity: 0.72,
      }),
      0,
      1.55,
      0,
      24,
    );
    cooler.add(bottle);
    cooler.add(cylinder(0.09, 0.12, 0.16, mat("#bae6fd", 0.35), 0, 1.94, 0));
    cooler.add(ball(0.05, mat("#dc2626", 0.45), -0.36, 0.98, -0.14));
    cooler.add(ball(0.05, mat("#2563eb", 0.45), -0.36, 0.98, 0.14));
    cooler.add(cylinder(0.07, 0.055, 0.16, mat("#ffffff", 0.6), -0.3, 0.42, 0.22));
    room.add(cooler);

    // ---- Tea room (right side, around the water cooler): counter with
    // coffee machine + kettle, snack shelf, fridge, bar table + stools
    const teaRoom = new THREE.Group();
    const teaRug = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.03, 6.4), mat(dark ? "#dde9d4" : "#e2ecdd", 0.95));
    teaRug.position.set(14.15, 0.015, -0.9);
    teaRug.receiveShadow = true;
    teaRoom.add(teaRug);
    // Counter along the east edge
    teaRoom.add(roundedBox(0.85, 1.08, 3.9, mat(dark ? "#e3d7bd" : "#ffffff", 0.6), 15.45, 0.54, -0.9, 0.04));
    teaRoom.add(roundedBox(0.98, 0.09, 4.05, mat(dark ? "#cfa96f" : "#c8a06b", 0.5), 15.45, 1.13, -0.9, 0.03));
    teaRoom.add(box(0.04, 0.5, 3.5, mat("#166534", 0.55), 15.0, 0.62, -0.9));
    // Coffee machine with cup + steam
    const coffee = new THREE.Group();
    coffee.position.set(15.45, 1.18, -2.25);
    coffee.add(roundedBox(0.62, 0.78, 0.66, mat("#26282d", 0.45), 0, 0.39, 0, 0.06));
    coffee.add(roundedBox(0.5, 0.3, 0.05, mat("#374151", 0.45), -0.3, 0.52, 0, 0.02));
    coffee.add(ball(0.045, mat("#22c55e", 0.4), -0.33, 0.62, -0.14));
    coffee.add(ball(0.045, mat("#f59e0b", 0.4), -0.33, 0.62, 0.02));
    coffee.add(cylinder(0.05, 0.05, 0.16, mat("#8b9099", 0.35, 0.7), -0.34, 0.34, 0));
    coffee.add(cylinder(0.09, 0.07, 0.17, mat("#ffffff", 0.5), -0.36, 0.09, 0));
    coffee.add(cylinder(0.2, 0.16, 0.24, mat("#4a3220", 0.6), 0, 0.9, 0)); // bean hopper
    teaRoom.add(coffee);
    // Kettle + tea canisters + fruit bowl on the counter
    const kettle = new THREE.Group();
    kettle.position.set(15.45, 1.18, -1.15);
    kettle.add(cylinder(0.17, 0.21, 0.42, mat("#c9ccd2", 0.3, 0.8), 0, 0.21, 0, 24));
    kettle.add(cylinder(0.05, 0.05, 0.14, mat("#26282d", 0.5), 0, 0.48, 0));
    const spout = cylinder(0.035, 0.055, 0.3, mat("#c9ccd2", 0.3, 0.8), -0.2, 0.3, 0);
    spout.rotation.z = 0.7;
    kettle.add(spout);
    teaRoom.add(kettle);
    ["#166534", "#b45309", "#be185d"].forEach((cc, i) => {
      teaRoom.add(cylinder(0.11, 0.11, 0.3, mat(cc, 0.55), 15.6, 1.33, -0.45 + i * 0.32));
      teaRoom.add(cylinder(0.115, 0.115, 0.05, mat("#26282d", 0.5), 15.6, 1.5, -0.45 + i * 0.32));
    });
    teaRoom.add(cylinder(0.34, 0.2, 0.16, mat("#ffffff", 0.55), 15.4, 1.26, 0.75, 24));
    ["#f59e0b", "#dc2626", "#84cc16", "#f59e0b"].forEach((fc, i) => {
      teaRoom.add(ball(0.11, mat(fc, 0.6), 15.4 + (i % 2 - 0.5) * 0.26, 1.4, 0.75 + (Math.floor(i / 2) - 0.5) * 0.26));
    });
    // Snack shelf with colourful boxes + microwave
    const snackShelf = new THREE.Group();
    snackShelf.position.set(15.5, 0, 1.85);
    snackShelf.add(roundedBox(0.7, 2.5, 1.15, mat(dark ? "#e3d7bd" : "#f3ead9", 0.7), 0, 1.25, 0, 0.04));
    const snackCols = ["#f59e0b", "#dc2626", "#22c55e", "#38bdf8", "#f472b6", "#a78bfa"];
    for (let level = 0; level < 3; level++) {
      const y = 0.55 + level * 0.62;
      snackShelf.add(box(0.06, 0.05, 1.05, mat("#c8a06b", 0.6), -0.36, y - 0.16, 0));
      for (let i = 0; i < 4; i++) {
        snackShelf.add(roundedBox(0.3, 0.42, 0.2,
          mat(snackCols[(level * 4 + i) % snackCols.length] ?? "#f59e0b", 0.7),
          -0.18, y + 0.08, -0.4 + i * 0.27, 0.02));
      }
    }
    snackShelf.add(roundedBox(0.55, 0.42, 0.8, mat("#26282d", 0.5), -0.05, 2.72, 0, 0.04)); // microwave
    snackShelf.add(box(0.04, 0.3, 0.52, mat("#7dd3fc", 0.35), -0.34, 2.72, -0.08));
    teaRoom.add(snackShelf);
    // Fridge at the north end
    const fridge = new THREE.Group();
    fridge.position.set(15.35, 0, -3.75);
    fridge.add(roundedBox(0.95, 2.5, 1.0, mat(dark ? "#faf5ea" : "#eef1f4", 0.4, 0.3), 0, 1.25, 0, 0.05));
    fridge.add(box(0.04, 0.03, 0.9, mat("#9aa3ad", 0.4, 0.6), -0.49, 1.72, 0));
    fridge.add(box(0.05, 0.55, 0.07, mat("#9aa3ad", 0.35, 0.7), -0.5, 1.35, 0.36));
    fridge.add(box(0.03, 0.3, 0.24, mat("#fde68a", 0.85), -0.49, 2.05, -0.15));
    fridge.add(box(0.03, 0.24, 0.2, mat("#bbf7d0", 0.85), -0.49, 1.98, 0.2));
    teaRoom.add(fridge);
    // Bar table + high stools
    const barTable = new THREE.Group();
    barTable.position.set(13.85, 0, 1.15);
    barTable.add(cylinder(0.78, 0.78, 0.08, mat(dark ? "#cfa96f" : "#ffffff", 0.5), 0, 1.32, 0, 28));
    barTable.add(cylinder(0.06, 0.08, 1.28, mat("#3a3d42", 0.4, 0.6), 0, 0.66, 0));
    barTable.add(cylinder(0.42, 0.48, 0.06, mat("#3a3d42", 0.4, 0.6), 0, 0.03, 0, 24));
    barTable.add(cylinder(0.085, 0.07, 0.18, mat("#c2410c", 0.5), -0.3, 1.45, 0.18));
    barTable.add(cylinder(0.085, 0.07, 0.18, mat("#0e7490", 0.5), 0.34, 1.45, -0.22));
    teaRoom.add(barTable);
    for (const [sx, sz] of [[12.95, 0.55], [12.95, 1.75], [14.55, 2.05]] as [number, number][]) {
      const stool = new THREE.Group();
      stool.position.set(sx, 0, sz);
      stool.add(cylinder(0.34, 0.34, 0.09, mat("#166534", 0.6), 0, 0.92, 0, 24));
      stool.add(cylinder(0.045, 0.045, 0.88, mat("#8b9099", 0.35, 0.7), 0, 0.46, 0));
      stool.add(cylinder(0.3, 0.34, 0.05, mat("#3a3d42", 0.4, 0.6), 0, 0.03, 0, 24));
      const footRing = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.025, 8, 24), mat("#8b9099", 0.35, 0.7));
      footRing.rotation.x = Math.PI / 2;
      footRing.position.y = 0.32;
      stool.add(footRing);
      teaRoom.add(stool);
    }
    const teaSign = textSign("茶水间", 1.9, 0.62, { bg: "#14532d", fg: "#ffffff", fontPx: 210 });
    teaSign.position.set(14.3, 3.9, -0.9);
    teaSign.rotation.y = -0.5;
    teaRoom.add(teaSign);
    room.add(teaRoom);

    // ---- Printer / copier station on the left wall
    const printerStation = new THREE.Group();
    printerStation.position.set(-15.35, 0, -0.85);
    printerStation.rotation.y = Math.PI / 2;
    printerStation.add(roundedBox(1.7, 0.85, 0.8, mat(dark ? "#e3d7bd" : "#ffffff", 0.65), 0, 0.43, 0, 0.04));
    printerStation.add(box(1.45, 0.05, 0.03, mat("#166534", 0.5), 0, 0.62, 0.41));
    printerStation.add(box(1.45, 0.05, 0.03, mat("#166534", 0.5), 0, 0.32, 0.41));
    const copier = new THREE.Group();
    copier.position.set(-0.15, 0.86, 0);
    copier.add(roundedBox(1.25, 0.62, 0.72, mat("#e5e7eb", 0.5), 0, 0.31, 0, 0.05));
    copier.add(roundedBox(1.15, 0.1, 0.62, mat("#c9ccd2", 0.45), 0, 0.67, 0, 0.03));
    copier.add(box(0.85, 0.04, 0.5, mat("#ffffff", 0.85), 0, 0.74, 0.02));
    copier.add(roundedBox(0.42, 0.3, 0.05, mat("#10151c", 0.4), 0.32, 0.5, 0.37, 0.02));
    const copierLight = new THREE.Mesh(
      new THREE.CircleGeometry(0.04, 12),
      new THREE.MeshStandardMaterial({ color: "#bbf7d0", emissive: "#22c55e", emissiveIntensity: 1.6 }),
    );
    copierLight.position.set(-0.42, 0.52, 0.37);
    copier.add(copierLight);
    copier.add(box(0.7, 0.03, 0.44, mat("#ffffff", 0.85), 0, 0.18, 0.44)); // output sheet
    printerStation.add(copier);
    // Paper reams beside the copier
    printerStation.add(roundedBox(0.5, 0.34, 0.38, mat("#f3ead9", 0.85), 0.62, 1.03, 0.05, 0.02));
    printerStation.add(box(0.52, 0.08, 0.4, mat("#38bdf8", 0.7), 0.62, 1.12, 0.05));
    room.add(printerStation);
    tagAction(printerStation, "archive");
    const printSign = textSign("打印区", 1.4, 0.48, { bg: "#ffffff", fg: "#14532d", fontPx: 210 });
    printSign.position.set(-15.9, 3.1, -0.85);
    printSign.rotation.y = Math.PI / 2;
    room.add(printSign);

    // ---- Green plant walls on the back wall between the windows
    for (const gx of [-5.25, 5.25]) {
      const greenWall = new THREE.Group();
      greenWall.position.set(gx, 5.35, -9.6);
      greenWall.add(roundedBox(2.3, 4.7, 0.14, mat(dark ? "#d3e6cc" : "#dcead9", 0.9), 0, 0, 0, 0.05));
      const leafCols = ["#2e7d46", "#3c9957", "#256b3a", "#48a866", "#65b57e"];
      let leafSeed = Math.round(gx * 100) + 500;
      const leafRand = () => {
        leafSeed = (leafSeed * 9301 + 49297) % 233280;
        return leafSeed / 233280;
      };
      for (let i = 0; i < 46; i++) {
        const leaf = ball(0.2 + leafRand() * 0.17, mat(leafCols[i % leafCols.length] ?? "#2e7d46", 0.85),
          -0.95 + leafRand() * 1.9, -2.1 + leafRand() * 4.2, 0.14 + leafRand() * 0.12);
        leaf.scale.set(1, 0.82, 0.55);
        greenWall.add(leaf);
      }
      room.add(greenWall);
    }

    // ---- Enterprise culture wall (left wall) + announcement board (back)
    const cultureTexture = canvasTexture(1024, 768, (ctx, cw, ch) => {
      ctx.fillStyle = dark ? "#f2e8d5" : "#ffffff";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = "#14532d";
      ctx.font = "800 84px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("企业文化", 64, 128);
      ctx.fillStyle = "#111111";
      ctx.font = "700 62px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ["靠谱交付", "主动上报", "不闷着卡住", "复盘沉淀"].forEach((line, i) => {
        ctx.fillStyle = "#166534";
        ctx.beginPath();
        ctx.arc(96, 238 + i * 128, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#111111";
        ctx.fillText(line, 148, 262 + i * 128);
      });
    });
    const cultureWall = new THREE.Group();
    cultureWall.position.set(-15.96, 4.5, -8.35);
    cultureWall.rotation.y = Math.PI / 2;
    cultureWall.add(roundedBox(2.9, 2.2, 0.09, mat("#14532d", 0.6), 0, 0, -0.03, 0.04));
    const cultureFace = new THREE.Mesh(
      new THREE.PlaneGeometry(2.72, 2.02),
      new THREE.MeshStandardMaterial({ map: cultureTexture, roughness: 0.6 }),
    );
    cultureFace.position.z = 0.025;
    cultureWall.add(cultureFace);
    room.add(cultureWall);
    tagAction(cultureWall, "board");

    const noticeTexture = canvasTexture(1024, 640, (ctx, cw, ch) => {
      ctx.fillStyle = dark ? "#e9dcc4" : "#e9dcc4";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = "#14532d";
      ctx.font = "800 72px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("公告栏", 56, 104);
      const notes = ["#ffffff", "#fde68a", "#bbf7d0", "#fbcfe8", "#bfdbfe", "#ffffff"];
      notes.forEach((nc, i) => {
        const nx = 70 + (i % 3) * 310;
        const ny = 160 + Math.floor(i / 3) * 230;
        ctx.save();
        ctx.translate(nx + 130, ny + 95);
        ctx.rotate((i % 3 - 1) * 0.045);
        ctx.fillStyle = nc;
        ctx.fillRect(-130, -95, 260, 190);
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.arc(0, -78, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "rgba(17,17,17,0.4)";
        for (let r = 0; r < 3; r++) {
          roundRectPath(ctx, -100, -38 + r * 48, 200 - r * 36, 20, 10);
          ctx.fill();
        }
        ctx.restore();
      });
    });
    const noticeBoard = new THREE.Group();
    noticeBoard.position.set(13.85, 4.85, -9.62);
    noticeBoard.add(roundedBox(3.0, 1.95, 0.09, mat("#8a6a42", 0.7), 0, 0, -0.03, 0.04));
    const noticeFace = new THREE.Mesh(
      new THREE.PlaneGeometry(2.84, 1.78),
      new THREE.MeshStandardMaterial({ map: noticeTexture, roughness: 0.7 }),
    );
    noticeFace.position.z = 0.025;
    noticeBoard.add(noticeFace);
    room.add(noticeBoard);
    tagAction(noticeBoard, "board");

    // ---- Reception desk (front-right): sign, computer, bell, visitor chairs
    const reception = new THREE.Group();
    reception.position.set(8.7, 0, 10.85);
    reception.add(roundedBox(3.3, 1.12, 0.95, mat(dark ? "#e3d7bd" : "#ffffff", 0.55), 0, 0.56, 0, 0.06));
    reception.add(roundedBox(3.45, 0.09, 1.05, mat(dark ? "#cfa96f" : "#e9dcc4", 0.45), 0, 1.16, 0, 0.03));
    reception.add(roundedBox(2.9, 0.72, 0.06, mat("#14532d", 0.55), 0, 0.55, 0.5, 0.03));
    const receptionSign = textSign("前台接待", 2.0, 0.5, { fg: "#ffffff", fontPx: 200 });
    receptionSign.position.set(0, 0.55, 0.54);
    reception.add(receptionSign);
    // Computer + phone + bell + visitor log on the counter
    reception.add(roundedBox(0.95, 0.6, 0.05, mat("#17191d", 0.45), -0.85, 1.62, -0.18, 0.03));
    reception.add(box(0.08, 0.34, 0.08, mat("#8b9099", 0.35, 0.7), -0.85, 1.32, -0.18));
    reception.add(roundedBox(0.72, 0.04, 0.26, mat("#26282d", 0.5), -0.85, 1.23, 0.08, 0.02));
    reception.add(roundedBox(0.42, 0.09, 0.34, mat("#26282d", 0.5), 0.25, 1.25, -0.1, 0.03));
    const bell = ball(0.11, mat("#c9a227", 0.3, 0.8), 1.05, 1.27, 0.22);
    bell.scale.y = 0.72;
    reception.add(bell);
    reception.add(cylinder(0.13, 0.15, 0.04, mat("#26282d", 0.5), 1.05, 1.22, 0.22));
    const logBook = box(0.55, 0.04, 0.4, mat("#ffffff", 0.85), 0.85, 1.23, -0.22);
    logBook.rotation.y = 0.25;
    reception.add(logBook);
    const receptionPlant = plant(0.62, "#ffffff");
    receptionPlant.position.set(1.45, 1.2, -0.25);
    reception.add(receptionPlant);
    room.add(reception);
    tagAction(reception, "dispatch");
    for (const cx of [6.35, 11.05]) {
      const visitorChair = chairUnit("#166534");
      visitorChair.position.set(cx, 0, 10.7);
      visitorChair.rotation.y = cx < 8.7 ? 0.9 : -0.9;
      visitorChair.scale.setScalar(0.92);
      room.add(visitorChair);
    }
    const receptionSignTop = textSign("前台", 1.3, 0.46, { bg: "#14532d", fg: "#ffffff", fontPx: 230 });
    receptionSignTop.position.set(8.7, 3.7, 10.85);
    room.add(receptionSignTop);

    // ---- Automation robot (front-right corner): opens automation templates
    const robot = new THREE.Group();
    robot.position.set(12.8, 0, 9.4);
    robot.rotation.y = -0.55;
    robot.add(cylinder(0.72, 0.85, 0.22, mat("#1f3d2a", 0.5), 0, 0.11, 0, 28));
    for (const side of [-1, 1]) {
      const wheel = cylinder(0.24, 0.24, 0.16, mat("#26282d", 0.5), side * 0.62, 0.24, 0, 20);
      wheel.rotation.z = Math.PI / 2;
      robot.add(wheel);
    }
    robot.add(roundedBox(1.15, 1.25, 0.85, mat(dark ? "#e3d7bd" : "#ffffff", 0.55), 0, 1.05, 0, 0.18));
    robot.add(roundedBox(0.72, 0.5, 0.06, mat("#0d1512", 0.4), 0, 1.18, 0.44, 0.05));
    const robotLight = new THREE.Mesh(
      new THREE.CircleGeometry(0.13, 24),
      new THREE.MeshStandardMaterial({ color: "#bbf7d0", emissive: "#22c55e", emissiveIntensity: 1.6 }),
    );
    robotLight.position.set(0, 1.18, 0.48);
    robot.add(robotLight);
    for (const side of [-1, 1]) {
      const arm = capsule(0.13, 0.55, mat("#166534", 0.55), side * 0.72, 1.05, 0.08);
      arm.rotation.z = side * 0.35;
      robot.add(arm);
      robot.add(ball(0.15, mat("#26282d", 0.5), side * 0.88, 0.62, 0.14));
    }
    robot.add(cylinder(0.16, 0.2, 0.22, mat("#8b9099", 0.35, 0.7), 0, 1.8, 0));
    robot.add(roundedBox(1.05, 0.85, 0.8, mat(dark ? "#faf5ea" : "#f3ead9", 0.55), 0, 2.35, 0, 0.22));
    robot.add(roundedBox(0.85, 0.55, 0.06, mat("#10151c", 0.35), 0, 2.38, 0.41, 0.08));
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(
        new THREE.CircleGeometry(0.09, 20),
        new THREE.MeshStandardMaterial({ color: "#bbf7d0", emissive: "#4ade80", emissiveIntensity: 2 }),
      );
      eye.position.set(side * 0.22, 2.45, 0.45);
      robot.add(eye);
    }
    const robotSmile = new THREE.Mesh(
      new THREE.TorusGeometry(0.14, 0.025, 8, 18, Math.PI),
      mat("#4ade80", 0.4),
    );
    robotSmile.position.set(0, 2.28, 0.45);
    robotSmile.rotation.z = Math.PI;
    robot.add(robotSmile);
    robot.add(cylinder(0.03, 0.03, 0.5, mat("#8b9099", 0.35, 0.7), 0, 3.0, 0));
    const antennaBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 18, 14),
      new THREE.MeshStandardMaterial({ color: "#fde68a", emissive: "#f59e0b", emissiveIntensity: 1.4 }),
    );
    antennaBall.position.y = 3.32;
    robot.add(antennaBall);
    // Little gear badge on the chest side
    const gear = cylinder(0.2, 0.2, 0.08, mat("#f59e0b", 0.45, 0.4), 0.42, 0.72, 0.44, 8);
    gear.rotation.x = Math.PI / 2;
    robot.add(gear);
    scene.add(robot);
    tagAction(robot, "automation");

    // ---- Coordinator big dispatch screen (live counts, hi-res canvas)
    const bigScreenCanvas = document.createElement("canvas");
    bigScreenCanvas.width = 2048;
    bigScreenCanvas.height = 1024;
    const bigScreenTexture = new THREE.CanvasTexture(bigScreenCanvas);
    bigScreenTexture.colorSpace = THREE.SRGBColorSpace;
    bigScreenTexture.anisotropy = 16;
    bigScreenTexture.minFilter = THREE.LinearMipmapLinearFilter;
    bigScreenTexture.magFilter = THREE.LinearFilter;
    const drawBigScreen = () => {
      const ctx = bigScreenCanvas.getContext("2d");
      if (!ctx) return;
      const { counts: c, departments: depts } = dataRef.current;
      ctx.fillStyle = "#0d1512";
      ctx.fillRect(0, 0, 2048, 1024);
      ctx.fillStyle = c.blocked > 0 ? "#dc2626" : "#166534";
      ctx.fillRect(0, 0, 2048, 20);
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 128px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("调度台", 112, 208);
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.font = "64px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.fillText("AI 公司 · 实时状态", 116, 312);
      if (c.blocked > 0) {
        // Blocked badge: first thing the owner sees on opening
        ctx.fillStyle = "#dc2626";
        roundRectPath(ctx, 1250, 92, 686, 150, 75);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "800 76px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`⚠ 受阻 ${c.blocked} · 需负责人决定`, 1593, 192);
        ctx.textAlign = "left";
      } else if (meetingInfo.phase !== "idle") {
        ctx.fillStyle = "#14532d";
        roundRectPath(ctx, 1250, 92, 686, 150, 75);
        ctx.fill();
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.fillStyle = "#ffffff";
        ctx.font = "800 72px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(meetingInfo.phase === "gathering" ? "召集会议中…" : "会议进行中", 1593, 192);
        ctx.textAlign = "left";
      }
      const stats: [number, string, string][] = [
        [c.active, "进行中", "#4ade80"],
        [c.review, "待验收", "#fbbf24"],
        [c.blocked, "受阻", c.blocked > 0 ? "#f87171" : "rgba(255,255,255,0.45)"],
        [c.delivered, "累计交付", "#4ade80"],
      ];
      stats.forEach(([value, label, color], i) => {
        const x = 112 + i * 480;
        ctx.fillStyle = color;
        ctx.font = "800 230px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.fillText(String(value), x, 660);
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.font = "68px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.fillText(label, x + 8, 772);
      });
      depts.forEach((d, i) => {
        const x = 140 + i * 330;
        ctx.fillStyle = d.blocked ? "#f87171" : d.busy ? "#4ade80" : "rgba(255,255,255,0.32)";
        ctx.beginPath();
        ctx.arc(x, 904, 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = d.blocked ? "#fecaca" : "rgba(255,255,255,0.9)";
        ctx.font = "800 64px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.fillText(d.blocked ? `${d.name} !` : d.name, x + 52, 928);
      });
      bigScreenTexture.needsUpdate = true;
    };
    drawBigScreen();
    const bigScreen = new THREE.Group();
    bigScreen.position.set(0, 0, -5.9);
    bigScreen.scale.setScalar(1.18);
    bigScreen.add(box(0.16, 1.5, 0.16, mat("#2a2d33", 0.45, 0.5), -1.9, 0.75, 0));
    bigScreen.add(box(0.16, 1.5, 0.16, mat("#2a2d33", 0.45, 0.5), 1.9, 0.75, 0));
    bigScreen.add(roundedBox(5.3, 2.75, 0.14, mat("#14171b", 0.45), 0, 2.75, 0, 0.05));
    const bigFace = new THREE.Mesh(
      new THREE.PlaneGeometry(5.05, 2.52),
      new THREE.MeshStandardMaterial({
        map: bigScreenTexture,
        emissive: "#ffffff",
        emissiveMap: bigScreenTexture,
        emissiveIntensity: 0.75,
        roughness: 0.4,
      }),
    );
    bigFace.position.set(0, 2.75, 0.08);
    bigScreen.add(bigFace);
    scene.add(bigScreen);
    tagAction(bigScreen, "dispatch");

    // ---- Trade zones
    type DeptVisual = {
      id: string;
      orb: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial> | null;
      beam: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial> | null;
      beamPositions: Float32Array | null;
      curve: THREE.QuadraticBezierCurve3 | null;
    };
    const visuals: DeptVisual[] = [];
    const deskVisuals = new Map<string, DeskVisual>();

    dataRef.current.departments.forEach((dept) => {
      const zone = ZONES[dept.id] ?? { x: 0, z: 0, rotY: 0, side: 1 as const };
      const isCoordinator = dept.id === "coordinator";
      const group = new THREE.Group();
      group.position.set(zone.x, 0, zone.z);
      group.rotation.y = zone.rotY;

      // Soft trade-colour rug
      const rugColor = new THREE.Color(dept.color).lerp(new THREE.Color(dark ? "#f2e8d5" : "#ffffff"), dark ? 0.8 : 0.84);
      const rug = new THREE.Mesh(
        new THREE.BoxGeometry(isCoordinator ? 7.0 : 6.0, 0.03, isCoordinator ? 4.4 : 3.9),
        new THREE.MeshStandardMaterial({ color: rugColor, roughness: 0.95 }),
      );
      rug.position.y = 0.015;
      rug.receiveShadow = true;
      group.add(rug);

      group.add(deskUnit(dept, (id, visual) => deskVisuals.set(id, visual)));
      const chair = chairUnit(dept.color);
      chair.position.set(isCoordinator ? 0.62 : 0, 0, -1.0);
      group.add(chair);

      if (!isCoordinator) {
        // Nameplate on the desk front: trade + lead
        const nameplate = textSign(`${dept.name} · ${dept.lead}`, 1.35, 0.34, {
          bg: "#ffffff",
          fg: dept.color,
          fontPx: 150,
        });
        nameplate.position.set(0, 0.72, 0.62);
        group.add(nameplate);

        // Side cabinet dressed per trade
        const cabinet = new THREE.Group();
        cabinet.position.set(zone.side * 2.05, 0, -0.55);
        cabinet.rotation.y = zone.side * -0.12;
        cabinet.add(roundedBox(1.15, 0.95, 0.6, mat(dark ? "#e3d7bd" : "#ffffff", 0.7), 0, 0.48, 0, 0.04));
        cabinet.add(box(0.95, 0.06, 0.03, mat(dept.color, 0.5), 0, 0.72, 0.31));
        cabinet.add(box(0.95, 0.06, 0.03, mat(dept.color, 0.5), 0, 0.42, 0.31));
        if (dept.id === "research") {
          // Binder row + chart board leaning behind
          const binderCols = ["#b45309", "#374151", "#0e7490", "#166534", "#6d28d9"];
          binderCols.forEach((bc, i) => {
            cabinet.add(roundedBox(0.16, 0.62, 0.42, mat(bc, 0.75), -0.38 + i * 0.19, 1.27, 0.02, 0.015));
            cabinet.add(box(0.1, 0.14, 0.02, mat("#ffffff", 0.85), -0.38 + i * 0.19, 1.36, 0.24));
          });
          const chartBoard = roundedBox(0.95, 0.7, 0.05, mat("#ffffff", 0.7), 0, 1.5, -0.34, 0.02);
          chartBoard.rotation.x = -0.16;
          cabinet.add(chartBoard);
          [0.22, 0.38, 0.3, 0.5].forEach((bh, i) => {
            cabinet.add(box(0.14, bh, 0.03, mat(dept.color, 0.6), -0.32 + i * 0.21, 1.32 + bh / 2, -0.3));
          });
        } else if (dept.id === "content") {
          // Mini bookshelf + plant
          const bookCols = ["#c2410c", "#166534", "#1e40af", "#b45309", "#be185d", "#374151"];
          bookCols.forEach((bc, i) => {
            const bk = roundedBox(0.13, 0.52 + (i % 3) * 0.07, 0.36, mat(bc, 0.8), -0.42 + i * 0.15, 1.24, 0.04, 0.012);
            if (i === 5) bk.rotation.z = 0.18;
            cabinet.add(bk);
          });
          const p = plant(0.5);
          p.position.set(0.42, 0.96, -0.08);
          cabinet.add(p);
        } else if (dept.id === "dev") {
          // Mini server rack with LED rows
          cabinet.add(roundedBox(0.78, 0.85, 0.55, mat("#1c1f24", 0.5), 0, 1.39, 0, 0.04));
          for (let row = 0; row < 4; row++) {
            cabinet.add(box(0.64, 0.1, 0.03, mat("#2c313a", 0.5), 0, 1.12 + row * 0.19, 0.29));
            for (let ledI = 0; ledI < 3; ledI++) {
              const led = new THREE.Mesh(
                new THREE.CircleGeometry(0.026, 10),
                new THREE.MeshStandardMaterial({
                  color: "#bbf7d0",
                  emissive: (row + ledI) % 4 === 2 ? "#f59e0b" : "#22c55e",
                  emissiveIntensity: 1.6,
                }),
              );
              led.position.set(-0.22 + ledI * 0.14, 1.12 + row * 0.19, 0.31);
              cabinet.add(led);
            }
          }
        } else if (dept.id === "ops") {
          // Kanban board standing on the cabinet + filing boxes
          const kanbanTexture = canvasTexture(640, 480, (ctx, cw, ch) => {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, cw, ch);
            ctx.fillStyle = dept.color;
            ctx.font = "800 52px 'PingFang SC', 'Microsoft YaHei', sans-serif";
            ctx.textAlign = "center";
            ["待办", "进行", "完成"].forEach((label, i) => ctx.fillText(label, 110 + i * 210, 72));
            const cardCols = ["#fde68a", "#bbf7d0", "#bfdbfe", "#fbcfe8"];
            for (let col = 0; col < 3; col++) {
              for (let row = 0; row < 3 - (col === 2 ? 1 : 0); row++) {
                ctx.fillStyle = cardCols[(col + row) % cardCols.length] ?? "#fde68a";
                roundRectPath(ctx, 28 + col * 210, 104 + row * 118, 164, 96, 12);
                ctx.fill();
              }
            }
          });
          const kanban = new THREE.Mesh(
            new THREE.PlaneGeometry(1.05, 0.79),
            new THREE.MeshStandardMaterial({ map: kanbanTexture, roughness: 0.65 }),
          );
          kanban.position.set(0, 1.42, 0.18);
          kanban.rotation.x = -0.1;
          cabinet.add(kanban);
          cabinet.add(roundedBox(1.12, 0.86, 0.05, mat("#374151", 0.55), 0, 1.42, 0.13, 0.02));
          cabinet.add(roundedBox(0.5, 0.36, 0.42, mat("#f3ead9", 0.85), -0.28, 0.18, 0.55, 0.02));
        } else {
          // QA: pass / fail bins with checked sample boxes
          cabinet.add(roundedBox(0.52, 0.42, 0.5, mat("#166534", 0.65), -0.3, 1.17, 0.02, 0.03));
          cabinet.add(roundedBox(0.52, 0.42, 0.5, mat("#b3261e", 0.65), 0.3, 1.17, 0.02, 0.03));
          const passSign = textSign("合格 ✓", 0.44, 0.2, { fg: "#ffffff", fontPx: 190 });
          passSign.position.set(-0.3, 1.2, 0.28);
          cabinet.add(passSign);
          const failSign = textSign("待改 ✗", 0.44, 0.2, { fg: "#ffffff", fontPx: 190 });
          failSign.position.set(0.3, 1.2, 0.28);
          cabinet.add(failSign);
          cabinet.add(roundedBox(0.4, 0.3, 0.36, mat("#e9dcc4", 0.85), -0.3, 1.53, 0.02, 0.02));
          cabinet.add(box(0.42, 0.07, 0.38, mat("#166534", 0.6), -0.3, 1.7, 0.02));
        }
        group.add(cabinet);

        // Trade totem sign: the two trade characters stacked vertically
        const totem = new THREE.Group();
        totem.position.set(zone.side * -2.1, 0, 0.55);
        totem.add(roundedBox(0.62, 1.75, 0.14, mat(dept.color, 0.6), 0, 0.88, 0, 0.07));
        const letterTexture = canvasTexture(256, 640, (ctx, w, h) => {
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = "#ffffff";
          ctx.font = "800 168px 'PingFang SC', 'Microsoft YaHei', sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(dept.name.slice(0, 1), w / 2, 190);
          ctx.fillText(dept.name.slice(1, 2), w / 2, 420);
        });
        const letter = new THREE.Mesh(
          new THREE.PlaneGeometry(0.54, 1.35),
          new THREE.MeshBasicMaterial({ map: letterTexture, transparent: true }),
        );
        letter.position.set(0, 0.92, 0.08);
        totem.add(letter);
        group.add(totem);
      } else {
        // Coordinator flanking plants
        for (const side of [-1, 1]) {
          const p = plant(0.95, "#1f3d2a");
          p.position.set(side * 2.6, 0, -0.4);
          group.add(p);
        }
      }

      group.traverse((obj) => {
        obj.userData.deptId = dept.id;
      });
      scene.add(group);
      pickables.push(group);

      // Dispatch beam + travelling light orb from Coordinator to this dept;
      // the far endpoint tracks the employee wherever they are walking.
      let orb: DeptVisual["orb"] = null;
      let beam: DeptVisual["beam"] = null;
      let beamPositions: Float32Array | null = null;
      let curve: THREE.QuadraticBezierCurve3 | null = null;
      if (!isCoordinator) {
        curve = new THREE.QuadraticBezierCurve3(
          new THREE.Vector3(0, 3.1, -3.2),
          new THREE.Vector3(zone.x / 2, 6.4, zone.z / 2),
          new THREE.Vector3(zone.x, 2.9, zone.z - 1.0),
        );
        beamPositions = new Float32Array(41 * 3);
        const beamGeometry = new THREE.BufferGeometry();
        beamGeometry.setAttribute("position", new THREE.BufferAttribute(beamPositions, 3));
        beam = new THREE.Line(
          beamGeometry,
          new THREE.LineBasicMaterial({ color: "#22c55e", transparent: true, opacity: 0.35 }),
        );
        beam.visible = false;
        beam.frustumCulled = false;
        scene.add(beam);
        orb = new THREE.Mesh(
          new THREE.SphereGeometry(0.14, 16, 12),
          new THREE.MeshStandardMaterial({
            color: "#bbf7d0",
            emissive: "#22c55e",
            emissiveIntensity: 2.2,
          }),
        );
        orb.visible = false;
        scene.add(orb);
      }

      visuals.push({ id: dept.id, orb, beam, beamPositions, curve });
    });

    // ---- Floating entrance labels with live badge counts
    const pills = {
      dispatch: actionPill("#22c55e"),
      board: actionPill("#f59e0b"),
      archive: actionPill("#38bdf8"),
      automation: actionPill("#f59e0b"),
    };
    pills.dispatch.sprite.position.set(0, 5.9, -5.9);
    pills.board.sprite.position.set(-13.6, 6.9, -4.2);
    pills.archive.sprite.position.set(-12.2, 6.4, 4.4);
    pills.automation.sprite.position.set(12.8, 4.4, 9.4);
    (Object.entries(pills) as [StudioAction, typeof pills.dispatch][]).forEach(([action, pill]) => {
      pill.sprite.userData.action = action;
      scene.add(pill.sprite);
      pickables.push(pill.sprite);
    });
    const drawPills = () => {
      const c = dataRef.current.counts;
      pills.dispatch.draw("下发任务 · 点员工听令");
      pills.board.draw(c.blocked > 0 ? `⚠ 任务墙 · 受阻 ${c.blocked}` : `任务墙 · 待验收 ${c.review}`);
      // While blocked, the red alert banner + task-wall chip carry this;
      // hide the in-scene pill so the banner never truncates it.
      pills.board.sprite.visible = c.blocked === 0;
      pills.archive.draw(`档案柜 · 已交付 ${c.delivered}`);
      pills.automation.draw(`自动化 · 运行中 ${c.automation}`);
    };
    drawPills();

    // ================================================================
    // Walking employees: articulated people with a waypoint graph over
    // the office aisles. Behaviour is driven by real task state:
    //   busy (in_progress subtask) -> report at the coordinator's desk, then sit
    //     at their own desk typing
    //   blocked / queued (pending) -> wait in front of the dispatch desk
    //   just finished / review / delivered -> report, then archive cabinet
    //   idle -> wander: whiteboard, shelf, sofa, tea corner, plants,
    //     visit another trade, or sit back at their own desk
    // Coordinator greets people at his desk, watches the big screen while
    // work awaits review, and otherwise mostly stays at the console.
    // ================================================================
    type Vec2 = { x: number; z: number };
    type Activity =
      | "typing"
      | "sitIdle"
      | "present"
      | "read"
      | "drink"
      | "chat"
      | "wait"
      | "alert"
      | "file"
      | "print"
      | "meeting"
      | "look";
    type Spot = {
      id: string;
      pos: Vec2;
      yaw: number;
      activity: Activity;
      access: string;
      weight: number;
      coordinatorOnly?: boolean;
      /** Sit on the sofa / armchair at this spot instead of standing. */
      sit?: boolean;
      /** Place name for the live activity label （去茶水间 / 去阳光角…). */
      label: string;
    };
    type GoalKind = "desk" | "spot" | "slot" | "standDesk" | "meeting";
    type Goal = {
      kind: GoalKind;
      spotId?: string;
      slot?: number;
      /** Meeting seat position / facing (kind === "meeting"). */
      pos?: Vec2;
      yaw?: number;
      access?: string;
      dwell: number;
      activity: Activity;
      sit?: boolean;
      label?: string;
    };
    type Pose = {
      hipL: number; hipR: number; kneeL: number; kneeR: number;
      armL: number; armR: number; elbowL: number; elbowR: number;
      armLz: number; armRz: number; headX: number; headY: number;
      bodyY: number; roll: number; sway: number; lean: number;
    };
    type Agent = {
      id: string;
      index: number;
      isCoordinator: boolean;
      rig: EmployeeRig;
      root: THREE.Group;
      label: THREE.Sprite;
      alert: THREE.Sprite;
      dot: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
      ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
      yaw: number;
      faceYaw: number;
      speed: number;
      walkSpeed: number;
      stepPhase: number;
      walkBlend: number;
      sitBlend: number;
      mode: "seated" | "standing" | "walking";
      goal: Goal | null;
      queue: Goal[];
      goalPos: Vec2 | null;
      path: THREE.Vector3[];
      pathIndex: number;
      segStart: THREE.Vector3 | null;
      departAt: number;
      dwellUntil: number;
      reservedSpot: string | null;
      reservedSlot: number | null;
      errandAt: number;
      errandGoal: Goal | null;
      /** Called to the dispatch desk by the owner （点人听令）. */
      summoned: boolean;
      greetUntil: number;
      greetPartner: string | null;
      chatWith: string | null;
      chatUntil: number;
      /** Carrying coffee / a file to a colleague （串工位递咖啡/文件）. */
      carry: "coffee" | "file" | null;
      deliverUntil: number;
      deliverKind: "coffee" | "file" | "report" | null;
      yieldUntil: number;
      yieldDir: number;
      activityText: string;
      labelDraw: (activity: string, tone: string) => void;
      pose: Pose;
      prevBusy: boolean;
      prevBlocked: boolean;
      prevQueued: number;
      prevReview: number;
      prevDeliveredDone: number;
    };

    const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const lerpNum = (a: number, b: number, k: number) => a + (b - a) * k;
    const dampNum = (a: number, b: number, lambda: number, dt: number) =>
      lerpNum(a, b, 1 - Math.exp(-lambda * dt));
    const angleDelta = (from: number, to: number) => {
      let d = (to - from) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return d;
    };
    const dist2 = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);
    const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

    const localPoint = (zone: { x: number; z: number; rotY: number }, x: number, z: number): Vec2 => {
      const c = Math.cos(zone.rotY);
      const s = Math.sin(zone.rotY);
      return { x: zone.x + x * c + z * s, z: zone.z - x * s + z * c };
    };

    // Seat (chair) position, the step-out point beside it, and the
    // walkway node that step-out connects to, per department.
    const SEAT_ACCESS: Record<string, string> = {
      coordinator: "V2", research: "B1", content: "B5", dev: "W1", ops: "E1", qa: "V4",
    };
    const seatOf = (id: string): { pos: Vec2; yaw: number; exit: Vec2; access: string } => {
      const zone = ZONES[id] ?? { x: 0, z: 0, rotY: 0, side: 1 as const };
      const exitSide = id === "content" || id === "ops" ? -1 : 1;
      return {
        pos: localPoint(zone, id === "coordinator" ? 0.62 : 0, -1.0),
        yaw: zone.rotY,
        exit: localPoint(zone, id === "coordinator" ? 1.95 : exitSide * 1.4, -1.45),
        access: SEAT_ACCESS[id] ?? "M2",
      };
    };

    // Walkway graph over the aisles (see the floor runners).
    const NODES: Record<string, Vec2> = {
      BL: { x: -13.0, z: -8.6 }, B1: { x: -9.3, z: -8.5 }, B2: { x: -4.9, z: -8.5 },
      B3: { x: 0, z: -8.5 }, B4: { x: 4.9, z: -8.5 }, B5: { x: 9.3, z: -8.5 },
      BR: { x: 12.4, z: -8.7 },
      L1: { x: -13.3, z: -4.2 }, L2: { x: -13.3, z: 0.8 },
      L3: { x: -13.3, z: 3.2 }, L4: { x: -13.3, z: 6.9 },
      W1: { x: -9.6, z: 0.8 }, M1: { x: -5.5, z: 0.8 }, M2: { x: 0, z: 1.1 },
      M3: { x: 5.5, z: 0.8 }, E1: { x: 9.6, z: 0.8 }, R1: { x: 13.4, z: 0.8 },
      V1: { x: -5.5, z: -4.9 }, V2: { x: 5.5, z: -4.9 },
      V3: { x: -5.5, z: 4.9 }, V4: { x: 5.5, z: 4.9 },
      R2: { x: 13.3, z: -4.0 }, R3: { x: 13.3, z: 4.2 },
      R4: { x: 13.3, z: 7.1 }, R5: { x: 11.0, z: 7.4 },
      FL: { x: -8.8, z: 7.5 }, F1: { x: -5.5, z: 9.4 }, F2: { x: 0, z: 10.2 },
      DOOR: { x: -8.25, z: 9.42 }, DIN: { x: -9.6, z: 9.42 },
      MN: { x: -12.5, z: 8.28 }, MS: { x: -12.5, z: 10.92 },
      NE: { x: -9.6, z: 8.28 }, SE: { x: -9.6, z: 10.92 }, MW: { x: -15.05, z: 8.28 },
      F3: { x: 5.5, z: 9.6 }, F4: { x: 9.3, z: 10.0 },
    };
    const EDGES: [string, string][] = [
      ["BL", "B1"], ["B1", "B2"], ["B2", "B3"], ["B3", "B4"], ["B4", "B5"], ["B5", "BR"],
      ["BL", "L1"], ["L1", "L2"], ["L2", "L3"], ["L3", "L4"], ["FL", "F1"],
      ["FL", "V3"], ["FL", "DOOR"], ["DOOR", "DIN"], ["DIN", "NE"], ["NE", "MN"],
      ["DIN", "SE"], ["SE", "MS"], ["MN", "MW"],
      ["L2", "W1"], ["W1", "M1"], ["M1", "M2"], ["M2", "M3"], ["M3", "E1"], ["E1", "R1"],
      ["W1", "V1"], ["E1", "V2"],
      ["V1", "M1"], ["V2", "M3"], ["V3", "M1"], ["V4", "M3"],
      ["V1", "B2"], ["V2", "B4"], ["V3", "F1"], ["V4", "F3"],
      ["R2", "BR"], ["R2", "R1"], ["R1", "R3"], ["R3", "R4"], ["R4", "R5"],
      ["R5", "F4"], ["R5", "F3"],
      ["F4", "F3"], ["F3", "F2"], ["F2", "F1"],
    ];

    // Furniture footprints the straight-line shortcuts must not cross.
    type Obstacle = { minX: number; maxX: number; minZ: number; maxZ: number };
    const OBSTACLES: Obstacle[] = [];
    const addObstacle = (cx: number, cz: number, halfX: number, halfZ: number) => {
      OBSTACLES.push({ minX: cx - halfX, maxX: cx + halfX, minZ: cz - halfZ, maxZ: cz + halfZ });
    };
    for (const dept of dataRef.current.departments) {
      const zone = ZONES[dept.id];
      if (!zone) continue;
      addObstacle(zone.x, zone.z, dept.id === "coordinator" ? 1.95 : 1.5, 0.8);
      if (dept.id !== "coordinator") {
        const cabinet = localPoint(zone, zone.side * 2.05, -0.55);
        addObstacle(cabinet.x, cabinet.z, 0.75, 0.5);
        const totem = localPoint(zone, zone.side * -2.1, 0.55);
        addObstacle(totem.x, totem.z, 0.45, 0.45);
      }
    }
    addObstacle(0, -5.9, 3.3, 0.35); // big screen
    addObstacle(-15.45, 3.2, 0.55, 1.65); // bookshelf
    addObstacle(-15.35, 6.9, 0.6, 0.95); // archive cabinet
    addObstacle(-12.5, 9.6, 2.55, 0.95); // meeting table
    addObstacle(-5.7, 9.85, 1.95, 1.5); // lounge sofa + coffee table
    addObstacle(12.8, 9.4, 0.9, 0.95); // automation robot
    addObstacle(14.9, -1.0, 0.4, 0.45); // water cooler
    addObstacle(14.3, -8.0, 0.85, 0.85); // big plant
    addObstacle(-14.4, -8.1, 0.7, 0.7);
    addObstacle(14.4, 10.3, 0.75, 0.75);
    addObstacle(-2.85, 11.15, 0.55, 0.55);
    addObstacle(-8.9, 8.15, 0.12, 0.65); // meeting-room glass (door gap z~9.4)
    addObstacle(-8.9, 10.95, 0.12, 0.9);
    addObstacle(-12.45, 7.55, 3.6, 0.12);
    addObstacle(15.45, -0.9, 0.55, 2.05); // tea counter
    addObstacle(15.5, 1.85, 0.45, 0.65); // snack shelf
    addObstacle(15.35, -3.75, 0.55, 0.55); // fridge
    addObstacle(13.85, 1.15, 0.85, 0.85); // bar table
    addObstacle(-15.35, -0.85, 0.5, 0.95); // printer station
    addObstacle(8.7, 10.85, 1.8, 0.6); // reception desk
    addObstacle(-2.6, -2.4, 0.5, 0.5); // Coordinator flanking plants
    addObstacle(2.6, -2.4, 0.5, 0.5);
    addObstacle(4.05, 10.35, 0.5, 0.5); // terrace coffee table
    addObstacle(6.42, 11.05, 0.32, 0.75); // terrace bookshelf
    addObstacle(2.95, 10.6, 0.62, 0.58); // terrace armchairs
    addObstacle(5.15, 10.6, 0.62, 0.58);

    const segmentClear = (a: Vec2, b: Vec2, margin = 0.3): boolean => {
      for (const o of OBSTACLES) {
        const minX = o.minX - margin;
        const maxX = o.maxX + margin;
        const minZ = o.minZ - margin;
        const maxZ = o.maxZ + margin;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        let t0 = 0;
        let t1 = 1;
        let hit = true;
        if (Math.abs(dx) < 1e-9) {
          if (a.x < minX || a.x > maxX) hit = false;
        } else {
          let ta = (minX - a.x) / dx;
          let tb = (maxX - a.x) / dx;
          if (ta > tb) [ta, tb] = [tb, ta];
          t0 = Math.max(t0, ta);
          t1 = Math.min(t1, tb);
          if (t0 > t1) hit = false;
        }
        if (hit) {
          if (Math.abs(dz) < 1e-9) {
            if (a.z < minZ || a.z > maxZ) hit = false;
          } else {
            let ta = (minZ - a.z) / dz;
            let tb = (maxZ - a.z) / dz;
            if (ta > tb) [ta, tb] = [tb, ta];
            t0 = Math.max(t0, ta);
            t1 = Math.min(t1, tb);
            if (t0 > t1) hit = false;
          }
        }
        if (hit) return false;
      }
      return true;
    };

    /** Dijkstra over the walkway graph, then straight-line smoothing. */
    const findPath = (
      start: Vec2,
      startAccess: string | null,
      target: Vec2,
      targetAccess: string | null,
      trusted: Vec2[] = [],
    ): Vec2[] => {
      const nodeIds = Object.keys(NODES);
      const nodeIndex = new Map(nodeIds.map((id, i) => [id, i]));
      const positions: Vec2[] = nodeIds.map((id) => NODES[id] ?? { x: 0, z: 0 });
      const startIdx = positions.length;
      positions.push(start);
      const targetIdx = positions.length;
      positions.push(target);
      const trustedIdx = trusted.map((point) => {
        positions.push(point);
        return positions.length - 1;
      });
      const adj: { to: number; w: number }[][] = positions.map(() => []);
      const addEdge = (i: number, j: number) => {
        const a = positions[i];
        const b = positions[j];
        if (!a || !b) return;
        const w = dist2(a, b);
        adj[i]?.push({ to: j, w });
        adj[j]?.push({ to: i, w });
      };
      for (const [a, b] of EDGES) {
        const i = nodeIndex.get(a);
        const j = nodeIndex.get(b);
        if (i !== undefined && j !== undefined) addEdge(i, j);
      }
      const connect = (idx: number, access: string | null) => {
        const point = positions[idx];
        if (!point) return;
        if (access) {
          const nodeIdx = nodeIndex.get(access);
          if (nodeIdx !== undefined) addEdge(idx, nodeIdx);
        } else {
          nodeIds.forEach((id, i) => {
            const nodePos = NODES[id];
            if (nodePos && segmentClear(point, nodePos)) addEdge(idx, i);
          });
        }
      };
      connect(startIdx, startAccess);
      connect(targetIdx, targetAccess);
      if (segmentClear(start, target)) addEdge(startIdx, targetIdx);
      for (const idx of trustedIdx) {
        addEdge(idx, startIdx);
        connect(idx, null);
        const point = positions[idx];
        if (point && segmentClear(point, target)) addEdge(idx, targetIdx);
      }

      const total = positions.length;
      const dist = new Array<number>(total).fill(Infinity);
      const prev = new Array<number>(total).fill(-1);
      const done = new Array<boolean>(total).fill(false);
      dist[startIdx] = 0;
      for (let iter = 0; iter < total; iter++) {
        let u = -1;
        let best = Infinity;
        for (let i = 0; i < total; i++) {
          if (!done[i] && (dist[i] ?? Infinity) < best) {
            best = dist[i] ?? Infinity;
            u = i;
          }
        }
        if (u === -1 || u === targetIdx) break;
        done[u] = true;
        for (const edge of adj[u] ?? []) {
          const next = best + edge.w;
          if (next < (dist[edge.to] ?? Infinity)) {
            dist[edge.to] = next;
            prev[edge.to] = u;
          }
        }
      }
      if ((dist[targetIdx] ?? Infinity) === Infinity) return [target];
      const raw: Vec2[] = [];
      let cursor = targetIdx;
      while (cursor !== startIdx && cursor !== -1) {
        const point = positions[cursor];
        if (point) raw.unshift(point);
        cursor = prev[cursor] ?? -1;
      }
      // Greedy shortcutting where the straight line clears the furniture
      const smoothed: Vec2[] = [];
      let anchor = start;
      let i = 0;
      while (i < raw.length) {
        let furthest = i;
        for (let j = raw.length - 1; j > i; j--) {
          const point = raw[j];
          if (point && segmentClear(anchor, point)) {
            furthest = j;
            break;
          }
        }
        const point = raw[furthest];
        if (!point) break;
        smoothed.push(point);
        anchor = point;
        i = furthest + 1;
      }
      return smoothed;
    };

    // Places idle employees walk to, with what they do there.
    const SPOTS: Spot[] = [
      { id: "whiteboard", pos: { x: -14.1, z: -4.0 }, yaw: -Math.PI / 2, activity: "present", access: "L1", weight: 3, label: "白板" },
      { id: "whiteboard2", pos: { x: -14.1, z: -6.1 }, yaw: -Math.PI / 2, activity: "chat", access: "L1", weight: 2, label: "白板" },
      { id: "shelf", pos: { x: -13.85, z: 2.4 }, yaw: -Math.PI / 2, activity: "read", access: "L3", weight: 2.5, label: "书架" },
      { id: "shelf2", pos: { x: -13.85, z: 4.1 }, yaw: -Math.PI / 2, activity: "read", access: "L3", weight: 2, label: "书架" },
      { id: "archive", pos: { x: -13.7, z: 6.9 }, yaw: -Math.PI / 2, activity: "file", access: "L4", weight: 1, label: "档案柜" },
      { id: "archive2", pos: { x: -13.7, z: 5.5 }, yaw: -0.76, activity: "file", access: "L4", weight: 0.6, label: "档案柜" },
      // 休闲角 sofa seats (sit + read / drink, rotate through the day)
      { id: "lounge", pos: { x: -6.45, z: 10.2 }, yaw: Math.PI, activity: "read", access: "F1", weight: 2.5, sit: true, label: "休闲角" },
      { id: "lounge2", pos: { x: -4.95, z: 10.2 }, yaw: Math.PI, activity: "drink", access: "F1", weight: 2.5, sit: true, label: "休闲角" },
      // 阳光休闲角 armchairs + standing chat by the bookshelf
      { id: "terrace", pos: { x: 2.95, z: 10.55 }, yaw: Math.PI + 0.18, activity: "read", access: "F2", weight: 2.5, sit: true, label: "阳光角" },
      { id: "terrace2", pos: { x: 5.15, z: 10.55 }, yaw: Math.PI - 0.18, activity: "drink", access: "F3", weight: 2.5, sit: true, label: "阳光角" },
      { id: "terraceChat", pos: { x: 5.75, z: 11.0 }, yaw: Math.PI / 2, activity: "chat", access: "F3", weight: 1.5, label: "阳光角" },
      { id: "tea", pos: { x: 13.9, z: -1.0 }, yaw: Math.PI / 2, activity: "drink", access: "R1", weight: 3, label: "茶水间" },
      { id: "tea2", pos: { x: 13.6, z: -2.25 }, yaw: Math.PI / 2, activity: "drink", access: "R1", weight: 2.5, label: "茶水间" },
      { id: "teaChat", pos: { x: 12.75, z: 1.15 }, yaw: Math.PI / 2, activity: "chat", access: "R3", weight: 2.5, label: "茶水间" },
      { id: "snack", pos: { x: 14.35, z: 1.85 }, yaw: Math.PI / 2, activity: "look", access: "R3", weight: 1.5, label: "零食架" },
      { id: "printer", pos: { x: -13.95, z: -0.85 }, yaw: -Math.PI / 2, activity: "print", access: "L2", weight: 2, label: "打印区" },
      { id: "reception", pos: { x: 8.7, z: 9.55 }, yaw: 0, activity: "chat", access: "F3", weight: 1.5, label: "前台" },
      { id: "culture", pos: { x: -14.15, z: -8.35 }, yaw: -Math.PI / 2, activity: "look", access: "BL", weight: 1, label: "文化墙" },
      { id: "plantBig", pos: { x: 12.9, z: -6.7 }, yaw: 2.28, activity: "look", access: "BR", weight: 1.5, label: "绿植角" },
      { id: "plantFront", pos: { x: -2.1, z: 10.55 }, yaw: -0.85, activity: "look", access: "F2", weight: 1.5, label: "绿植角" },
      { id: "robot", pos: { x: 11.1, z: 8.1 }, yaw: 0.91, activity: "chat", access: "R5", weight: 1.5, label: "自动化机器人" },
      { id: "screenL", pos: { x: -4.2, z: -5.5 }, yaw: 1.65, activity: "present", access: "V1", weight: 1, coordinatorOnly: true, label: "调度大屏" },
      { id: "screenR", pos: { x: 4.2, z: -5.5 }, yaw: -1.65, activity: "present", access: "V2", weight: 1.5, label: "调度大屏" },
    ];
    const VISIT_ACCESS: Record<string, string> = {
      research: "W1", content: "E1", dev: "V3", ops: "V4", qa: "F2",
    };
    for (const dept of dataRef.current.departments) {
      if (dept.id === "coordinator") continue;
      const zone = ZONES[dept.id];
      if (!zone) continue;
      SPOTS.push({
        id: `visit:${dept.id}`,
        pos: localPoint(zone, 0, 1.5),
        yaw: zone.rotY + Math.PI,
        activity: "chat",
        access: VISIT_ACCESS[dept.id] ?? "M2",
        weight: 2,
        label: `${dept.name}工位`,
      });
    }
    const spotById = new Map(SPOTS.map((spot) => [spot.id, spot]));

    // Standing spots in front of the coordinator's dispatch desk, facing him.
    const coordinatorSeat = seatOf("coordinator");
    const SLOTS: { pos: Vec2; yaw: number }[] = [-2.3, -1.15, 0, 1.15, 2.3].map((x) => {
      const z = -0.5 + Math.abs(x) * 0.19;
      return {
        pos: { x, z },
        yaw: Math.atan2(coordinatorSeat.pos.x - x, coordinatorSeat.pos.z - z),
      };
    });
    const spotOwner = new Map<string, string>();
    const slotOwner = new Map<number, string>();

    const seatedPose = (): Pose => ({
      hipL: -1.48, hipR: -1.48, kneeL: 1.48, kneeR: 1.48,
      armL: -0.75, armR: -0.75, elbowL: -0.6, elbowR: -0.6,
      armLz: -0.09, armRz: 0.09, headX: 0.08, headY: 0,
      bodyY: -0.4, roll: 0, sway: 0, lean: 0.05,
    });

    const agents: Agent[] = dataRef.current.departments.map((dept, index) => {
      const seat = seatOf(dept.id);
      const rig = employee(index, dept.color, dept.id);
      rig.group.position.set(seat.pos.x, 0, seat.pos.z);
      rig.group.rotation.y = seat.yaw;
      rig.group.traverse((obj) => {
        obj.userData.deptId = dept.id;
        // Clicking the person themself = 听令派单； the desk = 工位详情
        obj.userData.personId = dept.id;
      });
      scene.add(rig.group);
      pickables.push(rig.group);

      // Status ring under the feet, follows the person
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.68, 0.045, 12, 48),
        new THREE.MeshStandardMaterial({
          color: "#b9b2a2",
          emissive: "#b9b2a2",
          emissiveIntensity: 0.25,
          roughness: 0.5,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.05;
      ring.userData.deptId = dept.id;
      ring.userData.personId = dept.id;
      rig.group.add(ring);

      const nameLabel = makeNameLabel(dept.name, dept.color);
      const label = nameLabel.sprite;
      label.userData.deptId = dept.id;
      label.userData.personId = dept.id;
      scene.add(label);
      pickables.push(label);
      const alert = alertSprite();
      alert.userData.deptId = dept.id;
      alert.userData.personId = dept.id;
      scene.add(alert);
      pickables.push(alert);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.13, 18, 14),
        new THREE.MeshStandardMaterial({ color: "#b9b2a2", emissive: "#b9b2a2", emissiveIntensity: 0.4 }),
      );
      dot.userData.deptId = dept.id;
      dot.userData.personId = dept.id;
      scene.add(dot);
      pickables.push(dot);

      const initialDwell = reduceMotion
        ? Infinity
        : dept.blocked || dept.queued > 0
          ? 0.7 + index * 0.3
          : dept.busy
            ? Infinity
            : dept.id === "coordinator"
              ? rand(10, 16)
              : 0.6 + index * 0.7 + rand(0, 0.8);
      return {
        id: dept.id,
        index,
        isCoordinator: dept.id === "coordinator",
        rig,
        root: rig.group,
        label,
        alert,
        dot,
        ring,
        yaw: seat.yaw,
        faceYaw: seat.yaw,
        speed: 0,
        walkSpeed: rand(1.42, 1.62),
        stepPhase: rand(0, Math.PI * 2),
        walkBlend: 0,
        sitBlend: 1,
        mode: "seated" as const,
        goal: { kind: "desk" as const, dwell: initialDwell, activity: "sitIdle" as const },
        queue: [],
        goalPos: seat.pos,
        path: [],
        pathIndex: 0,
        segStart: null,
        departAt: 0,
        dwellUntil: initialDwell,
        reservedSpot: null,
        reservedSlot: null,
        errandAt: Infinity,
        errandGoal: null,
        summoned: false,
        greetUntil: 0,
        greetPartner: null,
        chatWith: null,
        chatUntil: 0,
        carry: null,
        deliverUntil: 0,
        deliverKind: null,
        yieldUntil: 0,
        yieldDir: 1,
        activityText: "",
        labelDraw: nameLabel.draw,
        pose: seatedPose(),
        prevBusy: dept.busy,
        prevBlocked: dept.blocked,
        prevQueued: dept.queued,
        prevReview: dept.review,
        prevDeliveredDone: dept.deliveredDone,
      };
    });
    const agentById = new Map(agents.map((agent) => [agent.id, agent]));
    /** Simulation clock, mirrored from the animate loop for API calls. */
    let simNow = 0;
    /** Arrival hook (deliver coffee/file, 听令到位气泡）; assigned once
     *  the speech-bubble pool exists below. */
    let onArrive: (agent: Agent, now: number) => void = () => {};

    const deskGoal = (dwell: number): Goal => ({ kind: "desk", dwell, activity: "sitIdle" });
    const spotGoal = (spotId: string, dwell: number): Goal | null => {
      const spot = spotById.get(spotId);
      if (!spot) return null;
      return {
        kind: "spot",
        spotId,
        dwell,
        activity: spot.activity,
        sit: spot.sit,
        label: spot.label,
      };
    };
    const archiveGoal = (agent: Agent, dwell: number): Goal => {
      for (const spotId of ["archive", "archive2"]) {
        const owner = spotOwner.get(spotId);
        if (!owner || owner === agent.id) {
          const goal = spotGoal(spotId, dwell);
          if (goal) return goal;
        }
      }
      return deskGoal(6);
    };
    const slotGoal = (agent: Agent, dwell: number, activity: Activity): Goal => {
      let bestSlot = -1;
      let bestDist = Infinity;
      SLOTS.forEach((slot, i) => {
        const owner = slotOwner.get(i);
        if (owner && owner !== agent.id) return;
        const d = dist2({ x: agent.root.position.x, z: agent.root.position.z }, slot.pos);
        if (d < bestDist) {
          bestDist = d;
          bestSlot = i;
        }
      });
      if (bestSlot === -1) return deskGoal(6);
      return { kind: "slot", slot: bestSlot, dwell, activity };
    };

    const releaseReservations = (agent: Agent, keepSpot: string | null, keepSlot: number | null) => {
      if (agent.reservedSpot && agent.reservedSpot !== keepSpot) {
        if (spotOwner.get(agent.reservedSpot) === agent.id) spotOwner.delete(agent.reservedSpot);
        agent.reservedSpot = null;
      }
      if (agent.reservedSlot !== null && agent.reservedSlot !== keepSlot) {
        if (slotOwner.get(agent.reservedSlot) === agent.id) slotOwner.delete(agent.reservedSlot);
        agent.reservedSlot = null;
      }
    };

    const beginGoal = (agent: Agent, goal: Goal, now: number) => {
      const seat = seatOf(agent.id);
      let target: Vec2 = seat.pos;
      let targetAccess: string | null = seat.access;
      let suffix: Vec2[] = [];
      if (goal.kind === "desk" || goal.kind === "standDesk") {
        target = seat.pos;
        agent.faceYaw = seat.yaw;
        suffix = [seat.pos];
      } else if (goal.kind === "spot" && goal.spotId) {
        const spot = spotById.get(goal.spotId);
        if (spot) {
          target = spot.pos;
          targetAccess = spot.access;
          agent.faceYaw = spot.yaw;
        }
      } else if (goal.kind === "meeting" && goal.pos) {
        target = goal.pos;
        targetAccess = goal.access ?? "DIN";
        agent.faceYaw = goal.yaw ?? 0;
      } else if (goal.kind === "slot" && goal.slot !== undefined) {
        const slot = SLOTS[goal.slot];
        if (slot) {
          target = slot.pos;
          targetAccess = null;
          agent.faceYaw = slot.yaw;
        }
      }
      releaseReservations(
        agent,
        goal.kind === "spot" ? (goal.spotId ?? null) : null,
        goal.kind === "slot" ? (goal.slot ?? null) : null,
      );
      if (goal.kind === "spot" && goal.spotId) {
        spotOwner.set(goal.spotId, agent.id);
        agent.reservedSpot = goal.spotId;
      }
      if (goal.kind === "slot" && goal.slot !== undefined) {
        slotOwner.set(goal.slot, agent.id);
        agent.reservedSlot = goal.slot;
      }
      agent.goal = goal;
      agent.goalPos = target;
      agent.errandGoal = null;
      agent.errandAt = Infinity;

      const here: Vec2 = { x: agent.root.position.x, z: agent.root.position.z };
      if (dist2(here, target) < 0.14) {
        agent.mode =
          goal.kind === "desk" || goal.kind === "meeting" || goal.sit ? "seated" : "standing";
        agent.path = [];
        agent.pathIndex = 0;
        agent.speed = 0;
        agent.dwellUntil = now + goal.dwell;
        onArrive(agent, now);
        return;
      }
      const prefix: Vec2[] = [];
      let start = here;
      let startAccess: string | null = null;
      const trusted: Vec2[] = [];
      if (dist2(here, seat.pos) < 0.16) {
        // Stand up from the chair and step out beside the desk first
        prefix.push(seat.exit);
        start = seat.exit;
        startAccess = seat.access;
        agent.departAt = now + 0.38;
      } else {
        agent.departAt = now;
        if (agent.mode === "walking") {
          if (agent.segStart) trusted.push({ x: agent.segStart.x, z: agent.segStart.z });
          const waypoint = agent.path[agent.pathIndex];
          if (waypoint) trusted.push({ x: waypoint.x, z: waypoint.z });
        }
      }
      const pathTarget = suffix.length > 0 ? seat.exit : target;
      const points = findPath(start, startAccess, pathTarget, targetAccess, trusted);
      agent.path = [...prefix, ...points, ...suffix].map(
        (point) => new THREE.Vector3(point.x, 0, point.z),
      );
      agent.pathIndex = 0;
      agent.segStart = agent.root.position.clone();
      agent.mode = "walking";
      agent.dwellUntil = Infinity;
    };

    const wanderGoal = (agent: Agent): Goal => {
      const candidates = SPOTS.filter((spot) => {
        if (spot.coordinatorOnly && !agent.isCoordinator) return false;
        if (spot.id === `visit:${agent.id}`) return false;
        if (spot.id === agent.reservedSpot) return false;
        const owner = spotOwner.get(spot.id);
        return !owner || owner === agent.id;
      });
      if (candidates.length === 0 || Math.random() < 0.26) {
        return deskGoal(rand(8, 16));
      }
      const totalWeight = candidates.reduce((sum, spot) => sum + spot.weight, 0);
      let pick = Math.random() * totalWeight;
      for (const spot of candidates) {
        pick -= spot.weight;
        if (pick <= 0) {
          const goal = spotGoal(spot.id, rand(5, 11));
          if (goal) return goal;
        }
      }
      const last = candidates[candidates.length - 1];
      return (last && spotGoal(last.id, rand(5, 11))) || deskGoal(rand(8, 14));
    };

    /** What an agent does next when its current dwell expires. */
    const decideFree = (agent: Agent, dept: StudioDept, counts: Counts, now: number) => {
      if (agent.summoned) {
        // 听令中：stand at the dispatch desk until the owner releases him
        if (agent.isCoordinator) {
          beginGoal(agent, { kind: "standDesk", dwell: Infinity, activity: "present" }, now);
        } else {
          beginGoal(agent, slotGoal(agent, Infinity, "present"), now);
        }
        return;
      }
      if (agent.isCoordinator) {
        if (counts.blocked > 0) {
          beginGoal(agent, { kind: "standDesk", dwell: Infinity, activity: "present" }, now);
        } else if (dept.busy) {
          beginGoal(agent, deskGoal(Infinity), now);
        } else if (counts.review > 0) {
          beginGoal(agent, spotGoal("screenL", Infinity) ?? deskGoal(10), now);
        } else if (counts.active > 0) {
          beginGoal(agent, { kind: "standDesk", dwell: 7, activity: "present" }, now);
        } else if (Math.random() < 0.62) {
          beginGoal(agent, deskGoal(rand(18, 34)), now);
        } else {
          agent.queue = [deskGoal(rand(18, 30))];
          beginGoal(agent, wanderGoal(agent), now);
        }
        return;
      }
      if (dept.blocked) {
        // Blocked beats busy: walk to the dispatch desk and report
        beginGoal(agent, slotGoal(agent, Infinity, "alert"), now);
      } else if (dept.busy) {
        beginGoal(agent, deskGoal(Infinity), now);
      } else if (dept.queued > 0) {
        // Alternate waiting at the dispatch desk and sitting at their own
        if (agent.goal?.kind === "slot") {
          beginGoal(agent, deskGoal(rand(11, 16)), now);
        } else {
          beginGoal(agent, slotGoal(agent, rand(14, 20), "wait"), now);
        }
      } else {
        const goal = wanderGoal(agent);
        // 串工位时常顺手带杯咖啡或一份文件过去
        agent.carry =
          goal.spotId?.startsWith("visit:") && Math.random() < 0.55
            ? Math.random() < 0.5
              ? "coffee"
              : "file"
            : null;
        beginGoal(agent, goal, now);
      }
    };

    // ---- Periodic meetings: idle employees gather in the meeting room,
    // sit around the table, and take turns speaking (bubble + projection)
    // about the real current work. Busy/blocked work always wins: busy
    // employees stay at their desks, a blocked report ends the meeting,
    // and a meeting never starts while someone waits at the dispatch desk.
    let currentSpeakerId = "";
    let meetingParticipants: string[] = [];
    let nextMeetingAt = 11;
    let gatherDeadline = Infinity;
    let sessionEndsAt = Infinity;
    let speakerUntil = Infinity;
    let speakerCursor = 0;
    let meetingCount = 0;

    const bubbleCanvas = document.createElement("canvas");
    bubbleCanvas.width = 1024;
    bubbleCanvas.height = 300;
    const bubbleTexture = new THREE.CanvasTexture(bubbleCanvas);
    bubbleTexture.colorSpace = THREE.SRGBColorSpace;
    bubbleTexture.anisotropy = 16;
    const bubble = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: bubbleTexture, transparent: true, depthWrite: false }),
    );
    bubble.scale.set(3.5, 1.03, 1);
    bubble.renderOrder = 13;
    bubble.visible = false;
    scene.add(bubble);
    const drawBubble = (name: string, line: string, color: string) => {
      const ctx = bubbleCanvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, 1024, 300);
      ctx.fillStyle = "rgba(255,255,255,0.98)";
      roundRectPath(ctx, 14, 14, 996, 220, 52);
      ctx.fill();
      ctx.strokeStyle = "rgba(17,17,17,0.25)";
      ctx.lineWidth = 6;
      ctx.stroke();
      // Tail pointing down at the speaker
      ctx.beginPath();
      ctx.moveTo(472, 232);
      ctx.lineTo(512, 292);
      ctx.lineTo(552, 232);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(96, 124, 38, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "800 44px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(name.slice(0, 1), 96, 128);
      ctx.fillStyle = "#111111";
      ctx.font = "700 54px 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      const text = line.length > 15 ? `${line.slice(0, 15)}…` : line;
      ctx.fillText(text, 168, 128);
      bubbleTexture.needsUpdate = true;
    };

    // Small speech bubbles for everyday interactions （打招呼 / 茶水间
    // 聊天 / 递咖啡 / 听令到位）; the meeting bubble above stays separate.
    const makeSpeechBubble = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 300;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 16;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
      );
      sprite.scale.set(2.7, 0.79, 1);
      sprite.renderOrder = 13;
      sprite.visible = false;
      scene.add(sprite);
      const draw = (name: string, line: string, color: string) => {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.clearRect(0, 0, 1024, 300);
        ctx.fillStyle = "rgba(255,255,255,0.98)";
        roundRectPath(ctx, 14, 14, 996, 220, 52);
        ctx.fill();
        ctx.strokeStyle = "rgba(17,17,17,0.25)";
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(472, 232);
        ctx.lineTo(512, 292);
        ctx.lineTo(552, 232);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(96, 124, 38, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "800 44px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(name.slice(0, 1), 96, 128);
        ctx.fillStyle = "#111111";
        ctx.font = "700 58px 'PingFang SC', 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(line.length > 13 ? `${line.slice(0, 13)}…` : line, 168, 128);
        texture.needsUpdate = true;
      };
      return { sprite, draw };
    };
    const speechPool = [makeSpeechBubble(), makeSpeechBubble(), makeSpeechBubble(), makeSpeechBubble()];
    const activeSpeech: { agentId: string; until: number; bubble: (typeof speechPool)[number] }[] = [];
    const showSpeech = (agent: Agent, line: string, now: number, duration = 2.3) => {
      if (reduceMotion) return;
      const dept = dataRef.current.departments.find((d) => d.id === agent.id);
      if (!dept) return;
      let entry = activeSpeech.find((item) => item.agentId === agent.id);
      if (!entry) {
        const free = speechPool.find(
          (bubbleItem) => !activeSpeech.some((item) => item.bubble === bubbleItem),
        );
        if (!free) return;
        entry = { agentId: agent.id, until: 0, bubble: free };
        activeSpeech.push(entry);
      }
      entry.until = now + duration;
      entry.bubble.draw(dept.name, line, dept.color);
      entry.bubble.sprite.visible = true;
    };

    // Arrival moments: 听令到位、递咖啡/文件、串工位打招呼、汇报交付
    onArrive = (agent, now) => {
      const goal = agent.goal;
      if (!goal) return;
      if (agent.summoned && goal.kind === "slot") {
        showSpeech(agent, "到！请下令", now, 2.6);
        return;
      }
      if (agent.carry && goal.spotId?.startsWith("visit:")) {
        agent.deliverKind = agent.carry;
        agent.deliverUntil = now + 2.4;
        agent.carry = null;
        showSpeech(
          agent,
          agent.deliverKind === "coffee" ? "给你带了杯咖啡" : "文件给你放这儿了",
          now,
          2.4,
        );
        return;
      }
      if (agent.carry === "file" && goal.kind === "slot") {
        agent.deliverKind = "report";
        agent.deliverUntil = now + 2.4;
        agent.carry = null;
        showSpeech(agent, "这单交付了，来汇报", now, 2.4);
        return;
      }
      if (goal.spotId?.startsWith("visit:") && Math.random() < 0.6) {
        showSpeech(agent, "来对一下进度", now, 2.0);
      }
    };

    const speakerLine = (dept: StudioDept): string => {
      if (dept.blocked) return "我这边受阻了，需要负责人决定";
      if (dept.busy && dept.doingTitle) return `正在推进：${dept.doingTitle}`;
      if (dept.queued > 0) return `我排队 ${dept.queued} 项，等调度确认`;
      if (dept.review > 0) return `${dept.review} 项待验收，请负责人确认`;
      if (dept.done > 0) return `已完成 ${dept.done} 项，继续推进`;
      const idleLines: Record<string, string> = {
        coordinator: "各工种同步一下进度和卡点",
        research: "资料我先核实来源再给结论",
        content: "文档结构我整理好了，随时开写",
        dev: "环境正常，有活随时派",
        ops: "日程和巡检都盯着，没异常",
        qa: "验收清单备好了，交付我来核",
      };
      return idleLines[dept.id] ?? "我这边没问题";
    };

    const meetingTopic = (counts: Counts): string => {
      const depts = dataRef.current.departments;
      const doing = depts.find((d) => d.busy && d.doingTitle);
      if (doing?.doingTitle) return `讨论：${doing.doingTitle}`;
      if (counts.review > 0) return `待验收 ${counts.review} 项，逐项确认`;
      if (counts.active > 0) return `进行中 ${counts.active} 项，同步进度`;
      const rituals = ["晨会 · 今日安排", "站会 · 快速对齐", "周会 · 进度同步"];
      return rituals[meetingCount % rituals.length] ?? rituals[0]!;
    };

    const endMeeting = (now: number, counts: Counts) => {
      const deptById = new Map(dataRef.current.departments.map((d) => [d.id, d]));
      for (const id of meetingParticipants) {
        const agent = agentById.get(id);
        const dept = deptById.get(id);
        if (agent && dept && agent.goal?.kind === "meeting") {
          agent.queue = [];
          decideFree(agent, dept, counts, now);
        }
      }
      meetingParticipants = [];
      meetingInfo.phase = "idle";
      meetingInfo.speakerName = "";
      meetingInfo.speakerLine = "";
      currentSpeakerId = "";
      bubble.visible = false;
      nextMeetingAt = now + rand(70, 105);
    };

    const startMeeting = (now: number, counts: Counts) => {
      const deptById = new Map(dataRef.current.departments.map((d) => [d.id, d]));
      const coordinatorDept = deptById.get("coordinator");
      const someoneWaiting = agents.some((a) => a.goal?.kind === "slot");
      const eligible = agents.filter((agent) => {
        const dept = deptById.get(agent.id);
        return dept && !dept.busy && !dept.blocked && dept.queued === 0 && !agent.summoned;
      });
      if (
        counts.blocked > 0 ||
        counts.review > 0 ||
        !coordinatorDept ||
        coordinatorDept.busy ||
        someoneWaiting ||
        eligible.length < 3 ||
        !eligible.some((a) => a.isCoordinator)
      ) {
        nextMeetingAt = now + 16;
        return;
      }
      meetingCount += 1;
      meetingInfo.topic = meetingTopic(counts);
      meetingInfo.phase = "gathering";
      meetingInfo.speakerName = "";
      meetingInfo.speakerLine = "";
      currentSpeakerId = "";
      speakerCursor = 0;
      gatherDeadline = now + 26;
      const ordered = [
        ...eligible.filter((a) => a.isCoordinator),
        ...eligible.filter((a) => !a.isCoordinator),
      ];
      meetingParticipants = ordered.map((a) => a.id);
      ordered.forEach((agent, i) => {
        const seat = meetingSeats[i] ?? meetingSeats[meetingSeats.length - 1]!;
        agent.queue = [];
        beginGoal(
          agent,
          {
            kind: "meeting",
            pos: seat.pos,
            yaw: seat.yaw,
            access: i === 0 ? "MW" : i <= 3 ? "MN" : "MS",
            dwell: Infinity,
            activity: "meeting",
          },
          now,
        );
      });
    };

    const tickMeeting = (now: number, counts: Counts) => {
      if (reduceMotion) return;
      if (meetingInfo.phase === "idle") {
        if (now >= nextMeetingAt) startMeeting(now, counts);
        return;
      }
      const coordinator = agentById.get("coordinator");
      if (counts.blocked > 0 || !coordinator || coordinator.goal?.kind !== "meeting") {
        endMeeting(now, counts);
        return;
      }
      const arrived = meetingParticipants
        .map((id) => agentById.get(id))
        .filter(
          (a): a is Agent => Boolean(a) && a!.goal?.kind === "meeting" && a!.mode === "seated",
        );
      if (meetingInfo.phase === "gathering") {
        const stillComing = meetingParticipants.some((id) => {
          const a = agentById.get(id);
          return a && a.goal?.kind === "meeting" && a.mode === "walking";
        });
        if ((arrived.length >= 3 && !stillComing) || now >= gatherDeadline) {
          if (arrived.length < 2) {
            endMeeting(now, counts);
            return;
          }
          meetingInfo.phase = "session";
          sessionEndsAt = now + arrived.length * 3.4 + 2;
          speakerUntil = 0;
        }
        return;
      }
      // Session: rotate the speaker among seated participants
      if (now >= sessionEndsAt || arrived.length < 2) {
        endMeeting(now, counts);
        return;
      }
      const speakerStillSeated = arrived.some((a) => a.id === currentSpeakerId);
      if (now >= speakerUntil || !speakerStillSeated) {
        const deptById = new Map(dataRef.current.departments.map((d) => [d.id, d]));
        const speaker = arrived[speakerCursor % arrived.length]!;
        speakerCursor += 1;
        speakerUntil = now + 3.4;
        currentSpeakerId = speaker.id;
        const dept = deptById.get(speaker.id);
        if (dept) {
          meetingInfo.speakerName = dept.name;
          meetingInfo.speakerLine = speakerLine(dept);
          drawBubble(dept.name, meetingInfo.speakerLine, dept.color);
        }
      }
    };

    /** State transitions + priority enforcement, checked every frame. */
    const tickAgent = (agent: Agent, dept: StudioDept, counts: Counts, now: number) => {
      if (reduceMotion) return;
      const busyStart = dept.busy && !agent.prevBusy;
      const busyEnd = !dept.busy && agent.prevBusy;
      const blockedStart = dept.blocked && !agent.prevBlocked;
      const blockedEnd = !dept.blocked && agent.prevBlocked;
      const queuedStart = dept.queued > 0 && agent.prevQueued === 0;
      const queuedEnd = dept.queued === 0 && agent.prevQueued > 0;
      const reviewStart = dept.review > 0 && agent.prevReview === 0;
      const deliveredUp = dept.deliveredDone > agent.prevDeliveredDone;
      agent.prevBusy = dept.busy;
      agent.prevBlocked = dept.blocked;
      agent.prevQueued = dept.queued;
      agent.prevReview = dept.review;
      agent.prevDeliveredDone = dept.deliveredDone;

      // Real work always wins over socialising / 听令站位
      if (busyStart || blockedStart || queuedStart) {
        agent.summoned = false;
        agent.carry = null;
        agent.chatWith = null;
        agent.greetUntil = 0;
        agent.greetPartner = null;
      }
      if (blockedStart && !agent.isCoordinator) {
        agent.queue = [];
        beginGoal(agent, slotGoal(agent, Infinity, "alert"), now);
        return;
      }
      if (busyStart && !dept.blocked) {
        // New work: report to Coordinator first (unless already at the desk),
        // then sit down and type.
        agent.queue = [];
        if (agent.isCoordinator || agent.mode === "seated") {
          beginGoal(agent, deskGoal(Infinity), now);
        } else if (agent.goal?.kind === "slot") {
          agent.queue = [deskGoal(Infinity)];
          if (agent.mode === "standing") agent.dwellUntil = Math.min(agent.dwellUntil, now + 1.4);
        } else {
          agent.queue = [deskGoal(Infinity)];
          beginGoal(agent, slotGoal(agent, 1.5, "chat"), now);
        }
        return;
      }
      if (busyEnd && !dept.blocked) {
        if (agent.isCoordinator) {
          decideFree(agent, dept, counts, now);
        } else {
          // Report the delivery to Coordinator (file in hand), then archive it
          agent.queue =
            dept.review > 0 || deliveredUp ? [archiveGoal(agent, rand(3, 4.5))] : [];
          agent.carry = "file";
          beginGoal(agent, slotGoal(agent, 2.6, "chat"), now);
        }
        return;
      }
      if ((blockedEnd || queuedEnd) && !dept.blocked && agent.goal?.kind === "slot") {
        agent.queue = [];
        decideFree(agent, dept, counts, now);
        return;
      }
      if (
        queuedStart &&
        !dept.busy &&
        !dept.blocked &&
        !agent.isCoordinator &&
        agent.goal?.kind !== "meeting"
      ) {
        agent.queue = [];
        beginGoal(agent, slotGoal(agent, rand(14, 20), "wait"), now);
        return;
      }
      if (
        reviewStart &&
        !agent.isCoordinator &&
        !dept.busy &&
        !dept.blocked &&
        dept.queued === 0 &&
        agent.goal?.spotId !== "archive" &&
        agent.goal?.spotId !== "archive2" &&
        agent.goal?.kind !== "meeting"
      ) {
        agent.queue = [];
        beginGoal(agent, archiveGoal(agent, rand(3.5, 5)), now);
        return;
      }
      if (deliveredUp && !agent.isCoordinator && !dept.busy && !agent.errandGoal) {
        // Accepted work gets filed; stagger so the cabinet is not mobbed
        agent.errandGoal = archiveGoal(agent, rand(3, 4.5));
        agent.errandAt = now + agent.index * 1.3;
      }
      if (
        agent.errandGoal &&
        now >= agent.errandAt &&
        !dept.busy &&
        !dept.blocked &&
        agent.goal?.kind !== "meeting"
      ) {
        const goal = agent.errandGoal;
        agent.errandGoal = null;
        agent.errandAt = Infinity;
        agent.queue = [];
        beginGoal(agent, goal, now);
        return;
      }

      // Priority enforcement (also covers anything the transitions missed)
      if (agent.isCoordinator) {
        const slotAgents = agents.some(
          (other) => other !== agent && other.goal?.kind === "slot",
        );
        if (slotAgents || counts.blocked > 0) {
          // Someone is reporting in (or blocked): stand to greet them
          if (agent.goal?.kind !== "standDesk") {
            agent.queue = [];
            beginGoal(agent, { kind: "standDesk", dwell: Infinity, activity: "present" }, now);
          }
        } else if (dept.busy) {
          if (agent.goal?.kind !== "desk") {
            agent.queue = [];
            beginGoal(agent, deskGoal(Infinity), now);
          }
        } else if (counts.review > 0 && !agent.summoned) {
          if (agent.goal?.spotId !== "screenL") {
            agent.queue = [];
            beginGoal(agent, spotGoal("screenL", Infinity) ?? deskGoal(10), now);
          }
        } else if (agent.goal?.kind === "standDesk" || agent.goal?.spotId === "screenL") {
          if (counts.active === 0 && !agent.summoned) {
            agent.queue = [];
            beginGoal(agent, deskGoal(rand(14, 24)), now);
          }
        }
      } else {
        if (
          agent.summoned &&
          !dept.busy &&
          !dept.blocked &&
          agent.goal?.kind !== "slot"
        ) {
          agent.queue = [];
          beginGoal(agent, slotGoal(agent, Infinity, "present"), now);
        } else if (dept.blocked && agent.goal?.kind !== "slot") {
          agent.queue = [];
          beginGoal(agent, slotGoal(agent, Infinity, "alert"), now);
        } else if (dept.busy && agent.mode !== "seated" && agent.goal?.kind !== "desk" && agent.goal?.kind !== "slot") {
          agent.queue = [];
          beginGoal(agent, deskGoal(Infinity), now);
        }
      }

      // Dwell expiry: next queued goal, or decide something new
      if (agent.mode !== "walking" && now >= agent.dwellUntil) {
        const next = agent.queue.shift();
        if (next) {
          beginGoal(agent, next, now);
        } else if (
          !agent.isCoordinator &&
          !dept.busy &&
          !dept.blocked &&
          dept.queued === 0 &&
          (agent.goal?.spotId === "tea" || agent.goal?.spotId === "tea2") &&
          Math.random() < 0.45
        ) {
          // Leaving the tea room: often take a coffee to a colleague
          const visits = SPOTS.filter(
            (spot) =>
              spot.id.startsWith("visit:") &&
              spot.id !== `visit:${agent.id}` &&
              !spotOwner.get(spot.id),
          );
          const visit = visits[Math.floor(Math.random() * visits.length)];
          const goal = visit ? spotGoal(visit.id, rand(5, 8)) : null;
          if (goal) {
            agent.carry = "coffee";
            beginGoal(agent, goal, now);
          } else {
            decideFree(agent, dept, counts, now);
          }
        } else {
          decideFree(agent, dept, counts, now);
        }
      }
    };

    /** Follow the waypoint path: turn toward travel, ease in/out, no sliding. */
    const moveAgent = (agent: Agent, dt: number, now: number) => {
      const pos = agent.root.position;
      const greeting = now < agent.greetUntil;
      if (greeting && agent.greetPartner) {
        const partner = agentById.get(agent.greetPartner);
        if (partner) {
          agent.faceYaw = Math.atan2(
            partner.root.position.x - pos.x,
            partner.root.position.z - pos.z,
          );
        }
      }
      if (agent.mode === "walking" && now >= agent.departAt && !greeting) {
        let waypoint = agent.path[agent.pathIndex];
        while (waypoint) {
          const dx = waypoint.x - pos.x;
          const dz = waypoint.z - pos.z;
          const dist = Math.hypot(dx, dz);
          const isLast = agent.pathIndex >= agent.path.length - 1;
          if (dist < (isLast ? 0.07 : 0.36)) {
            agent.segStart = waypoint.clone();
            agent.pathIndex += 1;
            waypoint = agent.path[agent.pathIndex];
            continue;
          }
          const desiredYaw = Math.atan2(dx, dz);
          const err = angleDelta(agent.yaw, desiredYaw);
          const maxTurn = 3.4 * dt;
          agent.yaw += clampNum(err, -maxTurn, maxTurn);
          // 听令路上快步走；让路时放慢并侧身让出通道
          const yielding = now < agent.yieldUntil;
          let targetSpeed =
            agent.walkSpeed *
            clampNum(Math.cos(err), 0.12, 1) *
            (agent.summoned ? 1.4 : 1) *
            (yielding ? 0.45 : 1);
          if (isLast && dist < 0.75) {
            targetSpeed = Math.min(targetSpeed, Math.max(0.3, dist * 1.6));
          }
          agent.speed = dampNum(agent.speed, targetSpeed, 4.5, dt);
          pos.x += Math.sin(agent.yaw) * agent.speed * dt;
          pos.z += Math.cos(agent.yaw) * agent.speed * dt;
          if (yielding) {
            pos.x += Math.cos(agent.yaw) * agent.yieldDir * dt * 0.85;
            pos.z += -Math.sin(agent.yaw) * agent.yieldDir * dt * 0.85;
          }
          break;
        }
        if (!waypoint) {
          // Arrived: snap to the goal point and settle into the dwell
          if (agent.goalPos) {
            pos.x = agent.goalPos.x;
            pos.z = agent.goalPos.z;
          }
          agent.speed = 0;
          agent.mode =
            agent.goal?.kind === "desk" || agent.goal?.kind === "meeting" || agent.goal?.sit
              ? "seated"
              : "standing";
          agent.dwellUntil = now + (agent.goal?.dwell ?? 6);
          onArrive(agent, now);
        }
      } else {
        agent.speed = dampNum(agent.speed, 0, 6, dt);
        const err = angleDelta(agent.yaw, agent.faceYaw);
        const maxTurn = 2.8 * dt;
        agent.yaw += clampNum(err, -maxTurn, maxTurn);
        // Drift back to the exact spot after being nudged aside
        if (agent.mode === "standing" && agent.goalPos) {
          const dx = agent.goalPos.x - pos.x;
          const dz = agent.goalPos.z - pos.z;
          if (Math.hypot(dx, dz) < 1.1) {
            pos.x += dx * Math.min(1, dt * 2.2);
            pos.z += dz * Math.min(1, dt * 2.2);
          }
        }
      }
      pos.x = clampNum(pos.x, -15.0, 15.2);
      pos.z = clampNum(pos.z, -9.1, 11.4);
      pos.y = 0;
      agent.root.rotation.y = agent.yaw;

      // Step frequency matched to ground speed so feet do not slide:
      // one full stride cycle covers ~2.1 units at this leg length.
      if (agent.speed > 0.04) {
        agent.stepPhase += (dt * Math.PI * agent.speed) / 0.92;
      }
      agent.walkBlend = dampNum(agent.walkBlend, agent.speed > 0.25 ? 1 : 0, 5, dt);
      const seat = seatOf(agent.id);
      const nearSeat = Math.hypot(pos.x - seat.pos.x, pos.z - seat.pos.z) < 0.6;
      const nearMeetingSeat =
        agent.goal?.kind === "meeting" &&
        agent.goalPos !== null &&
        Math.hypot(pos.x - agent.goalPos.x, pos.z - agent.goalPos.z) < 0.6;
      const nearSitSpot =
        Boolean(agent.goal?.sit) &&
        agent.goalPos !== null &&
        Math.hypot(pos.x - agent.goalPos.x, pos.z - agent.goalPos.z) < 0.65;
      const sitTarget =
        agent.mode === "seated" ||
        (agent.mode === "walking" &&
          ((agent.goal?.kind === "desk" && nearSeat) || nearMeetingSeat || nearSitSpot))
          ? 1
          : 0;
      agent.sitBlend = dampNum(agent.sitBlend, sitTarget, 3.4, dt);
    };

    /** People do not walk through each other. */
    const separateAgents = () => {
      for (let i = 0; i < agents.length; i++) {
        for (let j = i + 1; j < agents.length; j++) {
          const a = agents[i];
          const b = agents[j];
          if (!a || !b) continue;
          const dx = b.root.position.x - a.root.position.x;
          const dz = b.root.position.z - a.root.position.z;
          const dist = Math.hypot(dx, dz);
          const minDist = 0.84;
          if (dist >= minDist || dist < 1e-4) continue;
          const push = minDist - dist;
          const ux = dx / dist;
          const uz = dz / dist;
          const aFixed = a.mode === "seated";
          const bFixed = b.mode === "seated";
          const aShare = aFixed ? 0 : bFixed ? 1 : a.mode === "walking" && b.mode !== "walking" ? 0.72 : 0.5;
          const bShare = bFixed ? 0 : aFixed ? 1 : b.mode === "walking" && a.mode !== "walking" ? 0.72 : 0.5;
          const total = aShare + bShare || 1;
          a.root.position.x -= ux * push * (aShare / total);
          a.root.position.z -= uz * push * (aShare / total);
          b.root.position.x += ux * push * (bShare / total);
          b.root.position.z += uz * push * (bShare / total);
        }
      }
    };

    // ---- Everyday interactions: greet on meeting in the aisle, yield
    // to oncoming colleagues, chat when bumping into each other in the
    // tea room / lounge / terrace. Real work (busy / blocked / queued /
    // summoned / in a meeting) always takes precedence.
    const pairCooldown = new Map<string, number>();
    const GREET_LINES: [string, string][] = [
      ["你好呀", "你好，今天也加油"],
      ["辛苦了", "你也辛苦"],
      ["喝咖啡吗？", "等会儿去茶水间"],
      ["状态不错呀", "你也是"],
    ];
    const TEA_LINES: [string, string][] = [
      ["这咖啡不错", "新豆子，香"],
      ["歇会儿再干", "嗯，活动活动"],
      ["一会儿去阳光角坐坐？", "好啊"],
      ["今天茶水间人挺多", "热闹点好"],
    ];
    const REST_LINES: [string, string][] = [
      ["这儿晒太阳真舒服", "是啊，放松一下"],
      ["看的什么书？", "随便翻翻，换换脑子"],
      ["歇五分钟再回去", "我也正想歇会儿"],
    ];
    const socialFree = (agent: Agent, dept: StudioDept | undefined): boolean =>
      Boolean(dept) &&
      !dept!.busy &&
      !dept!.blocked &&
      dept!.queued === 0 &&
      !agent.summoned &&
      agent.goal?.kind !== "meeting" &&
      agent.goal?.kind !== "slot";
    const tickInteractions = (now: number) => {
      if (reduceMotion) return;
      const deptById = new Map(dataRef.current.departments.map((d) => [d.id, d]));
      for (let i = 0; i < agents.length; i++) {
        for (let j = i + 1; j < agents.length; j++) {
          const a = agents[i];
          const b = agents[j];
          if (!a || !b) continue;
          if (!socialFree(a, deptById.get(a.id)) || !socialFree(b, deptById.get(b.id))) continue;
          const dx = b.root.position.x - a.root.position.x;
          const dz = b.root.position.z - a.root.position.z;
          const dist = Math.hypot(dx, dz);
          const key = `${a.id}|${b.id}`;
          const cooling = now < (pairCooldown.get(key) ?? 0);

          // 茶水间 / 休闲角偶遇：停下来聊几句
          const spotGroup = (agent: Agent): string | null => {
            const spotId = agent.goal?.spotId ?? "";
            if (["tea", "tea2", "teaChat", "snack"].includes(spotId)) return "tea";
            if (["lounge", "lounge2", "terrace", "terrace2", "terraceChat"].includes(spotId))
              return "rest";
            return null;
          };
          const groupA = spotGroup(a);
          if (
            groupA &&
            groupA === spotGroup(b) &&
            a.mode !== "walking" &&
            b.mode !== "walking" &&
            dist < 3.1 &&
            !cooling &&
            now >= a.chatUntil &&
            now >= b.chatUntil
          ) {
            pairCooldown.set(key, now + 34);
            a.chatWith = b.id;
            b.chatWith = a.id;
            a.chatUntil = now + 4.6;
            b.chatUntil = now + 4.6;
            a.faceYaw = Math.atan2(dx, dz);
            b.faceYaw = Math.atan2(-dx, -dz);
            a.dwellUntil = Math.max(a.dwellUntil, now + 5.2);
            b.dwellUntil = Math.max(b.dwellUntil, now + 5.2);
            const lines = groupA === "tea" ? TEA_LINES : REST_LINES;
            const pair = lines[Math.floor(Math.random() * lines.length)] ?? lines[0]!;
            showSpeech(a, pair[0], now, 2.2);
            showSpeech(b, pair[1], now + 0.01, 2.2);
            continue;
          }

          // 走道相遇：停下打招呼，或者侧身让路
          if (a.mode !== "walking" || b.mode !== "walking" || dist > 1.75 || dist < 0.55) continue;
          if (now < a.greetUntil || now < b.greetUntil) continue;
          const headOn =
            Math.sin(a.yaw) * Math.sin(b.yaw) + Math.cos(a.yaw) * Math.cos(b.yaw) < -0.35;
          if (!cooling && Math.random() < 0.62) {
            pairCooldown.set(key, now + 30);
            a.greetUntil = now + 1.8;
            b.greetUntil = now + 1.8;
            a.greetPartner = b.id;
            b.greetPartner = a.id;
            const pair = GREET_LINES[Math.floor(Math.random() * GREET_LINES.length)] ?? GREET_LINES[0]!;
            showSpeech(a, pair[0], now, 1.8);
            showSpeech(b, pair[1], now + 0.01, 1.8);
          } else if (headOn && dist < 1.5 && now >= a.yieldUntil && now >= b.yieldUntil) {
            // One of them steps aside: “你先请”
            const yielder = a.index > b.index ? a : b;
            const other = yielder === a ? b : a;
            const cross =
              Math.sin(yielder.yaw) * (other.root.position.z - yielder.root.position.z) -
              Math.cos(yielder.yaw) * (other.root.position.x - yielder.root.position.x);
            yielder.yieldDir = cross >= 0 ? -1 : 1;
            yielder.yieldUntil = now + 0.95;
            pairCooldown.set(key, Math.max(pairCooldown.get(key) ?? 0, now + 7));
            if (Math.random() < 0.45) showSpeech(yielder, "你先请", now, 1.4);
          }
        }
      }
      // Expired chats / greetings clear their partner links
      for (const agent of agents) {
        if (agent.chatWith && now >= agent.chatUntil) agent.chatWith = null;
        if (agent.greetPartner && now >= agent.greetUntil) agent.greetPartner = null;
      }
    };

    /** Pose the articulated rig for walking / standing / seated states. */
    const poseAgent = (agent: Agent, dept: StudioDept, now: number, dt: number) => {
      const rig = agent.rig;
      const phase = rig.phase;
      const sit = agent.sitBlend;
      const walk = agent.walkBlend;
      const chatting = Boolean(agent.chatWith) && now < agent.chatUntil;
      const activity: Activity = chatting
        ? "chat"
        : agent.mode === "seated"
          ? agent.goal?.kind === "meeting"
            ? "meeting"
            : agent.goal?.sit
              ? agent.goal.activity
              : dept.busy
                ? "typing"
                : "sitIdle"
          : (agent.goal?.activity ?? "look");

      // Base pose: blend standing activity with seated pose by sitBlend
      let armL = -0.06 + Math.sin(now * 1.4 + phase) * 0.04;
      let armR = -0.06 - Math.sin(now * 1.4 + phase) * 0.04;
      let elbowL = -0.22;
      let elbowR = -0.22;
      let armLz = -0.09;
      let armRz = 0.09;
      let headX = Math.sin(now * 0.6 + phase) * 0.04;
      let headY = Math.sin(now * 0.42 + phase * 2) * 0.34;
      if (agent.mode === "standing") {
        if (activity === "present") {
          armR = -2.15 + Math.sin(now * 1.7 + phase) * 0.14;
          elbowR = -0.18;
          headX = -0.12;
          headY = Math.sin(now * 0.8 + phase) * 0.18;
        } else if (activity === "read") {
          armL = -0.82;
          armR = -0.82;
          elbowL = -0.85;
          elbowR = -0.85;
          armLz = 0.28;
          armRz = -0.28;
          headX = 0.34;
          headY = Math.sin(now * 0.9 + phase) * 0.12;
        } else if (activity === "drink") {
          const cycle = (now * 0.16 + phase * 0.13) % 1;
          const lift = cycle < 0.22 ? Math.sin((cycle / 0.22) * Math.PI) : 0;
          armR = -0.35 - lift * 0.95;
          elbowR = -0.45 - lift * 1.15;
          headX = -lift * 0.18;
          headY = Math.sin(now * 0.5 + phase) * 0.25;
        } else if (activity === "chat") {
          const burst = Math.max(0, Math.sin(now * 0.9 + phase * 3));
          armR = -0.55 - burst * (0.35 + Math.sin(now * 5.2 + phase) * 0.22);
          elbowR = -0.55;
          armL = -0.3 - burst * 0.18;
          headX = Math.sin(now * 2.1 + phase) * 0.06 * burst;
          headY = Math.sin(now * 0.7 + phase) * 0.14;
        } else if (activity === "wait") {
          armL = -0.42;
          armR = -0.42;
          elbowL = -1.95;
          elbowR = -1.95;
          armLz = 0.42;
          armRz = -0.42;
          headY = Math.sin(now * 0.55 + phase) * 0.3;
        } else if (activity === "alert") {
          const wave = Math.max(0, Math.sin(now * 1.15 + phase * 2));
          armR = -0.4 - wave * 1.9;
          elbowR = -0.25 - wave * Math.abs(Math.sin(now * 6 + phase)) * 0.5;
          headX = Math.sin(now * 3.4 + phase) * 0.05;
          headY = Math.sin(now * 2.6 + phase) * 0.22;
        } else if (activity === "print") {
          // Feeding / collecting paper at the copier
          const cycle = Math.sin(now * 1.9 + phase);
          armR = -1.05 + cycle * 0.28;
          elbowR = -0.35;
          armL = -0.75 - cycle * 0.15;
          elbowL = -0.6;
          headX = 0.22;
          headY = Math.sin(now * 0.9 + phase) * 0.1;
        } else if (activity === "file") {
          armR = -1.35 + Math.sin(now * 1.5 + phase) * 0.3;
          elbowR = -0.3;
          armL = -0.5;
          elbowL = -0.7;
          headX = 0.14;
          headY = Math.sin(now * 0.8 + phase) * 0.16;
        }
      }
      // 打招呼：停步挥手（走动态势会被 walkBlend 自然盖过一部分）
      if (now < agent.greetUntil) {
        armR = -2.35 + Math.sin(now * 7 + phase) * 0.38;
        elbowR = -0.25;
        headX = -0.06;
        headY = 0;
      }
      // Seated arms: typing on the keyboard, or resting toward the desk
      let sitArmL = -0.82;
      let sitArmR = -0.82;
      let sitElbowL = -0.5;
      let sitElbowR = -0.5;
      let sitHeadX = 0.1;
      let sitHeadY = Math.sin(now * 0.45 + phase * 2) * 0.3;
      if (activity === "meeting") {
        if (currentSpeakerId === agent.id && meetingInfo.phase === "session") {
          // Speaking: one hand gesturing, head sweeping the table
          const gesture = Math.sin(now * 3.1 + phase);
          sitArmR = -1.25 + gesture * 0.35;
          sitElbowR = -0.55 + Math.abs(Math.sin(now * 4.3 + phase)) * 0.4;
          sitArmL = -0.85;
          sitElbowL = -0.5;
          sitHeadX = Math.sin(now * 2.4 + phase) * 0.05;
          sitHeadY = Math.sin(now * 0.85 + phase) * 0.42;
        } else {
          // Listening: hands on the table, nodding, taking notes
          sitArmL = -0.88;
          sitArmR = -0.95 + Math.sin(now * 5.5 + phase) * 0.05;
          sitElbowL = -0.48;
          sitElbowR = -0.42;
          sitHeadX = 0.12 + Math.max(0, Math.sin(now * 1.7 + phase * 2)) * 0.09;
          sitHeadY = Math.sin(now * 0.6 + phase) * 0.22;
        }
      } else if (dept.busy && !agent.goal?.sit) {
        sitArmL = -1.18 + Math.sin(now * 9.5 + phase) * 0.09;
        sitArmR = -1.18 + Math.sin(now * 9.5 + phase + Math.PI) * 0.09;
        sitElbowL = -0.28 + Math.sin(now * 9.5 + phase + 0.7) * 0.07;
        sitElbowR = -0.28 + Math.sin(now * 9.5 + phase + Math.PI + 0.7) * 0.07;
        sitHeadX = 0.17 + Math.sin(now * 2.2 + phase) * 0.04;
        sitHeadY = Math.sin(now * 0.9 + phase) * 0.15;
      } else if (activity === "read") {
        // 沙发/扶手椅上看书
        sitArmL = -0.72;
        sitArmR = -0.72;
        sitElbowL = -0.95;
        sitElbowR = -0.95;
        sitHeadX = 0.36;
        sitHeadY = Math.sin(now * 0.9 + phase) * 0.12;
      } else if (activity === "drink") {
        const cycle = (now * 0.16 + phase * 0.13) % 1;
        const lift = cycle < 0.22 ? Math.sin((cycle / 0.22) * Math.PI) : 0;
        sitArmR = -0.4 - lift * 0.9;
        sitElbowR = -0.7 - lift * 1.05;
        sitArmL = -0.55;
        sitElbowL = -0.5;
        sitHeadX = -lift * 0.16;
        sitHeadY = Math.sin(now * 0.5 + phase) * 0.22;
      } else if (activity === "chat") {
        const burst = Math.max(0, Math.sin(now * 0.9 + phase * 3));
        sitArmR = -0.7 - burst * (0.3 + Math.sin(now * 5.2 + phase) * 0.2);
        sitElbowR = -0.55;
        sitArmL = -0.6 - burst * 0.15;
        sitHeadX = Math.sin(now * 2.1 + phase) * 0.06 * burst;
        sitHeadY = 0;
      }
      armL = lerpNum(armL, sitArmL, sit);
      armR = lerpNum(armR, sitArmR, sit);
      elbowL = lerpNum(elbowL, sitElbowL, sit);
      elbowR = lerpNum(elbowR, sitElbowR, sit);
      armLz = lerpNum(armLz, -0.14, sit);
      armRz = lerpNum(armRz, 0.14, sit);
      headX = lerpNum(headX, sitHeadX, sit);
      headY = lerpNum(headY, sitHeadY, sit);

      // Walking overlay: stride, knee lift, counter arm swing, bob, roll
      const p = agent.stepPhase;
      const swing = 0.52;
      const walkHipL = -swing * Math.sin(p);
      const walkHipR = swing * Math.sin(p);
      const walkKneeL = 0.12 + 0.85 * Math.pow(Math.max(0, Math.cos(p)), 1.3);
      const walkKneeR = 0.12 + 0.85 * Math.pow(Math.max(0, -Math.cos(p)), 1.3);
      const walkArmL = 0.48 * Math.sin(p);
      const walkArmR = -0.48 * Math.sin(p);
      const carrying = Boolean(agent.carry) || now < agent.deliverUntil;
      const target: Pose = {
        hipL: lerpNum(lerpNum(0, -1.48, sit), walkHipL, walk),
        hipR: lerpNum(lerpNum(0, -1.48, sit), walkHipR, walk),
        kneeL: lerpNum(lerpNum(0.03, 1.48, sit), walkKneeL, walk),
        kneeR: lerpNum(lerpNum(0.03, 1.48, sit), walkKneeR, walk),
        armL: lerpNum(armL, walkArmL, walk),
        // 端着咖啡/文件的那只手不摆臂，稳稳托着
        armR: carrying ? -0.58 : lerpNum(armR, walkArmR, walk),
        elbowL: lerpNum(elbowL, -0.42 - 0.18 * Math.max(0, Math.sin(p)), walk),
        elbowR: carrying
          ? -1.18
          : lerpNum(elbowR, -0.42 - 0.18 * Math.max(0, -Math.sin(p)), walk),
        armLz,
        armRz,
        headX: lerpNum(headX, 0.04, walk),
        headY: lerpNum(headY, Math.sin(p) * 0.05, walk),
        bodyY: lerpNum(-0.4 * sit, Math.abs(Math.sin(p)) * 0.045, walk),
        roll: 0.045 * Math.sin(p) * walk,
        sway: 0.06 * Math.sin(p) * walk,
        lean: lerpNum(0.05 * sit, 0.09, walk),
      };
      const pose = agent.pose;
      const limbRate = reduceMotion ? 1000 : 16;
      const armRate = reduceMotion ? 1000 : 10;
      pose.hipL = dampNum(pose.hipL, target.hipL, limbRate, dt);
      pose.hipR = dampNum(pose.hipR, target.hipR, limbRate, dt);
      pose.kneeL = dampNum(pose.kneeL, target.kneeL, limbRate, dt);
      pose.kneeR = dampNum(pose.kneeR, target.kneeR, limbRate, dt);
      pose.armL = dampNum(pose.armL, target.armL, armRate, dt);
      pose.armR = dampNum(pose.armR, target.armR, armRate, dt);
      pose.elbowL = dampNum(pose.elbowL, target.elbowL, armRate, dt);
      pose.elbowR = dampNum(pose.elbowR, target.elbowR, armRate, dt);
      pose.armLz = dampNum(pose.armLz, target.armLz, armRate, dt);
      pose.armRz = dampNum(pose.armRz, target.armRz, armRate, dt);
      pose.headX = dampNum(pose.headX, target.headX, reduceMotion ? 1000 : 7, dt);
      pose.headY = dampNum(pose.headY, target.headY, reduceMotion ? 1000 : 7, dt);
      pose.bodyY = dampNum(pose.bodyY, target.bodyY, limbRate, dt);
      pose.roll = dampNum(pose.roll, target.roll, limbRate, dt);
      pose.sway = dampNum(pose.sway, target.sway, limbRate, dt);
      pose.lean = dampNum(pose.lean, target.lean, armRate, dt);

      rig.legL.rotation.x = pose.hipL;
      rig.legR.rotation.x = pose.hipR;
      rig.kneeL.rotation.x = pose.kneeL;
      rig.kneeR.rotation.x = pose.kneeR;
      rig.armL.rotation.x = pose.armL;
      rig.armR.rotation.x = pose.armR;
      rig.armL.rotation.z = pose.armLz;
      rig.armR.rotation.z = pose.armRz;
      rig.elbowL.rotation.x = pose.elbowL;
      rig.elbowR.rotation.x = pose.elbowR;
      rig.head.rotation.x = pose.headX;
      rig.head.rotation.y = pose.headY;
      rig.body.position.y = pose.bodyY;
      rig.body.rotation.z = pose.roll;
      rig.body.rotation.y = pose.sway;
      rig.body.rotation.x = pose.lean;
      rig.torso.scale.y = 1 + Math.sin(now * 1.6 + phase) * 0.015 * (1 - walk);
      rig.book.visible =
        (agent.mode !== "walking" && activity === "read") ||
        agent.carry === "file" ||
        (now < agent.deliverUntil && agent.deliverKind !== "coffee");
      rig.mug.visible =
        (agent.mode !== "walking" && activity === "drink") ||
        agent.carry === "coffee" ||
        (now < agent.deliverUntil && agent.deliverKind === "coffee");
      if (rig.prop) {
        rig.prop.visible =
          !rig.book.visible && !rig.mug.visible && agent.goal?.kind !== "meeting";
      }
    };

    /** Live activity text for the floating label + member cards.
     *  Derived from real task state first, then current behaviour —
     *  never invented work. */
    const activityOf = (agent: Agent, dept: StudioDept, now: number): string => {
      if (dept.blocked) return agent.mode === "walking" ? "受阻·去上报" : "受阻·等负责人决定";
      if (agent.summoned) {
        if (agent.isCoordinator) return "坐镇调度台听令";
        return agent.mode === "walking" ? "听令路上" : "听令中·站好等派单";
      }
      if (agent.goal?.kind === "meeting") {
        if (agent.mode === "walking") return "去开会路上";
        return currentSpeakerId === agent.id && meetingInfo.phase === "session"
          ? "开会发言中"
          : "开会中";
      }
      if (now < agent.greetUntil) return "打招呼";
      if (now < agent.yieldUntil) return "让路中";
      if (now < agent.deliverUntil) {
        return agent.deliverKind === "coffee"
          ? "递咖啡"
          : agent.deliverKind === "report"
            ? "汇报交付"
            : "递文件";
      }
      if (agent.chatWith && now < agent.chatUntil) {
        const spotId = agent.goal?.spotId ?? "";
        return ["tea", "tea2", "teaChat", "snack"].includes(spotId) ? "茶水间聊天" : "休闲聊天";
      }
      if (dept.busy) {
        if (agent.mode === "seated") return "干活中";
        if (agent.goal?.kind === "slot") return "向调度员 汇报";
        return "回工位干活";
      }
      if (dept.queued > 0) {
        if (agent.goal?.kind === "slot")
          return agent.mode === "walking" ? "去调度台接单" : "排队等调度";
        return agent.mode === "walking" ? "回工位等派单" : "工位待命·已接单";
      }
      const goal = agent.goal;
      if (agent.mode === "walking") {
        if (goal?.kind === "desk" || goal?.kind === "standDesk") return "回工位";
        if (goal?.kind === "slot") return "去调度台";
        if (goal?.spotId?.startsWith("visit:")) {
          return agent.carry === "coffee"
            ? "带咖啡串工位"
            : agent.carry === "file"
              ? "带文件串工位"
              : "串工位路上";
        }
        return goal?.label ? `去${goal.label}` : "走动中";
      }
      if (goal?.kind === "slot") return "在调度台汇报";
      if (goal?.kind === "standDesk") return "调度台值守";
      if (goal?.kind === "desk") {
        if (dept.review > 0) return "等验收结果";
        return agent.isCoordinator ? "调度待命" : "工位待命";
      }
      switch (goal?.activity) {
        case "read":
          return goal.sit ? `${goal.label ?? "休闲角"}看书` : "书架看书";
        case "drink":
          return goal.label === "茶水间" ? "茶水间喝咖啡" : `${goal.label ?? "休闲角"}喝咖啡`;
        case "chat":
          return goal.spotId?.startsWith("visit:")
            ? "串工位讨论"
            : `${goal.label ?? "办公室"}聊天`;
        case "present":
          return goal.label === "调度大屏" ? "看调度大屏" : "白板前讨论";
        case "print":
          return "打印文件";
        case "file":
          return "归档文件";
        default:
          return goal?.label ? `${goal.label}透气` : "待命";
      }
    };
    let lastActivityPushAt = -10;
    let lastActivityKey = "";

    const cameraRight = new THREE.Vector3();
    const orbPoint = new THREE.Vector3();
    /** One simulation step for everybody, plus labels, rings and beams. */
    const updateAgents = (dt: number, now: number) => {
      const { departments: depts, counts } = dataRef.current;
      const deptById = new Map(depts.map((dept) => [dept.id, dept]));
      tickMeeting(now, counts);
      for (const agent of agents) {
        const dept = deptById.get(agent.id);
        if (!dept) continue;
        tickAgent(agent, dept, counts, now);
        if (!reduceMotion) moveAgent(agent, dt, now);
      }
      if (!reduceMotion) separateAgents();
      tickInteractions(now);
      cameraRight.setFromMatrixColumn(camera.matrixWorld, 0);
      const coordinator = agentById.get("coordinator");
      const activityMap: Record<string, string> = {};
      for (const agent of agents) {
        const dept = deptById.get(agent.id);
        if (!dept) continue;
        poseAgent(agent, dept, now, dt);
        // Floating label: trade + live activity, redrawn on change only
        const activityText = activityOf(agent, dept, now);
        activityMap[agent.id] = activityText;
        if (activityText !== agent.activityText) {
          agent.activityText = activityText;
          agent.labelDraw(
            activityText,
            dept.blocked ? "#dc2626" : dept.busy || agent.summoned ? "#16a34a" : "#b9b2a2",
          );
        }
        const statusColor = dept.blocked ? "#ef4444" : dept.busy ? "#22c55e" : "#b9b2a2";
        agent.ring.material.color.set(statusColor);
        agent.ring.material.emissive.set(statusColor);
        agent.dot.material.color.set(statusColor);
        agent.dot.material.emissive.set(statusColor);
        const pulse = dept.blocked
          ? 0.95 + Math.sin(now * 3.2 + agent.rig.phase) * 0.45
          : dept.busy
            ? 0.9 + Math.sin(now * 3.4 + agent.rig.phase) * 0.45
            : 0.22;
        agent.ring.material.emissiveIntensity =
          reduceMotion ? (dept.blocked || dept.busy ? 0.95 : 0.25) : pulse;
        agent.dot.material.emissiveIntensity =
          reduceMotion ? (dept.blocked || dept.busy ? 1.3 : 0.4) : pulse + 0.55;
        const ringScale =
          (dept.blocked || dept.busy) && !reduceMotion
            ? 1 + Math.sin(now * 3.4 + agent.rig.phase) * 0.06
            : 1;
        agent.ring.scale.set(ringScale, ringScale, 1);
        const labelY =
          3.06 - agent.sitBlend * 0.4 +
          (reduceMotion ? 0 : Math.sin(now * 1.8 + agent.rig.phase) * 0.035);
        agent.label.position.set(agent.root.position.x, labelY, agent.root.position.z);
        agent.dot.position.set(
          agent.root.position.x + cameraRight.x * 1.02,
          labelY + 0.18,
          agent.root.position.z + cameraRight.z * 1.02,
        );
        // Blocked exclamation badge bobbing over the trade label
        agent.alert.visible = dept.blocked && !agent.isCoordinator;
        if (dept.blocked) {
          const bob = reduceMotion ? 0 : Math.abs(Math.sin(now * 3.2 + agent.rig.phase)) * 0.12;
          agent.alert.position.set(
            agent.root.position.x + cameraRight.x * 0.95,
            labelY + 0.62 + bob,
            agent.root.position.z + cameraRight.z * 0.95,
          );
          const alertScale = reduceMotion ? 0.62 : 0.62 + Math.sin(now * 3.2 + agent.rig.phase) * 0.05;
          agent.alert.scale.set(alertScale, alertScale, 1);
        }
      }
      // Report live activities to the app member cards (throttled,
      // only when something actually changed)
      const activityKey = agents.map((agent) => activityMap[agent.id] ?? "").join("|");
      if (activityKey !== lastActivityKey && now - lastActivityPushAt > 0.4) {
        lastActivityKey = activityKey;
        lastActivityPushAt = now;
        setActivities(activityMap);
        onActivityRef.current?.(activityMap);
      }
      // Interaction speech bubbles float over their speakers
      for (let i = activeSpeech.length - 1; i >= 0; i--) {
        const entry = activeSpeech[i];
        if (!entry) continue;
        const speaker = agentById.get(entry.agentId);
        if (!speaker || now >= entry.until) {
          entry.bubble.sprite.visible = false;
          activeSpeech.splice(i, 1);
          continue;
        }
        entry.bubble.sprite.position.set(
          speaker.root.position.x,
          3.95 - speaker.sitBlend * 0.4 +
            (reduceMotion ? 0 : Math.sin(now * 2 + speaker.rig.phase) * 0.04),
          speaker.root.position.z,
        );
      }
      // Speech bubble floats over whoever is speaking in the meeting
      const speakerAgent = currentSpeakerId ? agentById.get(currentSpeakerId) : undefined;
      bubble.visible = Boolean(
        speakerAgent && meetingInfo.phase === "session" && speakerAgent.mode === "seated",
      );
      if (bubble.visible && speakerAgent) {
        bubble.position.set(
          speakerAgent.root.position.x,
          3.85 + (reduceMotion ? 0 : Math.sin(now * 2 + speakerAgent.rig.phase) * 0.04),
          speakerAgent.root.position.z,
        );
      }
      // Dispatch beams track the employee wherever they currently are
      for (const visual of visuals) {
        const dept = deptById.get(visual.id);
        const agent = agentById.get(visual.id);
        const active = Boolean(dept?.busy) && !dept?.blocked && !reduceMotion;
        if (visual.beam) visual.beam.visible = active;
        if (visual.orb) visual.orb.visible = active;
        if (!active || !visual.curve || !agent || !coordinator) continue;
        visual.curve.v0.set(coordinator.root.position.x, 2.72, coordinator.root.position.z);
        visual.curve.v2.set(agent.root.position.x, 2.72, agent.root.position.z);
        visual.curve.v1.set(
          (visual.curve.v0.x + visual.curve.v2.x) / 2,
          5.3,
          (visual.curve.v0.z + visual.curve.v2.z) / 2,
        );
        if (visual.beam && visual.beamPositions) {
          for (let i = 0; i <= 40; i++) {
            visual.curve.getPoint(i / 40, orbPoint);
            visual.beamPositions[i * 3] = orbPoint.x;
            visual.beamPositions[i * 3 + 1] = orbPoint.y;
            visual.beamPositions[i * 3 + 2] = orbPoint.z;
          }
          const attr = visual.beam.geometry.getAttribute("position");
          attr.needsUpdate = true;
        }
        if (visual.orb) {
          const k = (now * 0.3 + agent.rig.phase * 0.11) % 1;
          visual.curve.getPoint(k, orbPoint);
          visual.orb.position.copy(orbPoint);
          visual.orb.scale.setScalar(0.8 + Math.sin(k * Math.PI) * 0.7);
        }
      }
    };

    // ---- Camera fly-to presets
    let tween: {
      fromPos: THREE.Vector3;
      toPos: THREE.Vector3;
      fromTarget: THREE.Vector3;
      toTarget: THREE.Vector3;
      start: number;
      duration: number;
    } | null = null;

    const flyTween = (toPos: THREE.Vector3, toTarget: THREE.Vector3) => {
      if (reduceMotion) {
        camera.position.copy(toPos);
        controls.target.copy(toTarget);
        controls.update();
        return;
      }
      tween = {
        fromPos: camera.position.clone(),
        toPos,
        fromTarget: controls.target.clone(),
        toTarget,
        start: performance.now(),
        duration: 950,
      };
    };

    const flyTo = (id: string) => {
      if (id === "overview") {
        flyTween(overviewPos(), new THREE.Vector3(0, 1.0, 0.8));
        return;
      }
      const zone = ZONES[id] ?? { x: 0, z: 0, rotY: 0, side: 1 as const };
      const agent = agentById.get(id);
      const focusX = agent ? agent.root.position.x : zone.x;
      const focusZ = agent ? agent.root.position.z : zone.z;
      const dist = (id === "coordinator" ? 12.5 : 11) * aspectFactor();
      flyTween(
        new THREE.Vector3(focusX + dist * 0.42, dist * 0.7, focusZ + dist * 0.76),
        new THREE.Vector3(focusX, 1.3, focusZ),
      );
    };

    // Follow camera: target tracks the employee, camera keeps its
    // offset (drag still orbits around him, wheel still zooms).
    let prevFollowPos: THREE.Vector3 | null = null;
    const setFollow = (id: string | null) => {
      followRef.current = id;
      const agent = id ? agentById.get(id) : undefined;
      prevFollowPos = agent ? agent.root.position.clone() : null;
      if (id) flyTo(id);
    };

    /** 点人听令：the named employee hurries to the dispatch desk and
     *  stands ready; Coordinator stands to receive the order. Camera frames
     *  the dispatch desk above the dispatch drawer unless following. */
    const summonAgent = (id: string) => {
      const now = simNow;
      for (const other of agents) {
        if (other.id !== id) other.summoned = false;
      }
      const agent = agentById.get(id);
      if (!agent) return;
      agent.summoned = true;
      agent.chatWith = null;
      agent.greetUntil = 0;
      agent.greetPartner = null;
      agent.carry = null;
      if (!reduceMotion) {
        agent.queue = [];
        if (agent.isCoordinator) {
          beginGoal(agent, { kind: "standDesk", dwell: Infinity, activity: "present" }, now);
          showSpeech(agent, "负责人，请下令", now, 2.4);
        } else {
          beginGoal(agent, slotGoal(agent, Infinity, "present"), now);
          showSpeech(agent, "来了，负责人", now, 1.8);
        }
      }
      if (followRef.current !== id) {
        const f = aspectFactor();
        flyTween(
          new THREE.Vector3(7.6 * f, 10.6 * f, 12.6 * f),
          new THREE.Vector3(0, 0.9, 1.6),
        );
      }
    };
    const releaseSummon = () => {
      const now = simNow;
      const { departments: depts, counts } = dataRef.current;
      const deptById = new Map(depts.map((d) => [d.id, d]));
      for (const agent of agents) {
        if (!agent.summoned) continue;
        agent.summoned = false;
        const dept = deptById.get(agent.id);
        if (!dept || reduceMotion) continue;
        // Back to normal rhythm unless real work already claimed him
        if (!dept.busy && !dept.blocked && dept.queued === 0) {
          agent.queue = [];
          decideFree(agent, dept, counts, now);
        } else if (dept.queued > 0 && !dept.busy && !dept.blocked) {
          agent.dwellUntil = Math.min(agent.dwellUntil, now + rand(6, 10));
        }
      }
    };
    apiRef.current = { flyTo, summon: summonAgent, releaseSummon, setFollow };
    // Pending requests from before the scene mounted (2D list / panel)
    if (followRef.current) setFollow(followRef.current);
    if (summonRef.current) summonAgent(summonRef.current.id);

    // ---- Picking: click (not drag) an employee / desk to select the dept
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downAt: { x: number; y: number } | null = null;
    const pickAction = (
      event: PointerEvent,
    ): { action: StudioAction; personId: string | null } | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickables, true);
      for (const hit of hits) {
        const action = hit.object.userData.action as StudioAction | undefined;
        if (action) return { action, personId: null };
        const personId = hit.object.userData.personId as string | undefined;
        if (personId) {
          // 点员工本人：叫他到调度台听令派单（调度员本人 = 总派单）
          return {
            action: personId === "coordinator" ? "dispatch" : `summon:${personId}`,
            personId,
          };
        }
        const id = hit.object.userData.deptId as string | undefined;
        if (id) return { action: id === "coordinator" ? "dispatch" : `dept:${id}`, personId: null };
      }
      return null;
    };
    const onPointerDown = (event: PointerEvent) => {
      downAt = { x: event.clientX, y: event.clientY };
      tween = null;
    };
    let lastPersonClick: { id: string; at: number } | null = null;
    const onPointerUp = (event: PointerEvent) => {
      if (!downAt) return;
      const moved = Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y);
      downAt = null;
      if (moved > 7) return;
      const picked = pickAction(event);
      if (!picked) return;
      const { action, personId } = picked;
      if (personId) {
        setSelectedId(personId);
        setPresetId(personId);
        // 双击员工：镜头跟随他（同时照常听令派单，看着他走过来）
        const nowMs = performance.now();
        if (lastPersonClick?.id === personId && nowMs - lastPersonClick.at < 420) {
          followRef.current = personId;
          setFollowId(personId);
          setFollow(personId);
          lastPersonClick = null;
        } else {
          lastPersonClick = { id: personId, at: nowMs };
        }
      } else if (action.startsWith("dept:")) {
        setSelectedId(action.slice(5));
        setPresetId(action.slice(5));
      } else if (action === "dispatch") {
        setSelectedId("coordinator");
        setPresetId("coordinator");
      }
      onOpenRef.current(action);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || downAt) return;
      renderer.domElement.style.cursor = pickAction(event) ? "pointer" : "grab";
    };
    renderer.domElement.style.cursor = "grab";
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointermove", onPointerMove);

    // ---- Resize
    const resize = () => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w === 0 || h === 0) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(mount);

    // Pause rendering while off-screen
    let visible = true;
    const intersection = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0.02 },
    );
    intersection.observe(mount);

    // ---- Animation loop
    let frame = 0;
    let frameCount = 0;
    let lastRenderAt = 0;
    let lastScreenKey = "";
    let lastFrameAt = performance.now();
    let simTime = 0;
    const animate = () => {
      frame = requestAnimationFrame(animate);
      if (!visible || pausedRef.current) {
        lastFrameAt = performance.now();
        return;
      }
      const nowMs = performance.now();
      if (nowMs - lastRenderAt < (softwareRenderer ? 1500 : 20)) return; // fps cap frees main thread
      lastRenderAt = nowMs;
      frameCount += 1;
      // Clamp dt so returning from a hidden tab never teleports anyone
      const dt = Math.min((nowMs - lastFrameAt) / 1000, 0.1);
      lastFrameAt = nowMs;
      simTime += dt;
      const t = simTime;
      simNow = t;

      if (tween) {
        const k = Math.min((performance.now() - tween.start) / tween.duration, 1);
        const ease = 1 - Math.pow(1 - k, 3);
        camera.position.lerpVectors(tween.fromPos, tween.toPos, ease);
        controls.target.lerpVectors(tween.fromTarget, tween.toTarget, ease);
        if (k >= 1) tween = null;
      }
      controls.update();

      // Refresh the Coordinator big screen when real counts/status change
      const { departments: depts, counts: c } = dataRef.current;
      const screenKey = `${c.active}/${c.review}/${c.delivered}/${c.automation}/${c.blocked}/${meetingInfo.phase}/${meetingInfo.speakerName}/${meetingInfo.topic}/${depts.map((d) => `${d.busy ? 1 : d.blocked ? 2 : 0}:${d.queued}:${d.review}:${d.done}:${d.doingTitle ?? ""}`).join("|")}`;
      if (screenKey !== lastScreenKey) {
        lastScreenKey = screenKey;
        drawBigScreen();
        drawPills();
        drawProjection();
        // Desk screens + paper piles follow the real workload
        for (const d of depts) {
          const visual = deskVisuals.get(d.id);
          if (!visual) continue;
          visual.draw(d);
          visual.setPile(
            Math.max(1, Math.min(5, d.queued + d.review + (d.busy ? 2 : 0) + (d.blocked ? 1 : 0))),
          );
        }
      }
      if (!reduceMotion) {
        robot.position.y = Math.sin(t * 1.8) * 0.045;
        robot.rotation.y = -0.55 + Math.sin(t * 0.6) * 0.14;
        antennaBall.material.emissiveIntensity = 1.1 + Math.sin(t * 3.2) * 0.7;
      }

      updateAgents(dt, t);

      // Follow camera: translate with the employee, keep orbit offset
      const followAgent = followRef.current ? agentById.get(followRef.current) : undefined;
      if (followAgent) {
        if (!prevFollowPos) prevFollowPos = followAgent.root.position.clone();
        if (!tween) {
          const deltaX = followAgent.root.position.x - prevFollowPos.x;
          const deltaZ = followAgent.root.position.z - prevFollowPos.z;
          camera.position.x += deltaX;
          camera.position.z += deltaZ;
          controls.target.set(
            followAgent.root.position.x,
            1.3,
            followAgent.root.position.z,
          );
          controls.update();
        }
        prevFollowPos.copy(followAgent.root.position);
      } else {
        prevFollowPos = null;
      }

      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersection.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      controls.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else if (material) {
          const withMap = material as THREE.MeshStandardMaterial;
          withMap.map?.dispose();
          withMap.emissiveMap?.dispose();
          material.dispose();
        }
      });
      bigScreenTexture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      apiRef.current = null;
    };
    // Scene is built once per mount into 3D mode; live data flows via dataRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const entrances: { action: StudioAction; label: string; icon: typeof Send }[] = [
    { action: "dispatch", label: "下发任务（调度）", icon: Send },
    { action: "board", label: counts.blocked > 0 ? `⚠ 任务墙 · 受阻 ${counts.blocked}` : `任务墙 · 待验收 ${counts.review}`, icon: ClipboardList },
    { action: "automation", label: `自动化 · 运行中 ${counts.automation}`, icon: Bot },
    { action: "archive", label: `档案柜 · 已交付 ${counts.delivered}`, icon: Archive },
  ];

  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-[var(--bg)]">
      {mode === "3d" ? (
        <div
          ref={mountRef}
          role="img"
          aria-label="3D 工作室：现代职场卡通风员工按工种标为调度、调研、写作、开发、运营、质检，头顶标签实时显示动态（听令路上、开会中、递咖啡、干活中、受阻）。办公室有玻璃会议室、茶水间、前台接待、打印区、绿植墙、公告栏、休闲角沙发和阳光休闲角；员工定期进会议室开会轮流发言，平时茶水间聊天、串工位递咖啡文件、走道相遇打招呼让路、在休闲角看书休息，忙碌时回工位敲键盘，受阻时头顶亮感叹号并走到调度台上报。点任意员工，他立刻走到调度台前听令并打开预选该工种的派单面板；点调度员 总派单；点工位看详情；双击员工镜头跟随。点左侧白板或会议室看任务看板，点书架档案柜看交付记录，点右下角自动化机器人派自动化模板。拖动可旋转，滚轮或双指可缩放，也可切换到 2D 列表。"
          className="h-full w-full touch-none select-none"
        />
      ) : (
        <div className={`h-full overflow-y-auto bg-[var(--surface)] ${counts.attention > 0 ? "pt-[188px]" : "pt-[124px]"}`}>
          <div className="grid grid-cols-2 gap-2 px-3 pb-3" role="group" aria-label="工作室功能入口">
            {entrances.map((entry) => (
              <button
                key={entry.action}
                type="button"
                onClick={() => onOpen(entry.action)}
                className="flex min-h-11 items-center gap-2 rounded-2xl bg-[var(--surface-2)] px-3.5 text-left text-sm font-bold"
              >
                <entry.icon size={17} aria-hidden className="shrink-0" />
                {entry.label}
              </button>
            ))}
          </div>
          <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]" aria-label="工种状态列表">
            {departments.map((dept) => (
              <li
                key={dept.id}
                className={`flex items-center gap-2 px-3 py-2 ${
                  selectedId === dept.id ? "bg-[var(--accent-soft)]" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(dept.id);
                    onOpen(dept.id === "coordinator" ? "dispatch" : `dept:${dept.id}`);
                  }}
                  aria-pressed={selectedId === dept.id}
                  aria-label={`${dept.name}，实时动态 ${activities[dept.id] ?? dept.statusLabel}，查看详情`}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-2xl px-1 py-1 text-left"
                >
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
                    style={{ background: dept.color }}
                    aria-hidden
                  >
                    {dept.glyph}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 font-bold">
                      {dept.name}
                      {dept.blocked ? (
                        <span
                          className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--danger)] text-xs font-black text-white"
                          aria-label="受阻"
                        >
                          !
                        </span>
                      ) : (
                        <span
                          className={`h-2 w-2 rounded-full ${
                            dept.busy ? "bg-[var(--accent)]" : "bg-[var(--border)]"
                          }`}
                          aria-hidden
                        />
                      )}
                      <span
                        className={`truncate text-sm font-semibold ${
                          dept.blocked ? "text-[var(--danger)]" : "text-[var(--accent)]"
                        }`}
                      >
                        {activities[dept.id] ?? dept.statusLabel}
                      </span>
                    </span>
                    <span className="block truncate text-sm text-[var(--dim)]">
                      {dept.doingTitle ? `正在做：${dept.doingTitle}` : dept.duty}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`叫${dept.name}听令派单`}
                  onClick={() => {
                    setSelectedId(dept.id);
                    setMode("3d");
                    onOpen(dept.id === "coordinator" ? "dispatch" : `summon:${dept.id}`);
                  }}
                  className="flex min-h-11 shrink-0 items-center gap-1 rounded-full bg-[var(--accent)] px-3 text-sm font-bold text-[var(--on-accent)]"
                >
                  <Send size={15} aria-hidden /> 听令
                </button>
                <button
                  type="button"
                  aria-label={`跟随${dept.name}`}
                  aria-pressed={followId === dept.id}
                  onClick={() => {
                    setMode("3d");
                    setFollow(dept.id);
                  }}
                  className={`flex min-h-11 shrink-0 items-center gap-1 rounded-full px-3 text-sm font-bold ${
                    followId === dept.id
                      ? "bg-[var(--text)] text-[var(--bg)]"
                      : "bg-[var(--surface-2)] text-[var(--dim)]"
                  }`}
                >
                  <LocateFixed size={15} aria-hidden /> 跟随
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Overlay: hint + 3D/2D switch */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-end gap-2 p-3">
        <div
          className="pointer-events-auto flex shrink-0 rounded-full bg-[var(--surface)]/92 p-1 shadow-md backdrop-blur"
          role="group"
          aria-label="切换 3D 场景或 2D 列表"
        >
          <button
            type="button"
            aria-pressed={mode === "3d"}
            onClick={() => setMode("3d")}
            className={`flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-sm font-bold sm:px-3.5 ${
              mode === "3d" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
            }`}
          >
            <Box size={16} aria-hidden /> 3D
          </button>
          <button
            type="button"
            aria-pressed={mode === "2d"}
            onClick={() => setMode("2d")}
            className={`flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-sm font-bold sm:px-3.5 ${
              mode === "2d" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
            }`}
          >
            <List size={16} aria-hidden /> 列表
          </button>
        </div>
      </div>

      {mode === "3d" && (
        <>
          <div className="absolute bottom-[116px] left-3 z-10 flex max-w-[calc(100vw-24px)] items-center gap-2 sm:bottom-[68px]">
            <p className="pointer-events-none flex min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--surface)]/92 px-3 py-2 text-xs font-semibold text-[var(--dim)] shadow-md backdrop-blur">
              <MousePointerClick size={14} aria-hidden className="shrink-0" />
              <span className="sm:hidden">点员工听令派单 · 双击跟随</span>
              <span className="hidden sm:inline">拖动旋转 · 点员工听令派单 · 双击员工跟随 · 点工位看详情</span>
            </p>
            {presetId !== "overview" && (
              <button
                type="button"
                aria-pressed={followId === presetId}
                aria-label={
                  followId === presetId
                    ? `退出跟随${departments.find((d) => d.id === presetId)?.name ?? ""}`
                    : `跟随${departments.find((d) => d.id === presetId)?.name ?? ""}`
                }
                onClick={() => setFollow(followId === presetId ? null : presetId)}
                className={`flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm font-bold shadow-md backdrop-blur ${
                  followId === presetId
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "bg-[var(--surface)]/92 text-[var(--text)]"
                }`}
              >
                <LocateFixed size={16} aria-hidden />
                {followId === presetId
                  ? `跟随中 · ${activities[presetId] ?? ""}`
                  : `跟随${departments.find((d) => d.id === presetId)?.name ?? ""}`}
              </button>
            )}
          </div>
          {/* View presets */}
          <div
            className="absolute inset-x-3 bottom-3 z-10 grid max-w-2xl grid-cols-4 gap-2 sm:grid-cols-7"
            role="group"
            aria-label="视角预设"
          >
            {[{ id: "overview", name: "全景", blocked: counts.blocked > 0 }, ...departments].map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-pressed={presetId === preset.id}
                aria-label={
                  preset.id === "overview"
                    ? "全景视角"
                    : `${preset.name}视角，实时动态 ${activities[preset.id] ?? ""}${preset.blocked ? "，有受阻任务" : ""}，双击跟随`
                }
                onClick={() => goPreset(preset.id)}
                onDoubleClick={() => {
                  if (preset.id !== "overview") setFollow(preset.id);
                }}
                className={`relative min-h-11 min-w-0 whitespace-nowrap rounded-full px-1.5 text-sm font-bold shadow-md sm:px-3 ${
                  presetId === preset.id
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : preset.blocked
                      ? "bg-[var(--danger-soft)] text-[var(--danger)] backdrop-blur"
                      : "bg-[var(--surface)]/92 text-[var(--dim)] backdrop-blur hover:text-[var(--text)]"
                }`}
              >
                {preset.name}
                {preset.blocked && preset.id !== "overview" && (
                  <span
                    className="absolute -right-0.5 -top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--danger)] text-[11px] font-black text-white"
                    aria-hidden
                  >
                    !
                  </span>
                )}
              </button>
            ))}
          </div>
        </>
      )}
      {mode === "2d" && webglFailed && (
        <p className="absolute left-3 top-3 z-10 rounded-full bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--dim)] shadow-md">
          此设备不支持 3D，已切换列表
        </p>
      )}
    </div>
  );
}
