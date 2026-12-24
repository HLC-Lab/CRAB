// Four programs: boxes, cables, the wires of an open node, glyphs. Edges are antialiased here (no
// MSAA), colours are premultiplied, and what the pointer or the traffic changes is read from small
// textures, so a hover uploads bytes and a zoom only uniforms.

/** Texels across every per-thing texture: thing `i` is at (i % WIDE, i / WIDE). */
export const WIDE = 1024;

/** Palette slots of the box program. Face tones follow `TONE`, one hue per core group `HUE`. */
export const SLOT = {
  none: 0,
  node: 1,
  bg: 2,
  frame: 3,
  frameLine: 4,
  bar: 5,
  barLine: 6,
  switch: 7,
  switchLine: 8,
  accent: 9,
  self: 10,
  chosen: 11,
  cable: 12,
  unknown: 13,
  marquee: 14,
  text: 15,
  soft: 16,
  panel: 17,
  well: 18,
  edge: 19,
  cpu: 20,
  memory: 21,
  gpu: 22,
  nvlink: 23,
  nic: 24,
  net: 25,
  pcie: 26,
} as const;
export const SLOTS = 27;
export const HUES = 8;

/** What a box is, for how light and dimming change it. */
export const KIND = {
  plain: 0,
  node: 1,
  switch: 2,
  island: 3,
  core: 4,
  part: 5,
  port: 6,
  dropPort: 7,
  /** A core switch drawn across the whole map: lit softly, there are dozens. */
  rail: 8,
} as const;

/** Bits of a wire piece's flags. */
export const WIRE = {
  dashed: 1,
  /** A quarter circle round a corner; else a straight piece. */
  arc: 2,
  /** This end of the piece is an end of the wire, on the edge of a box. */
  end0: 4,
  end1: 8,
  /** A round cap: joins pieces that meet at no rounded corner. */
  round0: 16,
  round1: 32,
  /** The node's network cable, drawn as its line on the map is; its tone is that line. */
  cable: 64,
} as const;

