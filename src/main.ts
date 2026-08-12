import './style.css';

/* ============================================================
   Padel Coverage Trainer
   2D top-down view of a doubles padel court. A rally auto-plays;
   on every shot the defending pair repositions and we draw their
   shared "pair zone" plus each player's individual coverage wedge
   and live angle of responsibility.
   ============================================================ */

// ---- Colors (single source, mirrored in style.css) ----
const C = {
  court: '#1b6b4c',
  courtLine: 'rgba(255,255,255,0.28)',
  net: 'rgba(255,255,255,0.85)',
  wall: '#6f8aa6',
  zone: '#f4c542',
  p1: '#4ea8ff',
  p2: '#ff6b8b',
  neutral: '#9aa5b1',
  ball: '#f5f7fa',
};

// ---- Court geometry (metres) ----
const COURT_W = 10;     // width  (x: 0..10)
const COURT_L = 20;     // length (y: 0..20)
const NET_Y = 10;       // net at midline
const HALF_W = 5;       // half court width
const CENTER_X = 5;

const FORWARD_OFF = 2.5; // forward/net stance: metres off the net
const DEEP_OFF = 7.0;    // deep/wall stance: metres off the net
const NEUTRAL_DEPTH = 5; // idle ready line: metres off the net

// ---- Timing (ms) ----
const MOVE = 650;   // player / zone easing
const HOLD = 720;   // pause between shots

// ---- Pixel mapping ----
const SCALE = 34;   // px per metre
const MARGIN = 22;  // px frame around court
const VB_W = COURT_W * SCALE + MARGIN * 2;
const VB_H = COURT_L * SCALE + MARGIN * 2;
const X = (mx: number) => MARGIN + mx * SCALE;
const Y = (my: number) => MARGIN + my * SCALE;

// ---- Math helpers ----
type Pt = { x: number; y: number };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Angle (deg) subtended at p between the rays to a and b. */
function angleAt(p: Pt, a: Pt, b: Pt): number {
  const v1x = a.x - p.x, v1y = a.y - p.y;
  const v2x = b.x - p.x, v2y = b.y - p.y;
  const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
  if (m1 === 0 || m2 === 0) return 0;
  const cos = clamp((v1x * v2x + v1y * v2y) / (m1 * m2), -1, 1);
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

// ---- Shot model ----
interface Shot {
  side: number;        // +1 team defends bottom half, -1 top half
  targetX: number;
  deep: boolean;
  left: number; right: number; mid: number;
  defenseY: number;    // player depth line (y, metres)
  p1: Pt; p2: Pt;
  landX: number; landOff: number; // ball landing
}

function neutralReady(team: number): Pt[] {
  const side = team === 0 ? -1 : 1;
  const y = NET_Y + side * NEUTRAL_DEPTH;
  return [{ x: 3.4, y }, { x: 6.6, y }];
}

function computeShot(recvTeam: number): Shot {
  const side = recvTeam === 0 ? -1 : 1;
  const targetX = 0.5 + Math.random() * (COURT_W - 1);      // across the width
  const deep = Math.random() < 0.4;                          // ~40% deep (wall) shots
  const spread = HALF_W - 0.5 * Math.abs(targetX - CENTER_X);
  const left = clamp(targetX - spread, 0, COURT_W);
  const right = clamp(targetX + spread, 0, COURT_W);
  const mid = (left + right) / 2;
  const depthOff = deep ? DEEP_OFF : FORWARD_OFF;
  const defenseY = NET_Y + side * depthOff;
  const p1: Pt = { x: (left + mid) / 2, y: defenseY };
  const p2: Pt = { x: (mid + right) / 2, y: defenseY };
  // Ball landing depth: deep shots rebound off the wall to a shallow-to-mid depth.
  const landOff = deep ? 3 + Math.random() * 3.5 : 2.5 + Math.random() * 3.5;
  const landX = clamp(targetX, 0.5, COURT_W - 0.5);
  return { side, targetX, deep, left, right, mid, defenseY, p1, p2, landX, landOff };
}

// ============================================================
//  SVG scaffolding
// ============================================================
const SVGNS = 'http://www.w3.org/2000/svg';
function el<K extends keyof SVGElementTagNameMap>(
  tag: K, attrs: Record<string, string | number> = {}
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVGNS, tag);
  for (const k in attrs) node.setAttribute(k, String(attrs[k]));
  return node;
}

