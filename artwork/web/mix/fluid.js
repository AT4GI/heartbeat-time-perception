// fluid.js — 液体の絵具のように色が混ざる流体シミュレーション（WebGL2、Stable Fluids の簡易版）
// 絵具は「色 × 量」（rgb）と「量」（a）で持つ。新しい絵具は置き換える形で足すので量は 1 を超えない。
// 混ざると色は量で重みをつけた平均になる（光の足し算のように白くならない）。

const VS = `#version 300 es
in vec2 aPos;
uniform vec2 texel;
out vec2 vUv, vL, vR, vT, vB;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vL = vUv - vec2(texel.x, 0.0); vR = vUv + vec2(texel.x, 0.0);
  vT = vUv + vec2(0.0, texel.y); vB = vUv - vec2(0.0, texel.y);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS = {
  splatVel: `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D src; uniform vec2 point; uniform vec2 force; uniform float radius; uniform float aspect;
void main() {
  vec2 p = vUv - point; p.x *= aspect;
  float g = exp(-dot(p, p) / radius);
  o = vec4(texture(src, vUv).xy + force * g, 0.0, 1.0);
}`,
  splatDye: `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D src; uniform vec2 point; uniform vec3 color; uniform float radius; uniform float aspect; uniform float strength;
void main() {
  vec2 p = vUv - point; p.x *= aspect;
  float w = clamp(strength * exp(-dot(p, p) / radius), 0.0, 1.0);
  o = mix(texture(src, vUv), vec4(color, 1.0), w);   // 置き換える形で足す（量は1を超えない）
}`,
  advect: `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D vel; uniform sampler2D src; uniform vec2 velTexel; uniform float dt; uniform float dissipation;
void main() {
  vec2 coord = vUv - dt * texture(vel, vUv).xy * velTexel;
  o = texture(src, coord) / (1.0 + dissipation * dt);
}`,
  divergence: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D vel;
void main() {
  float L = texture(vel, vL).x, R = texture(vel, vR).x, T = texture(vel, vT).y, B = texture(vel, vB).y;
  vec2 C = texture(vel, vUv).xy;
  if (vL.x < 0.0) L = -C.x; if (vR.x > 1.0) R = -C.x; if (vT.y > 1.0) T = -C.y; if (vB.y < 0.0) B = -C.y;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`,
  curl: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D vel;
void main() {
  o = vec4(0.5 * (texture(vel, vR).y - texture(vel, vL).y - texture(vel, vT).x + texture(vel, vB).x), 0.0, 0.0, 1.0);
}`,
  vorticity: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D vel; uniform sampler2D curl; uniform float strength; uniform float dt;
void main() {
  float L = texture(curl, vL).x, R = texture(curl, vR).x, T = texture(curl, vT).x, B = texture(curl, vB).x, C = texture(curl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f = f / (length(f) + 1e-4) * strength * C; f.y *= -1.0;
  o = vec4(texture(vel, vUv).xy + f * dt, 0.0, 1.0);
}`,
  pressure: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D pres; uniform sampler2D div;