// One projection and one snap rule for every program, so a world point lands on one device pixel
// whatever draws it. The eye is split in two floats (`eyeOf`), so nothing is lost far from the origin
// at a deep zoom. `curve.ts` has the same in TypeScript.
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
uniform vec4 uEye;   // the world point at the stage's corner, high and low parts
uniform float uK;    // device px per world unit
uniform vec2 uRes;
vec2 scr(vec2 w) { return ((w - uEye.xy) - uEye.zw) * uK; }
float edge(float v) { return floor(v + 0.5); }
float mid(float v, float w) { return floor(v - w * 0.5 + 0.5) + w * 0.5; }
float wholeWidth(float w) { return w < 1.0 ? w : floor(w) + smoothstep(0.3, 0.7, fract(w)); }
vec4 clip(vec2 px) { return vec4(px.x / uRes.x * 2.0 - 1.0, 1.0 - px.y / uRes.y * 2.0, 0.0, 1.0); }
ivec2 at(int i) { return ivec2(i % ${WIDE}, i / ${WIDE}); }
const vec4 GONE = vec4(2.0, 2.0, 2.0, 1.0);
`;

// How a cable's line looks: the same for the map and for its wire inside an open node.
const LOOK = `
uniform usampler2D uLit;           // state, share of the line's cables that are lit
uniform sampler2D uLoad;           // load 0..254, 255 unknown
uniform vec4 uPal[${SLOTS}];
uniform vec3 uHue[${HUES}];
uniform float uAlpha, uInk, uLitAlpha, uWidth, uPerCable, uMaxWidth, uOpen, uDim, uDpr;
uniform bool uAny, uHues, uTraffic;
uniform vec3 uRamp[3];
struct Look { vec4 col; float width; int dash; };
Look lookOf(int line, float count, int group, bool litPass, uvec2 lit) {
  int state = int(lit.r);
  float width = min(uMaxWidth, uWidth + (count - 1.0) * uPerCable);
  // Open, a node's cable takes the colour of the network inside it.
  vec4 col = vec4(mix(uPal[${SLOT.cable}].rgb, uPal[${SLOT.net}].rgb, uOpen), uPal[${SLOT.cable}].a);
  float alpha = uAlpha, ink = mix(uInk, 1.0, uOpen);
  int dash = 0;
  if (uTraffic) {
    float load = texelFetch(uLoad, at(line), 0).r * 255.0;
    if (load > 254.5) { col = uPal[${SLOT.unknown}]; dash = 1; }
    else {
      float l = load / 254.0;
      col = vec4(l < 0.5 ? mix(uRamp[0], uRamp[1], l * 2.0) : mix(uRamp[1], uRamp[2], l * 2.0 - 1.0), 1.0);
      ink = min(1.0, ink * (0.6 + l * 1.3));
      width *= 0.85 + l * 0.6;
    }
  }
  if (litPass) {
    // Only the lit share of a line is drawn lit: its width stays a true sum.
    width = max(uDpr, width * float(lit.g) / 255.0) + max(1.0, floor(0.5 * uDpr + 0.5));
    vec4 hot = state == 3 ? uPal[${SLOT.self}] : state == 4 ? uPal[${SLOT.chosen}]
      : uHues && group >= 0 ? vec4(uHue[group % ${HUES}], 1.0) : uPal[${SLOT.accent}];
    if (!uTraffic) col = hot;
    alpha = state == 2 ? uLitAlpha : 1.0;
  } else {
    // Ink is mixed into the ground, not into the alpha: however many lines overlap, a pixel is never
    // brighter than one line.
    col.rgb = mix(uPal[${SLOT.bg}].rgb, col.rgb, ink);
    if (uAny && state != 1) {
      col.rgb = mix(uPal[${SLOT.bg}].rgb, col.rgb, 1.0 - uDim * 0.6);
      alpha *= 1.0 - uDim * 0.55;
    }
  }
  width = wholeWidth(width);
  // Thinner than a pixel: fade instead of breaking up.
  if (width < 1.0) { alpha *= width; width = 1.0; }
  return Look(vec4(col.rgb, col.a * alpha), width, dash);
}
`;

export const BOX_VS = `${HEAD}
layout(location=0) in vec4 aRect;
layout(location=1) in vec4 aStyle;  // radius (world), fill slot, line slot, alpha
layout(location=2) in vec2 aRef;    // kind, index
uniform vec4 uPal[${SLOTS}];
uniform usampler2D uLitNode, uLitSwitch, uLitIsland, uLitCore, uLitCable, uLitDrop;
uniform sampler2D uNodeColor;
uniform bool uAny;
uniform float uDim, uDpr;
uniform vec2 uCard;
out vec2 vP; flat out vec2 vHalf; flat out vec4 vFill; flat out vec4 vLine; flat out vec2 vEdge;
flat out vec4 vFold;  // of a shared node: the corner's colour and size
void main() {
  int fill = int(aStyle.y), line = int(aStyle.z), kind = int(aRef.x), index = int(aRef.y);
  // Edges on device pixels: tiles stay sharp and even at every zoom.
  vec2 a = scr(aRect.xy), b = scr(aRect.xy + aRect.zw);
  a = vec2(edge(a.x), edge(a.y)); b = max(vec2(edge(b.x), edge(b.y)), a + 1.0);
  if (a.x > uRes.x || a.y > uRes.y || b.x < 0.0 || b.y < 0.0) { gl_Position = GONE; return; }
  int state = 2;
  if (kind == 1 || kind == 5) state = int(texelFetch(uLitNode, at(index), 0).r);
  else if (kind == 2 || kind == 8) state = int(texelFetch(uLitSwitch, at(index), 0).r);
  else if (kind == 3) state = int(texelFetch(uLitIsland, at(index), 0).r);
  else if (kind == 4) state = int(texelFetch(uLitCore, at(index), 0).r);
  else if (kind == 6) state = int(texelFetch(uLitCable, at(index), 0).r);
  else if (kind == 7) state = int(texelFetch(uLitDrop, at(index), 0).r);
  vec4 f = fill == 1 ? vec4(texelFetch(uNodeColor, at(index), 0).rgb, 1.0) : uPal[fill];
  vec4 l = line == 1 ? vec4(texelFetch(uNodeColor, at(index), 0).rgb, 1.0) : uPal[line];
  float width = max(1.0, floor(uDpr));
  // A tile with words on it darkens to a panel of its hue, then keeps the hue as a frame.
  if (kind == 1 && uCard.x > 0.0) {
    l = vec4(f.rgb, uCard.x);
    f = mix(f, uPal[17], mix(uCard.x * 0.62, 0.91, uCard.y));
  }
  // The boxes of a node's face step back with its tile: kind 5 carries the node's own state.
  bool dimmed = uAny && state == 0 && kind != 0;
  // State 3 is every member of what is pointed at, a whole island too: they show in full, and the
  // frame round the thing itself comes as an outline. Only a selection and the frames are ringed.
  if (kind == 8) {
    if (uAny && state == 2) f = mix(f, uPal[9], 0.14);
    else if (state >= 3) f = mix(f, uPal[9], 0.45);
  } else if (kind >= 6) {
    if (uAny && state >= 2) f = state == 4 ? uPal[11] : uPal[9];
  } else if (kind == 2) {
    if (uAny && state == 2) { f = mix(f, uPal[9], 0.45); l = uPal[9]; }
    else if (state >= 3) { f = mix(f, uPal[9], 0.65); l = uPal[9]; }
  } else if (kind == 3 || kind == 4) {
    if (state == 2 && uAny) l = mix(l, uPal[9], 0.45);
    else if (state == 3) { l = uPal[10]; width *= 2.0; }
  } else if (kind == 1 && state == 4) {
    l = uPal[11]; width *= 2.0;
  }
  if (dimmed) { f.rgb = mix(uPal[2].rgb, f.rgb, 1.0 - uDim); l.rgb = mix(uPal[2].rgb, l.rgb, 1.0 - uDim); }
  f.a *= aStyle.w; l.a *= aStyle.w;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = mix(a - 1.0, b + 1.0, corner);
  vHalf = (b - a) * 0.5; vP = p - a - vHalf; vFill = f; vLine = l;
  // Corners stay corners however large a box grows.
  float radius = min(aStyle.x * uK, 10.0 * uDpr);
  vEdge = vec2(min(radius, min(vHalf.x, vHalf.y)), l.a == 0.0 ? 0.0 : min(width, vHalf.x));
  // A node that runs several jobs (the paint's alpha byte) has its top right corner folded off.
  bool shared = kind == 1 && fill == 1 && texelFetch(uNodeColor, at(index), 0).a < 0.9;
  vFold = vec4(uPal[2].rgb, shared ? min(min(vHalf.x, vHalf.y) * 1.3, 14.0 * uDpr) : 0.0);
  gl_Position = clip(p);
}`;

export const BOX_FS = `#version 300 es
precision highp float;
in vec2 vP; flat in vec2 vHalf; flat in vec4 vFill; flat in vec4 vLine; flat in vec2 vEdge; flat in vec4 vFold;
out vec4 o;
void main() {
  vec2 q = abs(vP) - vHalf + vEdge.x;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - vEdge.x;
  vec4 c = vec4(vFill.rgb, 1.0) * vFill.a;
  if (vEdge.y > 0.0) {
    float e = clamp(d + vEdge.y + 0.5, 0.0, 1.0) * vLine.a;
    c = vec4(vLine.rgb, 1.0) * e + c * (1.0 - e);
  }
  if (vFold.a > 0.0) {
    float past = vFold.a - (vHalf.x - vP.x) - (vP.y + vHalf.y);
    c = mix(c, vec4(vFold.rgb, 1.0), clamp(past + 0.5, 0.0, 1.0));
  }
  o = c * clamp(0.5 - d, 0.0, 1.0);
}`;

/** Vertices of a strip for at most `curve` segments to the lane and `corner` round into the port. */
export function cableVertices(curve: number, corner: number, lane: boolean): number {
  // The lane adds its far end, the corner's start and two breaks of three points.
  // Two more for the straight pieces at its ports.
  return 2 * (curve + 3 + (lane ? corner + 8 : 0));
}

/**
 * One cable as a strip along its path: the first curve from the upper end `a` to the lower end `b`
 * (or to the lane), the lane, and the corner into `b`. Segments are spent only on the part inside the
 * window, so the chords stay within 0.1 px at any zoom.
 *
 * The first curve is any cubic. By default its handles are straight under and over the ends (it
 * leaves and arrives upright). `aBend` gives free handles instead, in world units: from the upper end
 * `aBend.xy`, from the curve's other end `aBend.zw`; all zero means upright. An end whose handle is
 * more level than upright sits on the left or right side of its box, else on its top or bottom.
 * A cable meets a box in a straight piece `uStub` long (world units, a port's mark and some), so it
 * arrives along the port's axis however wide its run: the curve lies between the straight pieces.
 * Ends on a side are straight already.
 *
 * `curve.ts` has the same geometry in TypeScript.
 */
export const CABLE_VS = `${HEAD}${LOOK}
layout(location=0) in vec4 aFrom;  // upper end, lower end at weight 0
layout(location=1) in vec4 aTo;    // and at weight 1
layout(location=2) in vec3 aLane;  // lane x at 0 and 1, lane y
layout(location=3) in vec3 aInfo;  // line, cables in it, core group
layout(location=4) in vec4 aBend;  // free handles, or zero
uniform float uMix, uTurn, uStub;
uniform bool uLitPass;
uniform int uCurve, uCorner;  // segments at most
out float vD; flat out float vHalf; flat out vec4 vColor; flat out int vDash;