const app = document.getElementById('app')!;
app.innerHTML = `
  <header>
    <h1>Padel Coverage Trainer</h1>
    <p class="sub">Watch how a defending pair should split the court and cover angles — shot after shot.</p>
  </header>
  <div class="controls">
    <button class="play" id="playBtn">▶ Play</button>
    <div class="readout">
      <span class="p1" id="p1val">P1 —°</span>
      <span class="sep">·</span>
      <span class="p2" id="p2val">P2 —°</span>
    </div>
  </div>
  <div class="court-wrap">
    <svg class="court" id="court" viewBox="0 0 ${VB_W} ${VB_H}" preserveAspectRatio="xMidYMid meet" aria-label="Top-down padel court"></svg>
  </div>
  <div class="legend">
    <h2>How to read this</h2>
    <ul>
      <li><span class="swatch zone"></span><span><b>Pair zone</b> — the defending team's <b>shared</b> response area for that one shot: everything from the net to where they stand.</span></li>
      <li><span class="swatch p1"></span><span><b>Player 1</b> — their color marks the slice of angle <b>they alone</b> are responsible for, measured from exactly where they're standing.</span></li>
      <li><span class="swatch p2"></span><span><b>Player 2</b> — the same, for the other half of the court. The angle next to each label is their live coverage in degrees.</span></li>
      <li><span class="swatch neutral"></span><span><b>Gray</b> — the attacking pair (they just hit) recovering to a neutral ready position. No zone is drawn for them.</span></li>
    </ul>
    <p class="why"><b>Why padel is more defensive than tennis or pickleball:</b> the back and side walls return the ball into play, so points rarely end on one big hit. Covering the right <b>angles</b> as a pair matters far more than swinging for winners.</p>
  </div>
  <footer>Auto-playing drill · geometry recomputed every shot</footer>
`;

const svg = document.getElementById('court') as unknown as SVGSVGElement;
const playBtn = document.getElementById('playBtn') as HTMLButtonElement;
const p1val = document.getElementById('p1val')!;
const p2val = document.getElementById('p2val')!;

// --- Static court layer ---
svg.appendChild(el('rect', { x: X(0), y: Y(0), width: COURT_W * SCALE, height: COURT_L * SCALE, rx: 6, fill: C.court }));

// service lines (3m from net) + centre service line — cosmetic realism
const svc = 3;
for (const yy of [NET_Y - svc, NET_Y + svc]) {
  svg.appendChild(el('line', { x1: X(0), y1: Y(yy), x2: X(COURT_W), y2: Y(yy), stroke: C.courtLine, 'stroke-width': 1.5 }));
}
svg.appendChild(el('line', { x1: X(CENTER_X), y1: Y(NET_Y - svc), x2: X(CENTER_X), y2: Y(NET_Y + svc), stroke: C.courtLine, 'stroke-width': 1.5 }));

// net
svg.appendChild(el('line', { x1: X(0), y1: Y(NET_Y), x2: X(COURT_W), y2: Y(NET_Y), stroke: C.net, 'stroke-width': 3, 'stroke-dasharray': '2 3' }));

// wall frame
svg.appendChild(el('rect', {
  x: X(0), y: Y(0), width: COURT_W * SCALE, height: COURT_L * SCALE, rx: 6,
  fill: 'none', stroke: C.wall, 'stroke-width': 4,
}));

// --- Dynamic layers, per team ---
interface TeamRefs {
  zone: SVGPolygonElement;
  wedge: [SVGPolygonElement, SVGPolygonElement];
  gray: [SVGCircleElement, SVGCircleElement];
  color: [SVGCircleElement, SVGCircleElement];
  label: [SVGTextElement, SVGTextElement];
}
const refs: TeamRefs[] = [];
const teamColors = [C.p1, C.p2];