void main() {
  float L = texture(pres, vL).x, R = texture(pres, vR).x, T = texture(pres, vT).x, B = texture(pres, vB).x;
  o = vec4((L + R + B + T - texture(div, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`,
  gradient: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D pres; uniform sampler2D vel;
void main() {
  float L = texture(pres, vL).x, R = texture(pres, vR).x, T = texture(pres, vT).x, B = texture(pres, vB).x;
  o = vec4(texture(vel, vUv).xy - vec2(R - L, T - B), 0.0, 1.0);
}`,
  scale: `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D src; uniform float k;
void main() { o = texture(src, vUv) * k; }`,
  display: `#version 300 es
precision highp float;
in vec2 vUv, vL, vR, vT, vB; out vec4 o;
uniform sampler2D dye; uniform vec3 paper; uniform float gloss; uniform float relief; uniform float coverEdge; uniform float depth;
vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toSrgb(vec3 c) { return pow(c, vec3(1.0 / 2.2)); }
void main() {
  vec4 d = texture(dye, vUv);
  float a = clamp(d.a, 0.0, 1.0);
  vec3 col = d.rgb / max(d.a, 1e-4);
  float cover = smoothstep(0.0, coverEdge, a);
  // 液が厚いところほど少し暗く濃く見せる（薄い液は下が透けて明るい）
  vec3 c = mix(toLinear(paper), toLinear(col) * mix(1.0, 1.0 - depth, a), cover);
  // 絵具の厚み（量）から面の傾きを作り、光沢と陰影をつける
  float hL = texture(dye, vL).a, hR = texture(dye, vR).a, hT = texture(dye, vT).a, hB = texture(dye, vB).a;
  vec3 n = normalize(vec3((hL - hR) * relief, (hB - hT) * relief, 1.0));
  vec3 l = normalize(vec3(-0.45, 0.6, 0.9));
  float diff = clamp(dot(n, l), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-l, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 90.0);
  c *= mix(1.0, 1.0 - 0.25 * relief / 6.0 + 0.35 * relief / 6.0 * diff, cover);
  c += gloss * spec * cover;
  float vig = smoothstep(1.25, 0.35, length((vUv - 0.5) * vec2(1.25, 1.0)));
  c *= mix(0.78, 1.0, vig);
  o = vec4(toSrgb(c), 1.0);
}`,
};

export class Fluid {
  // velDissipation：流れの止まりやすさ（小さいほど長く流れ続ける）　curl：細かい渦の強さ
  // dyeDissipation：液が薄れていく速さ　relief：液の厚みの凹凸　coverEdge：この量で下が透けなくなる　depth：厚いところの暗さ
  static THIN = { velDissipation: 0.08, dyeDissipation: 0.03, pressureIters: 24, curl: 10, paper: [0.07, 0.075, 0.085],
                  gloss: 0.12, relief: 1.5, coverEdge: 1.0, depth: 0.3 };
  static THICK = { velDissipation: 0.25, dyeDissipation: 0.004, pressureIters: 24, curl: 3, paper: [0.07, 0.075, 0.085],
                   gloss: 0.22, relief: 6.0, coverEdge: 0.55, depth: 0.0 };
  constructor(canvas, { simRes = 128, dyeRes = 1024 } = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 が使えません');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))
      throw new Error('浮動小数のテクスチャに描画できません');
    this.gl = gl; this.canvas = canvas;
    this.simRes = simRes; this.dyeRes = dyeRes;
    // THIN（既定）＝血液のようなさらさらの液。THICK＝はじめの版（どろどろの絵具）。mix/?thick で戻せる
    this.cfg = { ...Fluid.THIN };

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.vs = this.shader(gl.VERTEX_SHADER, VS);
    this.prog = {};
    for (const [k, src] of Object.entries(FS)) this.prog[k] = this.program(this.shader(gl.FRAGMENT_SHADER, src));
    this.resize();
  }

  shader(type, src) {
    const gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  program(fs) {
    const gl = this.gl, p = gl.createProgram();
    gl.attachShader(p, this.vs); gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }

  target(w, h) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo, w, h, texel: [1 / w, 1 / h] };
  }

  double(w, h) {
    const a = this.target(w, h), b = this.target(w, h);
    return { read: a, write: b, w, h, texel: a.texel, swap() { [this.read, this.write] = [this.write, this.read]; } };
  }

  size(res) {
    const aspect = this.canvas.width / this.canvas.height;
    return aspect >= 1 ? [Math.round(res * aspect), res] : [res, Math.round(res / aspect)];
  }

  resize() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.floor(this.canvas.clientWidth * dpr), h = Math.floor(this.canvas.clientHeight * dpr);
    if (w === this.canvas.width && h === this.canvas.height && this.vel) return;
    this.canvas.width = w; this.canvas.height = h;
    const [sw, sh] = this.size(this.simRes), [dw, dh] = this.size(this.dyeRes);
    const oldVel = this.vel, oldDye = this.dye;
    this.vel = this.double(sw, sh); this.pres = this.double(sw, sh);
    this.div = this.target(sw, sh); this.curlT = this.target(sw, sh);
    this.dye = this.double(dw, dh);
    // 画面の大きさが変わっても、それまでの絵具と流れを引き継ぐ（引き伸ばして写す）
    if (oldVel) this.run('scale', this.vel.read, { src: oldVel.read, k: 1 });
    if (oldDye) this.run('scale', this.dye.read, { src: oldDye.read, k: 1 });
  }

  run(name, out, uniforms, texel) {
    const gl = this.gl, { p, u } = this.prog[name];
    gl.useProgram(p);
    let unit = 0;
    for (const [k, v] of Object.entries(uniforms)) {
      if (u[k] === undefined) continue;
      if (v && v.tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.tex); gl.uniform1i(u[k], unit++); }
      else if (typeof v === 'number') gl.uniform1f(u[k], v);
      else if (v.length === 2) gl.uniform2fv(u[k], v);
      else if (v.length === 3) gl.uniform3fv(u[k], v);
    }
    if (u.texel) gl.uniform2fv(u.texel, texel || (out ? out.texel : [1 / this.canvas.width, 1 / this.canvas.height]));
    if (out) { gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo); gl.viewport(0, 0, out.w, out.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); }
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // 絵具と流れをすべて消す
  clear() {
    this.dye = this.double(this.dye.w, this.dye.h);
    this.vel = this.double(this.vel.w, this.vel.h);
    this.pres = this.double(this.pres.w, this.pres.h);
  }

  aspect() { return this.canvas.width / this.canvas.height; }

  // x, y は 0〜1（左下が原点）。force は 1 秒あたりのセル数のおおよその単位
  push(x, y, fx, fy, radius = 0.012) {
    this.run('splatVel', this.vel.write, { src: this.vel.read, point: [x, y], force: [fx, fy], radius, aspect: this.aspect() });
    this.vel.swap();
  }

  paint(x, y, rgb, strength = 0.6, radius = 0.006) {
    this.run('splatDye', this.dye.write, { src: this.dye.read, point: [x, y], color: rgb, radius, aspect: this.aspect(), strength });
    this.dye.swap();
  }

  step(dt) {
    const c = this.cfg, v = this.vel;
    this.run('curl', this.curlT, { vel: v.read });
    this.run('vorticity', v.write, { vel: v.read, curl: this.curlT, strength: c.curl, dt }); v.swap();
    this.run('divergence', this.div, { vel: v.read });
    this.run('scale', this.pres.write, { src: this.pres.read, k: 0.8 }); this.pres.swap();
    for (let i = 0; i < c.pressureIters; i++) {
      this.run('pressure', this.pres.write, { pres: this.pres.read, div: this.div }); this.pres.swap();
    }
    this.run('gradient', v.write, { pres: this.pres.read, vel: v.read }); v.swap();
    this.run('advect', v.write, { vel: v.read, src: v.read, velTexel: v.texel, dt, dissipation: c.velDissipation }, v.texel); v.swap();
    this.run('advect', this.dye.write, { vel: v.read, src: this.dye.read, velTexel: v.texel, dt, dissipation: c.dyeDissipation }, this.dye.texel);
    this.dye.swap();
  }

  // 動作確認用：テクスチャの最大値・合計（a）を返す
  stats(which = 'dye') {
    const gl = this.gl, t = (which === 'dye' ? this.dye : this.vel).read;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    const a = new Float32Array(t.w * t.h * 4);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, a);
    let max = 0, sum = 0, covered = 0;
    for (let i = 0; i < a.length; i += 4) {
      const v = which === 'dye' ? a[i + 3] : Math.hypot(a[i], a[i + 1]);
      max = Math.max(max, v); sum += v; if (v > 0.2) covered++;
    }
    return { max: +max.toFixed(3), mean: +(sum / (t.w * t.h)).toFixed(4), covered: +(covered / (t.w * t.h)).toFixed(3), size: [t.w, t.h] };
  }

  render() {
    const c = this.cfg;
    this.run('display', null, { dye: this.dye.read, paper: c.paper, gloss: c.gloss, relief: c.relief, coverEdge: c.coverEdge, depth: c.depth }, this.dye.texel);
  }
}
