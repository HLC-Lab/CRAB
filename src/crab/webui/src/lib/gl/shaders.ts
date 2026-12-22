// The GLSL of the map. Every instance lives in world units; the camera is a uniform (`uCamHi` +
// `uCamLo` is the world point at the stage's top-left corner) and all sizes of strokes are css px, so
// a hairline stays a hairline at every zoom. Antialiasing is analytic (no multisampling).

import { LANE } from "@/lib/fabricSceneLink";

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uCamHi;
uniform vec2 uCamLo;
uniform float uK;
uniform vec2 uRes;
uniform float uDpr;
vec2 toScreen(vec2 w) { return ((w - uCamHi) - uCamLo) * uK; }
vec4 clipPos(vec2 s) { return vec4(s.x / uRes.x * 2.0 - 1.0, 1.0 - s.y / uRes.y * 2.0, 0.0, 1.0); }
`;

/** Shared by the two instanced shapes: the lit mixes and what the current pass draws. */
const LIT = `
layout(location = 5) in vec4 aHl;
uniform float uHover;
uniform float uPin;
uniform int uLit;
uniform vec3 uHoverColor;
uniform vec3 uPinColor;
float litAmount(out vec3 color) {
  float h = mix(aHl.x, aHl.y, uHover);
  float p = aHl.z * uPin;
  float a = max(h, p);
  color = a > 0.0 ? mix(uPinColor, uHoverColor, clamp((h - p) * 4.0 + 0.5, 0.0, 1.0)) : uPinColor;
  return a;
}
float dimmed() { return mix(1.0, mix(0.6, 1.0, max(aHl.z, aHl.w)), uPin); }
`;

export const RECT_VS = `${HEAD}${LIT}
layout(location = 0) in vec4 aRect;
layout(location = 1) in float aGate;
layout(location = 2) in vec4 aFill;
layout(location = 3) in vec4 aStroke;
layout(location = 4) in vec4 aStyle;
uniform float uFillA;
uniform float uStrokeA;
uniform float uStrokeW;
uniform vec2 uMin;
uniform float uGatePx;
uniform int uSnap;
uniform int uSolid;
uniform float uMaxH;
uniform float uFoot;
out vec2 vLocal;
flat out vec2 vHalf;
flat out vec4 vFill;
flat out vec4 vStroke;
flat out vec3 vStyle;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p0 = toScreen(aRect.xy);
  vec2 size = aRect.zw * uK;
  vec2 grown = max(size, uMin);
  p0.y -= (grown.y - size.y) * 0.5;
  // A capped bar keeps one edge in place: its foot (uFoot = 1) or its head.
  if (uMaxH > 0.0 && grown.y > uMaxH) {
    p0.y += (grown.y - uMaxH) * uFoot;
    grown.y = uMaxH;
  }
  float pad = (aStyle.w - 128.0) / 8.0;
  p0 -= pad;
  vec2 p1 = p0 + grown + 2.0 * pad;
  if (uSnap == 1) {
    p0 = floor(p0 * uDpr + 0.5) / uDpr;
    p1 = max(floor(p1 * uDpr + 0.5) / uDpr, p0 + 1.0 / uDpr);
  }
  vHalf = (p1 - p0) * 0.5;
  vec2 pos = mix(p0 - 1.0, p1 + 1.0, corner);
  vLocal = pos - (p0 + vHalf);
  float width = uStrokeW > 0.0 ? uStrokeW : aStyle.x / 16.0;
  float dim = dimmed();
  // A backdrop stays opaque: what passes behind it must not show through when the rest eases back.
  vFill = vec4(aFill.rgb, aFill.a * uFillA * (uSolid == 1 ? 1.0 : dim));
  vStroke = vec4(aStroke.rgb, aStroke.a * uStrokeA * dim);
  vStyle = vec3(width, aStyle.y > 0.0 ? 1.0 : 0.0, aStyle.z);
  bool hidden = aRect.z * uK < 0.0 || aGate * uK < uGatePx;
  if (uLit > 0) {
    vec3 color;
    float a = litAmount(color);
    hidden = hidden || a < 0.002;
    vFill = uLit == 2 ? vec4(color, a * uFillA) : vec4(0.0);
    vStroke = uLit == 1 ? vec4(color, a * uStrokeA) : vec4(0.0);
    vStyle = vec3(uStrokeW, 0.0, 0.0);
  }
  gl_Position = hidden ? vec4(2.0, 2.0, 2.0, 1.0) : clipPos(pos);
}`;

export const RECT_FS = `#version 300 es
precision highp float;
uniform float uDpr;
uniform float uRadius;
in vec2 vLocal;
flat in vec2 vHalf;
flat in vec4 vFill;
flat in vec4 vStroke;
flat in vec3 vStyle;
out vec4 o;
void main() {
  float r = min(uRadius, min(vHalf.x, vHalf.y));
  vec2 q = abs(vLocal) - vHalf + r;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float cover = clamp(0.5 - d * uDpr, 0.0, 1.0);
  if (cover <= 0.0) discard;
  vec4 fill = vec4(vFill.rgb * vFill.a, vFill.a);
  if (vStyle.z > 0.5) {
    float side = clamp(min(vHalf.x, vHalf.y) * 0.64, 2.0, 6.0);
    if ((vHalf.x - vLocal.x) + (vLocal.y + vHalf.y) > side) discard;
  }
  float ring = vStyle.x > 0.0 ? clamp(0.5 + (d + vStyle.x) * uDpr, 0.0, 1.0) : 0.0;
  if (vStyle.y > 0.5) {
    bool upright = abs(vLocal.x) > vHalf.x - vStyle.x - 0.5;
    float along = upright ? vLocal.y + vHalf.y : vLocal.x + vHalf.x;
    if (mod(along, 7.0) > 4.0) ring = 0.0;
  }
  vec4 stroke = vec4(vStroke.rgb * vStroke.a, vStroke.a) * ring;
  o = (stroke + fill * (1.0 - stroke.a)) * cover;
}`;

export const CURVE_VS = `${HEAD}${LIT}
layout(location = 0) in vec4 aA;
layout(location = 1) in vec4 aB;
layout(location = 2) in float aWidth;
layout(location = 3) in vec4 aClip;
layout(location = 4) in vec4 aColor;
layout(location = 6) in vec4 aStyle;
layout(location = 7) in float aTone;
uniform int uSegs;
uniform float uAlpha;
uniform float uWidthMul;
uniform float uLitWidth;
uniform int uClip;
uniform float uQuiet;
out float vT;
flat out float vQuiet;
flat out float vFrom;
out float vOff;
out float vLen;
out vec2 vPos;
out float vHalf;
flat out vec4 vColor;
flat out float vDash;
flat out vec4 vClip;
// An S-curve that leaves and arrives upright turns tightly near its ends when it is wide: samples
// even in t would show corners there, so they are spread by the angle turned (r = width / height),
// with a little of a cubic spread so the flat middle is not one long segment.
float bendT(float s, float r) {
  float h = s < 0.5 ? 2.0 * s : 2.0 - 2.0 * s;
  float w = tan(h * atan(2.0 * r)) / (4.0 * r);
  float t = 0.5 - 0.5 * sqrt(max(0.0, 1.0 - 4.0 * w / (1.0 + 2.0 * w)));
  t = mix(t, 0.5 * h * h * h, 0.25);
  return s < 0.5 ? t : 1.0 - t;
}
void main() {
  float t = float(gl_VertexID >> 1) / float(uSegs);
  bool upright = abs(aA.z - aA.x) < 0.01 && abs(aB.z - aB.x) < 0.01;
  float bend = abs(aB.z - aA.x) / max(abs(aB.w - aA.y), 1.0);
  if (upright && bend > 0.5) t = bendT(t, bend);
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec2 p0 = toScreen(aA.xy), p1 = toScreen(aA.zw), p2 = toScreen(aB.xy), p3 = toScreen(aB.zw);
  float u = 1.0 - t;
  vec2 p = u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3;
  vec2 d = 3.0 * u * u * (p1 - p0) + 6.0 * u * t * (p2 - p1) + 3.0 * t * t * (p3 - p2);
  if (dot(d, d) < 1e-6) d = p3 - p0;
  vec2 n = normalize(vec2(-d.y, d.x) + vec2(0.0, 1e-9));
  float width = aWidth * uWidthMul * aStyle.x / 32.0;
  // Where long links fade, the lane of a routed link is quiet all along; it takes no other fade.
  float tone = aTone > 0.0 && uQuiet > 0.0 ? aTone : 1.0;
  vec4 color = vec4(aColor.rgb, aColor.a * uAlpha * tone * dimmed());
  bool hidden = false;
  if (uClip == 1) {
    vClip = vec4(toScreen(aClip.xy), toScreen(aClip.zw));
    hidden = aClip.z <= aClip.x;
  } else {
    vClip = vec4(-1e9, -1e9, 1e9, 1e9);
  }
  vDash = aStyle.y > 0.0 ? 1.0 : 0.0;
  if (uLit > 0) {
    vec3 c;
    float a = litAmount(c);
    hidden = a < 0.002;
    color = vec4(c, a * uAlpha);
    width = uLitWidth;
    vDash = 0.0;
  }
  // Lanes stay apart when the view is far out: their lines thin with the step between them, and the
  // climb out of a lane widens again to the link's own stroke.
  if (aTone != 0.0 && uLit == 0) {
    float fine = min(width, ${LANE.toFixed(1)} * uK * 0.6);
    width = aTone > 0.0 ? fine : mix(fine, width, t);
  }
  vT = t;
  // Only a long link fades: a short one is all ends.
  vQuiet = aTone > 0.0 ? 0.0 : uQuiet * clamp((abs(p3.y - p0.y) - 40.0) / 200.0, 0.0, 1.0);
  // The climb out of a lane starts at the lane's strength and ends at full.
  vFrom = aTone < 0.0 && uQuiet > 0.0 ? -aTone : 1.0;
  vHalf = width * 0.5;
  vOff = side * (vHalf + 1.0 / uDpr);
  vLen = t * length(p3 - p0);
  vColor = color;
  vPos = p + n * vOff;
  gl_Position = hidden ? vec4(2.0, 2.0, 2.0, 1.0) : clipPos(vPos);
}`;

export const CURVE_FS = `#version 300 es
precision highp float;
uniform float uDpr;
in float vT;
flat in float vQuiet;
flat in float vFrom;
in float vOff;
in float vLen;
in vec2 vPos;
in float vHalf;
flat in vec4 vColor;
flat in float vDash;
flat in vec4 vClip;
out vec4 o;
void main() {
  if (vPos.x < vClip.x || vPos.y < vClip.y || vPos.x > vClip.z || vPos.y > vClip.w) discard;
  if (vDash > 0.5 && mod(vLen, 7.0) > 4.0) discard;
  float cover = clamp((vHalf - abs(vOff)) * uDpr + 0.5, 0.0, 1.0);
  float quiet = 1.0 - vQuiet * smoothstep(0.0, 1.0, 4.0 * vT * (1.0 - vT));
  float a = vColor.a * cover * quiet * mix(vFrom, 1.0, vT);
  o = vec4(vColor.rgb * a, a);
}`;

export const GLYPH_VS = `${HEAD}
layout(location = 0) in vec4 aRect;
layout(location = 2) in vec4 aBucket;
layout(location = 5) in vec4 aHl;
uniform float uSize;
uniform float uPin;
uniform float uAlpha;
uniform float uFaultA;
out vec2 vUv;
flat out float vAlpha;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 centre = toScreen(aRect.xy + aRect.zw * 0.5);
  float code = floor(aBucket.x * 255.0 + 0.5);
  // Drained and down (4 and 5) show their mark before the other states do.
  float base = code == 4.0 || code == 5.0 ? uFaultA : uAlpha;
  vUv = vec2((code + corner.x) / 9.0, corner.y);
  vAlpha = base * mix(1.0, mix(0.6, 1.0, max(aHl.z, aHl.w)), uPin);
  gl_Position = base < 0.002 ? vec4(2.0, 2.0, 2.0, 1.0) : clipPos(centre + (corner - 0.5) * uSize);
}`;

export const TEXTURE_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
in vec2 vUv;
flat in float vAlpha;
out vec4 o;
void main() { o = texture(uTex, vUv) * vAlpha; }`;

/** A rectangle of the world (grown by `uPadPx` each side) filled with a texture: a node's sketch. */
export const SPRITE_VS = `${HEAD}
uniform vec4 uRect;
uniform float uPadPx;
uniform float uAlpha;
out vec2 vUv;
flat out float vAlpha;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p0 = toScreen(uRect.xy) - uPadPx;
  vec2 size = uRect.zw * uK + 2.0 * uPadPx;
  vUv = corner;
  vAlpha = uAlpha;
  gl_Position = clipPos(p0 + corner * size);
}`;

/** Text from the atlas: anchored in the world, sized and offset in css px. */
export const LABEL_VS = `${HEAD}
layout(location = 0) in vec2 aAnchor;
layout(location = 1) in vec2 aOffset;
layout(location = 2) in vec2 aSize;
layout(location = 3) in vec4 aUv;
layout(location = 4) in float aAlpha;
out vec2 vUv;
flat out float vAlpha;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p0 = toScreen(aAnchor) + aOffset;
  p0 = floor(p0 * uDpr + 0.5) / uDpr;
  vUv = mix(aUv.xy, aUv.zw, corner);
  vAlpha = aAlpha;
  gl_Position = clipPos(p0 + corner * aSize);
}`;