const float TOL = 0.1, MARGIN = 32.0, HALF_PI = 1.5707963267948966;

struct Run { vec2 p0, c1, c2, p3; float t0, t1, a, g0, g1; int n; };

float halfSpread(float t, float a) { return 2.0 * t / (sqrt(t + a) + sqrt(a)); }
float spread(float t, float a) {
  return t <= 0.5 ? halfSpread(t, a) : 2.0 * halfSpread(0.5, a) - halfSpread(1.0 - t, a);
}
float unspread(float g, float a) {
  float top = halfSpread(0.5, a);
  float h = g <= top ? g : 2.0 * top - g;
  float t = h * h * 0.25 + h * sqrt(a);
  return g <= top ? t : 1.0 - t;
}
float invX(float v) {
  float t = 0.5 - sin(asin(1.0 - 2.0 * v) / 3.0);
  return clamp(t - (t * t * (3.0 - 2.0 * t) - v) / max(6.0 * t * (1.0 - t), 1e-3), 0.0, 1.0);
}
float invY(float v) { return 0.5 + sinh(asinh(4.0 * (v - 0.5)) / 3.0); }

vec2 bez(in Run r, float t) {
  float u = 1.0 - t;
  return u * u * u * r.p0 + 3.0 * u * u * t * r.c1 + 3.0 * u * t * t * r.c2 + t * t * t * r.p3;
}
vec2 velocity(in Run r, float t) {
  float u = 1.0 - t;
  return 3.0 * u * u * (r.c1 - r.p0) + 6.0 * u * t * (r.c2 - r.c1) + 3.0 * t * t * (r.p3 - r.c2);
}
float acceleration(in Run r, float t) {
  return length(6.0 * (1.0 - t) * (r.c2 - 2.0 * r.c1 + r.p0) + 6.0 * t * (r.p3 - 2.0 * r.c2 + r.c1));
}
// Whether the box of the piece s..e (its own four handles) meets the window.
bool meets(in Run r, float s, float e) {
  vec2 a = bez(r, s), d = bez(r, e);
  float step_ = (e - s) / 3.0;
  vec2 b = a + velocity(r, s) * step_, c = d - velocity(r, e) * step_;
  vec2 lo = min(min(a, b), min(c, d)), hi = max(max(a, b), max(c, d));
  return hi.x >= -MARGIN && hi.y >= -MARGIN && lo.x <= uRes.x + MARGIN && lo.y <= uRes.y + MARGIN;
}
// The part of a free curve in the window, by halving.
void bentRange(inout Run r) {
  float t0 = 1.0, t1 = 0.0;
  for (int i = 0; i < 16; i++) {
    float s = float(i) / 16.0, e = float(i + 1) / 16.0;
    if (!meets(r, s, e)) continue;
    t0 = min(t0, s);
    t1 = e;
  }
  if (t1 <= t0) { r.t0 = 0.0; r.t1 = 0.0; return; }
  float size = 1.0 / 16.0;
  for (int level = 0; level < 2; level++) {
    size /= 8.0;
    for (int i = 0; i < 8; i++)
      if (meets(r, t0 + float(i) * size, t0 + float(i + 1) * size)) { t0 += float(i) * size; break; }
    for (int i = 0; i < 8; i++)
      if (meets(r, t1 - float(i + 1) * size, t1 - float(i) * size)) { t1 -= float(i) * size; break; }
  }
  r.t0 = t0; r.t1 = t1;
}
// The t's where one axis of an upright curve is inside the window.
vec2 range(float from, float d, float size, bool y) {
  float u = clamp((-MARGIN - from) / d, 0.0, 1.0), v = clamp((size + MARGIN - from) / d, 0.0, 1.0);
  float lo = min(u, v), hi = max(u, v);
  return y ? vec2(invY(lo), invY(hi)) : vec2(invX(lo), invX(hi));
}
Run upright(vec2 p0, vec2 p3, int cap) {
  float ym = (p0.y + p3.y) * 0.5;
  Run r = Run(p0, vec2(p0.x, ym), vec2(p3.x, ym), p3, 0.0, 1.0, -1.0, 0.0, 0.0, 1);
  vec2 d = p3 - p0;
  // A straight line: one segment, however long.
  if (abs(d.x) < 0.01 || abs(d.y) < 0.01) return r;
  vec2 x = range(p0.x, d.x, uRes.x, false), y = range(p0.y, d.y, uRes.y, true);
  r.t0 = clamp(max(x.x, y.x), 0.0, 1.0);
  r.t1 = max(r.t0, min(1.0, min(x.y, y.y)));
  r.a = abs(d.y) / (4.0 * abs(d.x));
  r.g0 = spread(r.t0, r.a);
  r.g1 = spread(r.t1, r.a);
  r.n = clamp(int(ceil((r.g1 - r.g0) * sqrt(3.0 * abs(d.y) / (16.0 * TOL)) * 1.2)), 1, cap);
  return r;
}
Run bent(vec2 p0, vec2 c1, vec2 c2, vec2 p3, int cap) {
  Run r = Run(p0, c1, c2, p3, 0.0, 1.0, -1.0, 0.0, 0.0, 1);
  bentRange(r);
  float most = max(acceleration(r, r.t0), acceleration(r, r.t1));
  r.n = clamp(int(ceil((r.t1 - r.t0) * sqrt(most / (8.0 * TOL)))), 1, cap);
  return r;
}
vec2 onRun(in Run r, int j) {
  if (j <= 0) return bez(r, r.t0);
  if (j >= r.n) return bez(r, r.t1);
  float s = float(j) / float(r.n);
  return bez(r, r.a < 0.0 ? mix(r.t0, r.t1, s) : unspread(mix(r.g0, r.g1, s), r.a));
}

