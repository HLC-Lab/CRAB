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

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
uniform vec3 uView;   // device px = world * z + xy
uniform vec2 uRes;
vec4 clip(vec2 px) { return vec4(px.x / uRes.x * 2.0 - 1.0, 1.0 - px.y / uRes.y * 2.0, 0.0, 1.0); }
ivec2 at(int i) { return ivec2(i % ${WIDE}, i / ${WIDE}); }
const vec4 GONE = vec4(2.0, 2.0, 2.0, 1.0);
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
  vec2 a = aRect.xy * uView.z + uView.xy, b = (aRect.xy + aRect.zw) * uView.z + uView.xy;
  // Edges on device pixels: tiles stay sharp and even at every zoom.
  a = floor(a + 0.5); b = max(floor(b + 0.5), a + 1.0);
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
  float radius = min(aStyle.x * uView.z, 10.0 * uDpr);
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

/**
 * Vertices of one cable drawn as `curve` segments to the lane, the lane, and `turn` segments round
 * the corner into the port; without a lane all of them go to one curve.
 */
export function cableVertices(curve: number, turn: number): number {
  return (curve + 1 + turn + 1) * 2;
}

export const CABLE_VS = `${HEAD}
layout(location=0) in vec4 aFrom;  // upper end, lower end at weight 0
layout(location=1) in vec4 aTo;    // and at weight 1
layout(location=2) in vec3 aLane;  // lane x at 0 and 1, lane y
layout(location=3) in vec3 aInfo;  // line, cables in it, core group
uniform usampler2D uLit;           // state, share of the line's cables that are lit
uniform sampler2D uLoad;           // load 0..254, 255 unknown
uniform vec4 uPal[${SLOTS}];
uniform vec3 uHue[${HUES}];
uniform float uMix, uAlpha, uInk, uLitAlpha, uWidth, uPerCable, uMaxWidth, uTurn, uDim, uDpr;
uniform bool uAny, uHues, uTraffic, uLitPass;
uniform int uCurve, uCorner;  // segments
uniform vec3 uRamp[3];
out float vD; flat out float vHalf; flat out vec4 vColor; flat out int vDash;
void main() {
  vec4 end = mix(aFrom, aTo, uMix);
  vec2 a = end.xy * uView.z + uView.xy, b = end.zw * uView.z + uView.xy;
  bool lane = aLane.z > -1e8;
  float laneX = lane ? mix(aLane.x, aLane.y, uMix) * uView.z + uView.x : b.x;
  float laneY = lane ? aLane.z * uView.z + uView.y : b.y;
  vec2 lo = min(min(a, b), vec2(laneX, laneY)), hi = max(max(a, b), vec2(laneX, laneY));
  if (lo.x > uRes.x + 20.0 || lo.y > uRes.y + 20.0 || hi.x < -20.0 || hi.y < -20.0) { gl_Position = GONE; return; }
  int line = int(aInfo.x);
  uvec2 lit = texelFetch(uLit, at(line), 0).rg;
  int state = int(lit.r);
  if (uLitPass && state < 2) { gl_Position = GONE; return; }

  int i = gl_VertexID >> 1;
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  // A lane runs up to its port in an island drawn upside down.
  float turn = lane ? min(min(uTurn * uView.z, 28.0 * uDpr), abs(b.y - laneY)) * sign(b.y - laneY) : 0.0;
  vec2 p0 = a, p3 = lane ? vec2(laneX, laneY) : b;
  float s;
  vec2 p, d;
  int CS = uCurve;
  int LAST = CS + 1 + uCorner;
  if (!lane) {
    s = float(i) / float(LAST);
  } else if (i <= CS) {
    s = float(i) / float(CS);
  } else {
    s = -1.0;
  }
  if (s >= 0.0) {
    // A cubic that leaves and arrives straight up and down.
    float ym = (p0.y + p3.y) * 0.5, u = 1.0 - s;
    vec2 c1 = vec2(p0.x, ym), c2 = vec2(p3.x, ym);
    p = u*u*u*p0 + 3.0*u*u*s*c1 + 3.0*u*s*s*c2 + s*s*s*p3;
    d = 3.0*u*u*(c1 - p0) + 6.0*u*s*(c2 - c1) + 3.0*s*s*(p3 - c2);
  } else {
    // Down the lane, then round the corner into the port.
    float t = float(i - CS - 1) / float(uCorner);
    vec2 q0 = vec2(laneX, b.y - turn), q3 = b;
    bool sideways = aInfo.z < -1.5;
    vec2 c1 = sideways ? vec2(laneX, b.y - turn * 0.45) : vec2(laneX, b.y - turn * 0.35);
    vec2 c2 = sideways ? vec2(mix(laneX, b.x, 0.45), b.y) : vec2(b.x, b.y - turn * 0.65);
    float u = 1.0 - t;
    p = u*u*u*q0 + 3.0*u*u*t*c1 + 3.0*u*t*t*c2 + t*t*t*q3;
    d = 3.0*u*u*(c1 - q0) + 6.0*u*t*(c2 - c1) + 3.0*t*t*(q3 - c2);
  }
  if (dot(d, d) < 1e-6) d = vec2(0.0, 1.0);
  vec2 n = normalize(vec2(-d.y, d.x));

  float width = min(uMaxWidth, uWidth + (aInfo.y - 1.0) * uPerCable);
  vec4 col = uPal[12];
  float alpha = uAlpha, ink = uInk;
  int dash = 0;
  if (uTraffic) {
    float load = texelFetch(uLoad, at(line), 0).r * 255.0;
    if (load > 254.5) { col = uPal[13]; dash = 1; }
    else {
      float l = load / 254.0;
      col = vec4(l < 0.5 ? mix(uRamp[0], uRamp[1], l * 2.0) : mix(uRamp[1], uRamp[2], l * 2.0 - 1.0), 1.0);
      ink = min(1.0, ink * (0.6 + l * 1.3));
      width *= 0.85 + l * 0.6;
    }
  }
  if (uLitPass) {
    // Only the lit share of a line is drawn lit: its width stays a true sum.
    width = max(uDpr, width * float(lit.g) / 255.0) + 0.5 * uDpr;
    int group = int(aInfo.z);
    vec4 hot = state == 3 ? uPal[10] : state == 4 ? uPal[11]
      : uHues && group >= 0 ? vec4(uHue[group % ${HUES}], 1.0) : uPal[9];
    if (!uTraffic) col = hot;
    alpha = state == 2 ? uLitAlpha : 1.0;
  }
  // Ink is mixed into the ground, not into the alpha: however many lines overlap, a pixel is never
  // brighter than one line.
  if (!uLitPass) col.rgb = mix(uPal[2].rgb, col.rgb, ink);
  if (!uLitPass && uAny && state != 1) {
    col.rgb = mix(uPal[2].rgb, col.rgb, 1.0 - uDim * 0.6);
    alpha *= 1.0 - uDim * 0.55;
  }
  // Thinner than a pixel: fade instead of breaking up.
  if (width < 1.0) { alpha *= width; width = 1.0; }
  float half_ = width * 0.5;
  vec2 pos = p + n * side * (half_ + 0.75);
  vD = side * (half_ + 0.75); vHalf = half_; vColor = vec4(col.rgb, col.a * alpha); vDash = dash;
  gl_Position = clip(pos);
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

export const WIRE_VS = `${HEAD}
layout(location=0) in vec4 aSeg;    // world x0, y0, x1, y1
layout(location=1) in vec4 aStyle;  // width (world), tone slot, dashed, alpha
layout(location=2) in vec2 aRef;    // node, length along the wire before this piece (world)
uniform vec4 uPal[${SLOTS}];
uniform usampler2D uLitNode;
uniform sampler2D uNodeColor;
uniform bool uAny;
uniform float uDim, uDpr;
out vec2 vP; flat out vec2 vHalfLen; flat out vec4 vColor; flat out vec2 vDash;
void main() {
  vec2 a = aSeg.xy * uView.z + uView.xy, b = aSeg.zw * uView.z + uView.xy;
  float half_ = max(uDpr, aStyle.x * uView.z) * 0.5;
  vec2 d = b - a; float len = length(d);
  vec2 t = len > 0.001 ? d / len : vec2(1.0, 0.0), n = vec2(-t.y, t.x);
  // A wire on an axis sits on whole pixels.
  vec2 shift = vec2(0.0);
  if (abs(t.x) > 0.999) shift.y = floor(a.y - half_ + 0.5) + half_ - a.y;
  if (abs(t.y) > 0.999) shift.x = floor(a.x - half_ + 0.5) + half_ - a.x;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 local = vec2(mix(-half_ - 1.0, len + half_ + 1.0, corner.x), mix(-half_ - 1.0, half_ + 1.0, corner.y));
  vec2 p = a + shift + t * local.x + n * local.y;
  int tone = int(aStyle.y), node = int(aRef.x);
  vec4 col = tone == 1 ? vec4(texelFetch(uNodeColor, at(node), 0).rgb, 1.0) : uPal[tone];
  if (uAny && texelFetch(uLitNode, at(node), 0).r == 0u) col.rgb = mix(uPal[2].rgb, col.rgb, 1.0 - uDim);
  col.a *= aStyle.w;
  vP = local; vHalfLen = vec2(half_, len); vColor = col;
  vDash = vec2(aStyle.z, aRef.y * uView.z);
  gl_Position = clip(p);
}`;

export const WIRE_FS = `#version 300 es
precision highp float;
uniform float uDpr;
in vec2 vP; flat in vec2 vHalfLen; flat in vec4 vColor; flat in vec2 vDash;
out vec4 o;
void main() {
  float x = vP.x - clamp(vP.x, 0.0, vHalfLen.y);
  float c = clamp(vHalfLen.x + 0.5 - length(vec2(x, vP.y)), 0.0, 1.0) * vColor.a;
  if (vDash.x > 0.5 && fract((vDash.y + vP.x) / (8.0 * uDpr)) > 0.55) c = 0.0;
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
