// The thin layer over WebGL2: programs with cached uniform locations, and instanced batches whose
// static, dynamic and lit buffers are separate so each is uploaded only when it changes.

import { CURVE_FLOATS, RECT_FLOATS, type Layer } from "@/lib/gl/geometry";
import { HL_BYTES } from "@/lib/gl/highlight";
import { CURVE_BYTES, RECT_BYTES } from "@/lib/gl/paint";

export class Program {
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  readonly handle: WebGLProgram;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
  ) {
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`program: ${gl.getProgramInfoLog(program)}`);
    this.handle = program;
  }

  at(name: string): WebGLUniformLocation | null {
    let loc = this.locations.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(this.handle, name);
      this.locations.set(name, loc);
    }
    return loc;
  }
}

export interface Batch {
  n: number;
  layer: Layer;
  vao: WebGLVertexArrayObject;
  dynamic: WebGLBuffer;
  lit: WebGLBuffer;
  buffers: WebGLBuffer[];
}

interface Attribute {
  at: number;
  size: number;
  type: number;
  normalized: boolean;
  stride: number;
  offset: number;
}

function attach(gl: WebGL2RenderingContext, buffer: WebGLBuffer, attributes: Attribute[]): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const a of attributes) {
    gl.enableVertexAttribArray(a.at);
    gl.vertexAttribPointer(a.at, a.size, a.type, a.normalized, a.stride, a.offset);
    gl.vertexAttribDivisor(a.at, 1);
  }
}

export function makeBatch(
  gl: WebGL2RenderingContext,
  layer: Layer,
  shape: "rect" | "curve",
): Batch {
  const vao = gl.createVertexArray()!;
  const stat = gl.createBuffer()!;
  const dynamic = gl.createBuffer()!;
  const lit = gl.createBuffer()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, stat);
  gl.bufferData(gl.ARRAY_BUFFER, layer.data, gl.STATIC_DRAW);
  const f = (at: number, size: number, stride: number, offset: number): Attribute => ({
    at,
    size,
    type: gl.FLOAT,
    normalized: false,
    stride: stride * 4,
    offset: offset * 4,
  });
  const b = (at: number, stride: number, offset: number, normalized = true): Attribute => ({
    at,
    size: 4,
    type: gl.UNSIGNED_BYTE,
    normalized,
    stride,
    offset,
  });
  if (shape === "rect") {
    attach(gl, stat, [f(0, 4, RECT_FLOATS, 0), f(1, 1, RECT_FLOATS, 4)]);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynamic);
    gl.bufferData(gl.ARRAY_BUFFER, layer.n * RECT_BYTES, gl.DYNAMIC_DRAW);
    attach(gl, dynamic, [b(2, RECT_BYTES, 0), b(3, RECT_BYTES, 4), b(4, RECT_BYTES, 8, false)]);
  } else {
    attach(gl, stat, [
      f(0, 4, CURVE_FLOATS, 0),
      f(1, 4, CURVE_FLOATS, 4),
      f(2, 1, CURVE_FLOATS, 8),
      f(3, 4, CURVE_FLOATS, 9),
      f(7, 1, CURVE_FLOATS, 13),
    ]);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynamic);
    gl.bufferData(gl.ARRAY_BUFFER, layer.n * CURVE_BYTES, gl.DYNAMIC_DRAW);
    attach(gl, dynamic, [b(4, CURVE_BYTES, 0), b(6, CURVE_BYTES, 4, false)]);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, lit);
  gl.bufferData(gl.ARRAY_BUFFER, layer.n * HL_BYTES, gl.DYNAMIC_DRAW);
  attach(gl, lit, [b(5, HL_BYTES, 0)]);
  gl.bindVertexArray(null);
  return { n: layer.n, layer, vao, dynamic, lit, buffers: [stat, dynamic, lit] };
}

export function fill(gl: WebGL2RenderingContext, buffer: WebGLBuffer, bytes: Uint8Array): void {
  if (bytes.length === 0) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, bytes);
}

export function freeBatch(gl: WebGL2RenderingContext, batch: Batch): void {
  gl.deleteVertexArray(batch.vao);
  for (const buffer of batch.buffers) gl.deleteBuffer(buffer);
}

/** A texture of a canvas, premultiplied, linearly filtered. */
export function textureOf(gl: WebGL2RenderingContext, source: TexImageSource): WebGLTexture {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  clampLinear(gl);
  return texture;
}

export function clampLinear(gl: WebGL2RenderingContext): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