Run curve, corner;
bool lane, sideways, clipped0, clipped1, head, tail;
vec2 a_, b_, far, start;
float radius, sx, sy;
int arcs, total;

// The straight piece at an end whose curve rises or falls by dy, signed as dy.
float stub(float dy, float share) { return sign(dy) * min(uStub * uK, share * abs(dy)); }

// The path's points in turn; z is 1 for one with no width, where a part out of sight is skipped.
vec3 point(int j) {
  if (head) {
    if (j == 0) return vec3(a_, 0.0);
    j -= 1;
  }
  if (j <= curve.n) return vec3(onRun(curve, j), 0.0);
  int k = j - curve.n;
  if (!lane) return vec3(b_, 0.0);
  if (clipped1) {
    if (k == 1) return vec3(onRun(curve, curve.n), 1.0);
    if (k <= 3) return vec3(far, k == 2 ? 1.0 : 0.0);
    k -= 3;
  }
  if (k == 1) return vec3(start, 0.0);
  k -= 1;
  if (sideways) {
    if (k > arcs) return vec3(b_, 0.0);
    float q = float(k) / float(arcs) * HALF_PI;
    return vec3(start + vec2(sx * radius * (1.0 - cos(q)), sy * radius * sin(q)), 0.0);
  }
  if (clipped0) {
    if (k == 1) return vec3(start, 1.0);
    if (k <= 3) return vec3(onRun(corner, 0), k == 2 ? 1.0 : 0.0);
    k -= 3;
  }
  return vec3(k <= corner.n ? onRun(corner, k) : b_, 0.0);
}

