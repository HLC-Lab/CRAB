// The thin layer over WebGL2: programs that are compiled early and checked late, instanced buffers,
// and one-texel-per-thing textures.

import { WIDE } from "@/lib/stage/gl/shaders";

export class Program {
  readonly handle: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private checked = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
  ) {
    this.handle = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(this.handle, shader);
    }
    gl.linkProgram(this.handle);
  }

  /** False while the driver still works on it (where it can say so); throws when it failed. */
  get linked(): boolean {
    return this.checked;
  }

  ready(parallel: KHR_parallel_shader_compile | null): boolean {
    if (this.checked) return true;
    const { gl, handle } = this;
    if (parallel && !gl.getProgramParameter(handle, parallel.COMPLETION_STATUS_KHR)) return false;
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = gl.getAttachedShaders(handle)!.map((s) => gl.getShaderInfoLog(s));
      throw new Error(`shaders: ${gl.getProgramInfoLog(handle)} ${logs.join(" ")}`);
    }
    this.checked = true;
    return true;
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

/** Instances of float records, one attribute per entry of `sizes`, at the attribute's number. */
export class Batch {
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  n = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    sizes: readonly number[],
  ) {
    this.vao = gl.createVertexArray()!;
    this.buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    let offset = 0;
    sizes.forEach((size, at) => {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(at, 1);
      offset += size * 4;
    });
    gl.bindVertexArray(null);
  }

  fill(data: Float32Array, n: number, usage: number = this.gl.STATIC_DRAW): void {
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data, usage);
    this.n = n;
  }

  draw(vertices: number): void {
    if (this.n === 0) return;
    this.gl.bindVertexArray(this.vao);
    this.gl.drawArraysInstanced(this.gl.TRIANGLE_STRIP, 0, vertices, this.n);
  }

  free(): void {
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.buffer);
  }
}

export type TexelKind = "u8" | "u8x2" | "unorm" | "rgba";

/** A texture with one texel per thing, `WIDE` to a row, read by number in a vertex shader. */
export class Texels {
  readonly texture: WebGLTexture;
  private readonly rows: number;
  private readonly staging: Uint8Array;
  private readonly format: number;
  private readonly channels: number;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    kind: TexelKind,
    n: number,
  ) {
    const [internal, format, channels] =
      kind === "u8"
        ? [gl.R8UI, gl.RED_INTEGER, 1]
        : kind === "u8x2"
          ? [gl.RG8UI, gl.RG_INTEGER, 2]
          : kind === "unorm"
            ? [gl.R8, gl.RED, 1]
            : [gl.RGBA8, gl.RGBA, 4];
    this.format = format;
    this.channels = channels;
    this.rows = Math.max(1, Math.ceil(n / WIDE));
    this.staging = new Uint8Array(WIDE * this.rows * channels);
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, WIDE, this.rows);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.set(null);
  }

  /** The things' bytes in order; null clears to zero. */
  set(bytes: Uint8Array | null): void {
    const { gl } = this;
    this.staging.fill(0);
    if (bytes) this.staging.set(bytes.subarray(0, this.staging.length));
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      WIDE,
      this.rows,
      this.format,
      gl.UNSIGNED_BYTE,
      this.staging,
    );
  }

  get size(): number {
    return WIDE * this.rows * this.channels;
  }

  bind(unit: number): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
  }

  free(): void {
    this.gl.deleteTexture(this.texture);
  }
}