for (let t = 0; t < 2; t++) {
  const zone = el('polygon', { fill: C.zone, 'fill-opacity': 0.16, stroke: C.zone, 'stroke-width': 1.6, 'stroke-dasharray': '5 4', 'stroke-linejoin': 'round' });
  svg.appendChild(zone);
  const wedge: [SVGPolygonElement, SVGPolygonElement] = [
    el('polygon', { fill: C.p1, 'fill-opacity': 0.3, stroke: C.p1, 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
    el('polygon', { fill: C.p2, 'fill-opacity': 0.3, stroke: C.p2, 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
  ];
  wedge.forEach((w) => svg.appendChild(w));
  refs.push({ zone, wedge, gray: [null as any, null as any], color: [null as any, null as any], label: [null as any, null as any] });
}
// markers + labels on top of all wedges
for (let t = 0; t < 2; t++) {
  for (let i = 0; i < 2; i++) {
    const gray = el('circle', { r: 9, fill: C.neutral, stroke: '#0f1720', 'stroke-width': 2 });
    const color = el('circle', { r: 9, fill: teamColors[i], stroke: '#0f1720', 'stroke-width': 2 });
    const label = el('text', { 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: teamColors[i], 'font-family': 'system-ui, sans-serif' });
    svg.appendChild(gray); svg.appendChild(color); svg.appendChild(label);
    refs[t].gray[i] = gray; refs[t].color[i] = color; refs[t].label[i] = label;
  }
}
// ball on very top
const ballEl = el('circle', { r: 6, fill: C.ball, stroke: '#0f1720', 'stroke-width': 1.5 });
svg.appendChild(ballEl);

// ============================================================
//  Animation state
// ============================================================
interface TeamState { p: [Pt, Pt]; alpha: number; shot: Shot | null; }
const teams: TeamState[] = [
  { p: neutralReady(0) as [Pt, Pt], alpha: 0, shot: null },
  { p: neutralReady(1) as [Pt, Pt], alpha: 0, shot: null },
];
let fromP: [Pt, Pt][] = [teams[0].p.map((q) => ({ ...q })) as [Pt, Pt], teams[1].p.map((q) => ({ ...q })) as [Pt, Pt]];
let toP: [Pt, Pt][] = [teams[0].p, teams[1].p];
let fromAlpha = [0, 0];
let toAlpha = [0, 0];

let recvTeam = 1;               // bottom team receives first
let ball: Pt = { x: 5, y: 10 };
let ballFrom: Pt = { x: 5, y: 10 };
let ballDur = MOVE;
let activeDur = MOVE;
let cycleStart = 0;
let animTime = 0;
let lastTs = 0;
let playing = false;
let started = false;

function startShot() {
  const shot = computeShot(recvTeam);
  const R = recvTeam, H = 1 - recvTeam;
  fromP = [teams[0].p.map((q) => ({ ...q })) as [Pt, Pt], teams[1].p.map((q) => ({ ...q })) as [Pt, Pt]];
  fromAlpha = [teams[0].alpha, teams[1].alpha];
  toP = [teams[0].p, teams[1].p];
  toP[R] = [shot.p1, shot.p2];
  toP[H] = neutralReady(H) as [Pt, Pt];
  toAlpha = [teams[0].alpha, teams[1].alpha];
  toAlpha[R] = 1;
  toAlpha[H] = 0;
  teams[R].shot = shot;

  // ball flight timing
  ballFrom = { ...ball };
  ballDur = shot.deep ? 460 + 160 + 380 : 560;
  activeDur = Math.max(MOVE, ballDur);
  cycleStart = animTime;
}

function ballPos(e: number, shot: Shot): Pt {
  const landPt: Pt = { x: shot.landX, y: NET_Y + shot.side * shot.landOff };
  if (shot.deep) {
    const T1 = 460, Tp = 160, T2 = 380;
    const deepPt: Pt = { x: shot.landX, y: NET_Y + shot.side * 9 };
    if (e < T1) return lerpPt(ballFrom, deepPt, easeInOut(e / T1));
    if (e < T1 + Tp) return deepPt;
    if (e < T1 + Tp + T2) return lerpPt(deepPt, landPt, easeInOut((e - T1 - Tp) / T2));
    return landPt;
  }
  const T = 560;
  if (e < T) return lerpPt(ballFrom, landPt, easeInOut(e / T));
  return landPt;
}

// ============================================================
//  Rendering
// ============================================================
function setPoly(node: SVGPolygonElement, pts: Pt[]) {
  node.setAttribute('points', pts.map((q) => `${X(q.x)},${Y(q.y)}`).join(' '));
}

function drawCoverage(t: number, live: boolean) {
  const st = teams[t];
  const r = refs[t];
  const a = st.alpha;
  const shot = st.shot;
  if (!shot || a <= 0.02) {
    r.zone.setAttribute('opacity', '0');
    r.wedge[0].setAttribute('opacity', '0');
    r.wedge[1].setAttribute('opacity', '0');
    return;
  }
  const net = NET_Y;
  // pair zone quad (fixed to the shot's spread)
  setPoly(r.zone, [
    { x: shot.left, y: net }, { x: shot.right, y: net },
    { x: shot.right, y: shot.defenseY }, { x: shot.left, y: shot.defenseY },
  ]);
  r.zone.setAttribute('opacity', String(a));
  // wedges: apex follows the live player position for the receiving team,
  // stays on the snapshot for the fading-out team.
  const a1 = live ? st.p[0] : shot.p1;
  const a2 = live ? st.p[1] : shot.p2;
  setPoly(r.wedge[0], [a1, { x: shot.left, y: net }, { x: shot.mid, y: net }]);
  setPoly(r.wedge[1], [a2, { x: shot.mid, y: net }, { x: shot.right, y: net }]);
  r.wedge[0].setAttribute('opacity', String(a));
  r.wedge[1].setAttribute('opacity', String(a));
}

function render() {
  const e = animTime - cycleStart;
  const mp = easeInOut(clamp01(e / MOVE));

  for (let t = 0; t < 2; t++) {
    teams[t].p = [lerpPt(fromP[t][0], toP[t][0], mp), lerpPt(fromP[t][1], toP[t][1], mp)] as [Pt, Pt];
    teams[t].alpha = lerp(fromAlpha[t], toAlpha[t], mp);
  }

  // coverage: receiving team draws live (apex tracks player); other fades on snapshot
  drawCoverage(recvTeam, true);
  drawCoverage(1 - recvTeam, false);

  // markers + labels
  for (let t = 0; t < 2; t++) {
    const st = teams[t];
    const r = refs[t];
    const side = t === 0 ? -1 : 1;
    for (let i = 0; i < 2; i++) {
      const q = st.p[i];
      const cx = X(q.x), cy = Y(q.y);
      r.gray[i].setAttribute('cx', String(cx)); r.gray[i].setAttribute('cy', String(cy));
      r.color[i].setAttribute('cx', String(cx)); r.color[i].setAttribute('cy', String(cy));
      r.gray[i].setAttribute('opacity', String(1 - st.alpha));
      r.color[i].setAttribute('opacity', String(st.alpha));
      // label with live angle
      let deg = 0;
      if (st.shot) {
        const s = st.shot;
        deg = i === 0
          ? angleAt(q, { x: s.left, y: NET_Y }, { x: s.mid, y: NET_Y })
          : angleAt(q, { x: s.mid, y: NET_Y }, { x: s.right, y: NET_Y });
      }
      const lx = X(q.x);
      const ly = Y(q.y + side * 1.15) + 4;
      r.label[i].setAttribute('x', String(lx));
      r.label[i].setAttribute('y', String(ly));
      r.label[i].setAttribute('opacity', String(st.alpha));
      r.label[i].textContent = `P${i + 1} ${deg}°`;
    }
  }

  // readout from the receiving team
  const rs = teams[recvTeam];
  if (rs.shot) {
    const s = rs.shot;
    const d1 = angleAt(rs.p[0], { x: s.left, y: NET_Y }, { x: s.mid, y: NET_Y });
    const d2 = angleAt(rs.p[1], { x: s.mid, y: NET_Y }, { x: s.right, y: NET_Y });
    p1val.textContent = `P1 ${d1}°`;
    p2val.textContent = `P2 ${d2}°`;
  }

  // ball
  if (teams[recvTeam].shot) {
    ball = ballPos(e, teams[recvTeam].shot!);
  }
  ballEl.setAttribute('cx', String(X(ball.x)));
  ballEl.setAttribute('cy', String(Y(ball.y)));

  // advance the state machine
  if (e >= activeDur + HOLD) {
    recvTeam = 1 - recvTeam;
    startShot();
  }
}

// ============================================================
//  Loop + controls
// ============================================================
function frame(ts: number) {
  if (!playing) return;
  if (lastTs === 0) lastTs = ts;
  const dt = Math.min(ts - lastTs, 50); // clamp big gaps (tab switch)
  lastTs = ts;
  animTime += dt;
  render();
  requestAnimationFrame(frame);
}

function play() {
  if (playing) return;
  playing = true;
  playBtn.textContent = '❚❚ Pause';
  lastTs = 0;
  if (!started) {
    started = true;
    startShot();
  }
  requestAnimationFrame(frame);
}

function pause() {
  playing = false;
  playBtn.textContent = '▶ Play';
}

playBtn.addEventListener('click', () => (playing ? pause() : play()));

// draw the initial idle frame
render();