// An end on the top or bottom of a box, or on its left or right side, lands by the box's own rule.
vec2 landing(vec2 p, bool level, float w) {
  return level ? vec2(edge(p.x), mid(p.y, w)) : vec2(mid(p.x, w), edge(p.y));
}

void main() {
  int line = int(aInfo.x);
  uvec2 lit = texelFetch(uLit, at(line), 0).rg;
  if (uLitPass && lit.r < 2u) { gl_Position = GONE; return; }
  vec4 end = aFrom + (aTo - aFrom) * uMix;
  vec2 a = scr(end.xy), b = scr(end.zw);
  lane = aLane.z > -1e8;
  vec2 turnAt = lane ? scr(vec2(aLane.x + (aLane.y - aLane.x) * uMix, aLane.z)) : b;
  bool free = any(notEqual(aBend, vec4(0.0)));
  vec2 lo = min(min(a, b), turnAt), hi = max(max(a, b), turnAt);
  if (free) {
    vec2 h1 = a + aBend.xy * uK, h2 = turnAt + aBend.zw * uK;
    lo = min(lo, min(h1, h2)); hi = max(hi, max(h1, h2));
  }
  if (lo.x > uRes.x + MARGIN || lo.y > uRes.y + MARGIN || hi.x < -MARGIN || hi.y < -MARGIN) {
    gl_Position = GONE;
    return;
  }

  Look look = lookOf(line, aInfo.y, int(aInfo.z), uLitPass, lit);
  float width = look.width;
  sideways = lane && aInfo.z < -1.5;
  bool flat_ = !lane && !free && end.y == end.w;
  bool levelA = flat_ || (free && abs(aBend.x) > abs(aBend.y));
  bool levelB = flat_ || sideways || (free && !lane && abs(aBend.z) > abs(aBend.w));
  a_ = landing(a, levelA, width);
  b_ = landing(b, levelB, width);
  far = lane ? vec2(mid(turnAt.x, width), turnAt.y) : b_;
  // A free curve says its own direction at its ends, and a level run has none to keep.
  bool straightened = !free && !flat_;
  float sa = straightened ? stub(far.y - a_.y, 0.35) : 0.0;
  float sb = straightened && !lane ? stub(b_.y - a_.y, 0.35) : 0.0;
  if (free) curve = bent(a_, a_ + aBend.xy * uK, far + aBend.zw * uK, far, uCurve);
  else curve = upright(a_ + vec2(0.0, sa), lane ? far : b_ - vec2(0.0, sb), uCurve);
  head = sa != 0.0 && curve.t0 < 1e-6;
  tail = sb != 0.0 && curve.t1 > 1.0 - 1e-6;
  total = curve.n + int(head) + int(tail);
  clipped0 = false;
  clipped1 = false;
  if (lane) {
    // A lane runs up to its port in an island drawn upside down.
    sb = straightened && !sideways ? stub(b_.y - far.y, 0.5) : 0.0;
    float turn = min(min(uTurn * uK, 28.0 * uDpr), abs(b_.y - sb - far.y)) * sign(b_.y - far.y);
    clipped1 = curve.t1 < 1.0 - 1e-6;
    if (sideways) {
      // Out of the lane into the side of the tile: a quarter circle, then level into the edge.
      radius = min(abs(turn), 0.6 * abs(b_.x - far.x));
      sx = sign(b_.x - far.x); sy = sign(turn);
      start = vec2(far.x, b_.y - sy * radius);
      arcs = radius <= TOL ? 1 : clamp(int(ceil(HALF_PI / (2.0 * acos(1.0 - TOL / radius)))), 1, uCorner);
      total += (clipped1 ? 3 : 0) + 1 + arcs + 1;
    } else {
      start = vec2(far.x, b_.y - sb - turn);
      corner = upright(start, b_ - vec2(0.0, sb), uCorner);
      clipped0 = corner.t0 > 1e-6;
      tail = sb != 0.0 && corner.t1 > 1.0 - 1e-6;
      total += (clipped1 ? 3 : 0) + 1 + (clipped0 ? 3 : 0) + corner.n + int(tail);
    }
  }

  int i = min(gl_VertexID >> 1, total);
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec3 p = point(i);
  float pad = width * 0.5 + 0.75;
  vec2 offset = vec2(0.0);
  if (p.z < 0.5) {
    vec2 d1 = i > 0 ? p.xy - point(i - 1).xy : vec2(0.0);
    vec2 d2 = i < total ? point(i + 1).xy - p.xy : vec2(0.0);
    bool has1 = dot(d1, d1) > 1e-6, has2 = dot(d2, d2) > 1e-6;
    d1 = has1 ? normalize(d1) : has2 ? normalize(d2) : vec2(0.0, 1.0);
    d2 = has2 ? normalize(d2) : d1;
    // The two chords meet in a mitre, so the width holds round a bend.
    vec2 n2 = vec2(-d2.y, d2.x);
    vec2 m = vec2(-d1.y, d1.x) + n2;
    m = dot(m, m) < 1e-4 ? n2 : normalize(m);
    offset = m * pad / max(dot(m, n2), 0.5);
    // A cable's own ends are cut along the edge they stand on.
    bool first = i == 0 && curve.t0 < 1e-6;
    bool last = i == total && (lane ? sideways || corner.t1 > 1.0 - 1e-6 : curve.t1 > 1.0 - 1e-6);
    if (first || last) {
      vec2 d = first ? d2 : d1;
      bool level = first ? levelA : levelB;
      if (!level && abs(d.y) > 0.5) offset = vec2(-pad / d.y, 0.0);
      if (level && abs(d.x) > 0.5) offset = vec2(0.0, pad / d.x);
    }
  }
  vD = p.z < 0.5 ? side * pad : 0.0;
  vHalf = width * 0.5; vColor = look.col; vDash = look.dash;
  gl_Position = clip(p.xy + offset * side);
}`;

export const CABLE_FS = `#version 300 es
precision highp float;
uniform float uDpr;
in float vD; flat in float vHalf; flat in vec4 vColor; flat in int vDash;
out vec4 o;
void main() {
  float c = clamp(vHalf + 0.5 - abs(vD), 0.0, 1.0) * vColor.a;
  if (vDash == 1 && fract((gl_FragCoord.x + gl_FragCoord.y) / (9.0 * uDpr)) > 0.6) c *= 0.15;
  o = vec4(vColor.rgb * c, c);
}`;

/**
 * The wires of an open node and a grid's links: straight pieces and quarter circles (`WIRE` flags).
 * Ends on a box snap as the box does; every other point sits so that the line covers whole pixels.
 */
export const WIRE_VS = `${HEAD}${LOOK}
layout(location=0) in vec4 aSeg;    // a piece's two points; an arc's corner and the point before it
layout(location=1) in vec4 aStyle;  // width (world), tone slot or cable line, flags, alpha
layout(location=2) in vec4 aRef;    // node, length along the wire before this piece, radius at each end
layout(location=3) in vec2 aNext;   // an arc's point after the corner
uniform usampler2D uLitNode;
uniform sampler2D uNodeColor;
out vec2 vP; flat out vec4 vShape; flat out vec4 vColor; flat out vec3 vDash; flat out int vFlags;
flat out vec4 vTurn;

vec2 snapped(vec2 p, vec2 other, bool isEnd, float w) {
  if (!isEnd) return vec2(mid(p.x, w), mid(p.y, w));
  vec2 d = abs(other - p);
  return d.x > d.y ? vec2(edge(p.x), mid(p.y, w)) : vec2(mid(p.x, w), edge(p.y));
}

void main() {
  int flags = int(aStyle.z), tone = int(aStyle.y), node = int(aRef.x);
  float width = wholeWidth(max(uDpr, aStyle.x * uK));
  vec4 col;
  int diag = 0;
  if ((flags & ${WIRE.cable}) != 0) {
    // The same line as outside: its width, its colour, and lit or loaded as it is.
    uvec2 lit = texelFetch(uLit, at(tone), 0).rg;
    Look look = lookOf(tone, 1.0, -1, false, lit);
    col = look.col;
    width = look.width;
    diag = look.dash;
    if (uAny && lit.r >= 2u) {
      Look hot = lookOf(tone, 1.0, -1, true, lit);
      col = vec4(mix(col.rgb, hot.col.rgb, hot.col.a), 1.0);
      width = hot.width;
    }
  } else {
    col = tone == ${SLOT.node} ? vec4(texelFetch(uNodeColor, at(node), 0).rgb, 1.0) : uPal[tone];
    if (uAny && texelFetch(uLitNode, at(node), 0).r == 0u) col.rgb = mix(uPal[${SLOT.bg}].rgb, col.rgb, 1.0 - uDim);
  }
  col.a *= aStyle.w;
  float half_ = width * 0.5;
  vec2 w0 = scr(aSeg.xy), w1 = scr(aSeg.zw);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vColor = col; vFlags = flags; vTurn = vec4(0.0);
  vDash = vec3((flags & ${WIRE.dashed}) != 0 ? 1.0 : 0.0, aRef.y * uK, float(diag));
  if ((flags & ${WIRE.arc}) != 0) {
    vec2 k = vec2(mid(w0.x, width), mid(w0.y, width));
    vec2 next = scr(aNext);
    vec2 u = normalize(vec2(mid(w1.x, width), mid(w1.y, width)) - k);
    vec2 v = normalize(vec2(mid(next.x, width), mid(next.y, width)) - k);
    float r = max(aRef.z * uK, half_);
    vec2 centre = k + (u + v) * r;
    vec2 s = k + u * r, e = k + v * r;
    vec2 lo = min(min(s, e), k) - half_ - 1.0, hi = max(max(s, e), k) + half_ + 1.0;
    vec2 p = mix(lo, hi, corner);
    vP = p - centre; vShape = vec4(half_, r, 0.0, 0.0); vTurn = vec4(-u, -v);
    gl_Position = clip(p);
    return;
  }
  bool end0 = (flags & ${WIRE.end0}) != 0, end1 = (flags & ${WIRE.end1}) != 0;
  vec2 a = snapped(w0, w1, end0, width), b = snapped(w1, w0, end1, width);
  vec2 d = b - a; float len = length(d);
  vec2 t = len > 0.001 ? d / len : vec2(1.0, 0.0), n = vec2(-t.y, t.x);
  float cut0 = aRef.z > 0.0 ? max(aRef.z * uK, half_) : 0.0;
  float cut1 = aRef.w > 0.0 ? max(aRef.w * uK, half_) : 0.0;
  a += t * cut0;
  len = max(len - cut0 - cut1, 0.0);
  float over0 = (flags & ${WIRE.round0}) != 0 ? half_ + 1.0 : 1.0;
  float over1 = (flags & ${WIRE.round1}) != 0 ? half_ + 1.0 : 1.0;
  vec2 local = vec2(mix(-over0, len + over1, corner.x), mix(-half_ - 1.0, half_ + 1.0, corner.y));
  vP = local; vShape = vec4(half_, 0.0, len, 0.0);
  gl_Position = clip(a + t * local.x + n * local.y);
}`;

export const WIRE_FS = `#version 300 es
precision highp float; precision highp int;
uniform float uDpr;
in vec2 vP; flat in vec4 vShape; flat in vec4 vColor; flat in vec3 vDash; flat in int vFlags;
flat in vec4 vTurn;
out vec4 o;
void main() {
  float half_ = vShape.x, d, along;
  if ((vFlags & ${WIRE.arc}) != 0) {
    // Only the quarter between the two straight pieces, which end where it begins.
    float s = dot(vP, vTurn.xy), e = dot(vP, vTurn.zw);
    if (s < 0.0 || e <= 0.0) discard;
    d = abs(length(vP) - vShape.y);
    along = vShape.y * atan(s, e);
  } else {
    float len = vShape.z;
    if ((vFlags & ${WIRE.round0}) == 0 && vP.x < 0.0) discard;
    if ((vFlags & ${WIRE.round1}) == 0 && vP.x >= len) discard;
    d = length(vec2(vP.x - clamp(vP.x, 0.0, len), vP.y));
    along = vP.x;
  }
  float c = clamp(half_ + 0.5 - d, 0.0, 1.0) * vColor.a;
  if (vDash.x > 0.5 && fract((vDash.y + along) / (8.0 * uDpr)) > 0.55) c = 0.0;
  if (vDash.z > 0.5 && fract((gl_FragCoord.x + gl_FragCoord.y) / (9.0 * uDpr)) > 0.6) c *= 0.15;
  o = vec4(vColor.rgb * c, c);
}`;

export const GLYPH_VS = `#version 300 es
precision highp float;
uniform vec2 uRes;
layout(location=0) in vec4 aBox;    // device px
layout(location=1) in vec4 aUv;     // atlas px
layout(location=2) in vec4 aColor;
out vec2 vUv; flat out vec4 vColor;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = aBox.xy + c * aBox.zw;
  vUv = aUv.xy + c * aUv.zw; vColor = aColor;
  gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
}`;

export const GLYPH_FS = `#version 300 es
precision highp float;
uniform sampler2D uAtlas;
uniform float uGamma;
in vec2 vUv; flat in vec4 vColor;
out vec4 o;
void main() {
  float a = pow(texture(uAtlas, vUv / vec2(textureSize(uAtlas, 0))).r, uGamma) * vColor.a;
  o = vec4(vColor.rgb * a, a);
}`;
