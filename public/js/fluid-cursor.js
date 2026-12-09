/*
Adapted from PavelDoGreat/WebGL-Fluid-Simulation
https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
https://github.com/PavelDoGreat/WebGL-Fluid-Simulation/tree/a2d292931f19d9b3b9f564e23e6c32729d2121c3

MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

(() => {
  'use strict';

  const SIM_RESOLUTION = 128, DYE_RESOLUTION = 512;
  const PRESSURE_ITERATIONS = 16, CURL = 31;
  const VELOCITY_DISSIPATION = 1.65, DENSITY_DISSIPATION = 3.9;
  const IDLE_MS = 1900;
  const palette = (document.documentElement.dataset.tracker === 'agy'
    ? ['98cbb5', '79b6aa', '66958b', 'dfb684']
    : document.documentElement.dataset.tracker === 'claude' ? ['cc866b', 'd9ac87', 'b98279', 'dba58d']
    : ['aa92cf', '8796d7', '7fb9d0', 'c399c8'])
    .map(hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));

  function createFluid(gl, webgl2) {
    const halfFloat = webgl2 ? gl.getExtension('EXT_color_buffer_float') : gl.getExtension('OES_texture_half_float');
    if (!halfFloat) throw new Error('Half-float textures unavailable');
    if (!webgl2) gl.getExtension('EXT_color_buffer_half_float');
    const halfFloatTexType = webgl2 ? gl.HALF_FLOAT : halfFloat.HALF_FLOAT_OES;
    const linear = webgl2 || Boolean(gl.getExtension('OES_texture_half_float_linear'));
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    gl.clearColor(0, 0, 0, 0);

    function makeTarget(width, height, [internalFormat, format], sampling) {
      const texture = gl.createTexture();
      if (!texture) throw new Error('Fluid texture unavailable');
      const framebuffer = gl.createFramebuffer();
      if (!framebuffer) {
        gl.deleteTexture(texture);
        throw new Error('Fluid framebuffer unavailable');
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, sampling);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, sampling);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, halfFloatTexType, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, framebuffer, width, height };
    }

    function deleteTarget({ texture, framebuffer }) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    }

    function renderable(format) {
      const target = makeTarget(4, 4, format, gl.NEAREST);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      deleteTarget(target);
      return complete;
    }

    const rgba = [webgl2 ? gl.RGBA16F : gl.RGBA, gl.RGBA];
    if (!renderable(rgba)) throw new Error('Half-float framebuffer unavailable');
    const rg = [gl.RG16F, gl.RG], red = [gl.R16F, gl.RED];
    const velocityFormat = webgl2 && renderable(rg) ? rg : rgba;
    const scalarFormat = webgl2 && renderable(red) ? red : velocityFormat;

    const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision ? 'highp' : 'mediump';
    const header = `precision ${precision} float;
      varying vec2 vUv, vL, vR, vT, vB;`;
    const vertex = compile(gl.VERTEX_SHADER, `${header}
      attribute vec2 aPosition;
      uniform vec2 texelSize;
      void main () {
        vUv = aPosition * 0.5 + 0.5;
        vL = vUv - vec2(texelSize.x, 0.0);
        vR = vUv + vec2(texelSize.x, 0.0);
        vT = vUv + vec2(0.0, texelSize.y);
        vB = vUv - vec2(0.0, texelSize.y);
        gl_Position = vec4(aPosition, 0.0, 1.0);
      }`);
    const programs = [];

    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }

    function program(source) {
      const fragment = compile(gl.FRAGMENT_SHADER, `${header}
        precision ${precision} sampler2D;
        ${source}`);
      const handle = gl.createProgram();
      gl.attachShader(handle, vertex);
      gl.attachShader(handle, fragment);
      gl.bindAttribLocation(handle, 0, 'aPosition');
      gl.linkProgram(handle);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(handle));
      programs.push(handle);
      const uniforms = {};
      const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const { name } = gl.getActiveUniform(handle, i);
        uniforms[name] = gl.getUniformLocation(handle, name);
      }
      return { handle, uniforms };
    }

    const sampleField = linear ? `
      vec4 field (sampler2D tex, vec2 uv, vec2 size) { return texture2D(tex, uv); }` : `
      vec4 field (sampler2D tex, vec2 uv, vec2 size) {
        vec2 st = uv / size - 0.5;
        vec2 cell = floor(st) + 0.5;
        vec2 f = fract(st);
        vec4 a = texture2D(tex, cell * size);
        vec4 b = texture2D(tex, (cell + vec2(1.0, 0.0)) * size);
        vec4 c = texture2D(tex, (cell + vec2(0.0, 1.0)) * size);
        vec4 d = texture2D(tex, (cell + vec2(1.0, 1.0)) * size);
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }`;

    const splatProgram = program(`
      uniform sampler2D uTarget;
      uniform vec2 point;
      uniform float aspect, radius;
      uniform vec4 amount;
      void main () {
        vec2 p = vUv - point;
        p.x *= aspect;
        gl_FragColor = texture2D(uTarget, vUv) + exp(-dot(p, p) / radius) * amount;
      }`);
    const advection = program(`
      uniform sampler2D uVelocity, uSource;
      uniform vec2 texelSize, sourceTexel;
      uniform float dt, dissipation;
      ${sampleField}
      void main () {
        vec2 coord = vUv - dt * field(uVelocity, vUv, texelSize).xy * texelSize;
        gl_FragColor = field(uSource, coord, sourceTexel) / (1.0 + dissipation * dt);
      }`);
    const curlPass = program(`
      uniform sampler2D uVelocity;
      void main () {
        float l = texture2D(uVelocity, vL).y;
        float r = texture2D(uVelocity, vR).y;
        float t = texture2D(uVelocity, vT).x;
        float b = texture2D(uVelocity, vB).x;
        gl_FragColor = vec4(0.5 * (r - l - t + b), 0.0, 0.0, 1.0);
      }`);
    const vorticity = program(`
      uniform sampler2D uVelocity, uCurl;
      uniform float curl, dt;
      void main () {
        float l = texture2D(uCurl, vL).x;
        float r = texture2D(uCurl, vR).x;
        float t = texture2D(uCurl, vT).x;
        float b = texture2D(uCurl, vB).x;
        float center = texture2D(uCurl, vUv).x;
        vec2 force = 0.5 * vec2(abs(t) - abs(b), abs(l) - abs(r));
        force *= curl * center / (length(force) + 0.0001);
        vec2 velocity = texture2D(uVelocity, vUv).xy + force * dt;
        gl_FragColor = vec4(clamp(velocity, -1000.0, 1000.0), 0.0, 1.0);
      }`);
    const divergencePass = program(`
      uniform sampler2D uVelocity;
      void main () {
        vec2 center = texture2D(uVelocity, vUv).xy;
        float l = vL.x < 0.0 ? -center.x : texture2D(uVelocity, vL).x;
        float r = vR.x > 1.0 ? -center.x : texture2D(uVelocity, vR).x;
        float t = vT.y > 1.0 ? -center.y : texture2D(uVelocity, vT).y;
        float b = vB.y < 0.0 ? -center.y : texture2D(uVelocity, vB).y;
        gl_FragColor = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
      }`);
    const pressureDecay = program(`
      uniform sampler2D uPressure;
      void main () { gl_FragColor = 0.8 * texture2D(uPressure, vUv); }`);
    const pressurePass = program(`
      uniform sampler2D uPressure, uDivergence;
      void main () {
        float l = texture2D(uPressure, vL).x;
        float r = texture2D(uPressure, vR).x;
        float t = texture2D(uPressure, vT).x;
        float b = texture2D(uPressure, vB).x;
        float div = texture2D(uDivergence, vUv).x;
        gl_FragColor = vec4(0.25 * (l + r + t + b - div), 0.0, 0.0, 1.0);
      }`);
    const gradientSubtract = program(`
      uniform sampler2D uPressure, uVelocity;
      void main () {
        float l = texture2D(uPressure, vL).x;
        float r = texture2D(uPressure, vR).x;
        float t = texture2D(uPressure, vT).x;
        float b = texture2D(uPressure, vB).x;
        vec2 velocity = texture2D(uVelocity, vUv).xy - vec2(r - l, t - b);
        gl_FragColor = vec4(velocity, 0.0, 1.0);
      }`);
    const display = program(`
      uniform sampler2D uDye;
      uniform vec2 dyeTexel;
      uniform float fade;
      ${sampleField}
      void main () {
        vec4 dye = field(uDye, vUv, dyeTexel);
        float density = max(dye.a, 0.0);
        vec3 pigment = clamp(dye.rgb / max(density, 0.001), 0.0, 1.0);
        float ink = smoothstep(0.006, 0.72, density);
        float alpha = 0.20 * mix(ink, sqrt(ink), 0.45) * fade;
        gl_FragColor = vec4(pigment * alpha, alpha);
      }`);
    gl.deleteShader(vertex);

    const triangle = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, triangle);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);

    const targets = [];
    let velocity, dye, pressure, curl, divergence, viewWidth, viewHeight;
    const resolution = (shortEdge, aspect) => {
      const ratio = Math.max(aspect, 1 / aspect);
      const long = Math.min(Math.round(shortEdge * ratio), shortEdge * 3, maxTextureSize);
      const short = Math.max(1, Math.round(long / ratio));
      return aspect >= 1 ? [long, short] : [short, long];
    };

    function target(size, format, sampling = gl.NEAREST) {
      const buffer = makeTarget(...size, format, sampling);
      targets.push(buffer);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Fluid framebuffer unavailable');
      gl.clear(gl.COLOR_BUFFER_BIT);
      return buffer;
    }

    function doubleTarget(size, format, sampling) {
      return { read: target(size, format, sampling), write: target(size, format, sampling),
        swap() { [this.read, this.write] = [this.write, this.read]; } };
    }

    function resize(width, height, dpr) {
      const canvas = gl.canvas;
      const pixelWidth = Math.max(1, Math.round(width * dpr)), pixelHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      if (viewWidth === width && viewHeight === height) return;
      viewWidth = width;
      viewHeight = height;
      const simSize = resolution(SIM_RESOLUTION, width / height);
      const dyeSize = resolution(DYE_RESOLUTION, width / height);
      if (dye?.read.width === dyeSize[0] && dye.read.height === dyeSize[1]
        && velocity.read.width === simSize[0] && velocity.read.height === simSize[1]) return;
      targets.splice(0).forEach(deleteTarget);
      velocity = doubleTarget(simSize, velocityFormat, filter);
      dye = doubleTarget(dyeSize, rgba, filter);
      pressure = doubleTarget(simSize, scalarFormat);
      curl = target(simSize, scalarFormat);
      divergence = target(simSize, scalarFormat);
    }

    function use(pass, field) {
      gl.useProgram(pass.handle);
      if (field) gl.uniform2f(pass.uniforms.texelSize, 1 / field.width, 1 / field.height);
      return pass.uniforms;
    }

    function sample(location, { texture }, unit = 0) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(location, unit);
    }

    function draw(target) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
      gl.viewport(0, 0, target?.width ?? gl.drawingBufferWidth, target?.height ?? gl.drawingBufferHeight);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function write(field) {
      draw(field.write);
      field.swap();
    }

    function splat(x, y, dx, dy, radius, strength, color) {
      const u = use(splatProgram);
      gl.uniform2f(u.point, x / viewWidth, 1 - y / viewHeight);
      gl.uniform1f(u.aspect, viewWidth / viewHeight);
      gl.uniform1f(u.radius, (radius / viewHeight) ** 2);
      if (dx || dy) {
        sample(u.uTarget, velocity.read);
        gl.uniform4f(u.amount, dx, -dy, 0, 0);
        write(velocity);
      }
      sample(u.uTarget, dye.read);
      gl.uniform4f(u.amount, color[0] * strength, color[1] * strength, color[2] * strength, strength);
      write(dye);
    }

    function advect(field, dt, dissipation) {
      const u = use(advection, velocity.read);
      sample(u.uVelocity, velocity.read);
      sample(u.uSource, field.read, 1);
      if (!linear) gl.uniform2f(u.sourceTexel, 1 / field.read.width, 1 / field.read.height);
      gl.uniform1f(u.dt, dt);
      gl.uniform1f(u.dissipation, dissipation);
      write(field);
    }

    function step(dt, fade) {
      let u = use(curlPass, velocity.read);
      sample(u.uVelocity, velocity.read);
      draw(curl);

      u = use(vorticity, velocity.read);
      sample(u.uVelocity, velocity.read);
      sample(u.uCurl, curl, 1);
      gl.uniform1f(u.curl, CURL);
      gl.uniform1f(u.dt, dt);
      write(velocity);

      u = use(divergencePass, velocity.read);
      sample(u.uVelocity, velocity.read);
      draw(divergence);

      sample(use(pressureDecay).uPressure, pressure.read);
      write(pressure);
      u = use(pressurePass, pressure.read);
      sample(u.uDivergence, divergence, 1);
      for (let i = 0; i < PRESSURE_ITERATIONS; i++) {
        sample(u.uPressure, pressure.read);
        write(pressure);
      }

      u = use(gradientSubtract, pressure.read);
      sample(u.uPressure, pressure.read);
      sample(u.uVelocity, velocity.read, 1);
      write(velocity);
      advect(velocity, dt, VELOCITY_DISSIPATION);
      advect(dye, dt, DENSITY_DISSIPATION);

      u = use(display);
      sample(u.uDye, dye.read);
      if (!linear) gl.uniform2f(u.dyeTexel, 1 / dye.read.width, 1 / dye.read.height);
      gl.uniform1f(u.fade, fade);
      draw(null);
    }

    function clear() {
      for (const buffer of [velocity?.read, dye?.read, pressure?.read, null]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer?.framebuffer ?? null);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }

    function destroy() {
      targets.forEach(deleteTarget);
      programs.forEach(program => gl.deleteProgram(program));
      gl.deleteBuffer(triangle);
    }

    return { resize, splat, step, clear, destroy };
  }

  const finePointer = matchMedia('(pointer: fine)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const contextOptions = { alpha: true, premultipliedAlpha: true, depth: false, stencil: false,
    antialias: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
  let surface, fluid, attempted = false, frameId = null, previousFrame = null, lastInput = null;
  let pointer, nextPointer, pendingClick, hue = 0;

  function colorAt(phase) {
    const index = Math.floor(phase), fraction = phase - index;
    const blend = fraction * fraction * (3 - 2 * fraction);
    const next = palette[(index + 1) % palette.length];
    return palette[index % palette.length].map((channel, i) => channel + (next[i] - channel) * blend);
  }

  function hover(point) {
    const from = pointer || point;
    const dx = point.x - from.x, dy = point.y - from.y;
    const distance = Math.hypot(dx, dy);
    const time = Math.max(8, Math.min(48, point.time - from.time));
    const speed = Math.min(3, distance / time);
    const count = Math.max(1, Math.min(10, Math.ceil(distance / 19)));
    const radius = 10 + 3 * speed;
    const strength = pointer ? (0.22 + 0.09 * speed) * Math.min(1, distance / count / 7) : 0.18;
    const force = distance ? 76 * speed / distance : 0;
    for (let i = 1; i <= count && strength; i++) {
      const t = i / count;
      fluid.splat(from.x + dx * t, from.y + dy * t, dx * force, dy * force,
        radius, strength, colorAt(hue + distance * t / 145));
    }
    hue = (hue + distance / 145) % palette.length;
    pointer = point;
  }

  function burst({ x, y }) {
    for (let i = 0; i < 4; i++) {
      const angle = i * Math.PI / 2 + hue;
      const offset = i % 2 ? 7 : 11, force = i % 2 ? 68 : 94;
      fluid.splat(x + Math.cos(angle) * offset, y + Math.sin(angle) * offset,
        Math.cos(angle + 0.48) * force, Math.sin(angle + 0.48) * force, 14, 0.38, colorAt(hue + i * 0.24));
    }
    hue = (hue + 0.7) % palette.length;
  }

  function stopFrame() {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = previousFrame = null;
  }

  function sleep() {
    stopFrame();
    lastInput = pointer = nextPointer = pendingClick = null;
    fluid?.clear();
  }

  function resizeSurface() {
    const { clientWidth, clientHeight } = surface.canvas;
    fluid.resize(Math.max(1, clientWidth), Math.max(1, clientHeight), Math.min(window.devicePixelRatio || 1, 2));
  }

  function frame(now) {
    frameId = null;
    if (!fluid || document.hidden || surface.gl.isContextLost()) return;
    const idle = now - lastInput;
    if (idle >= IDLE_MS) { sleep(); return; }
    const dt = previousFrame === null ? 1 / 60 : Math.min(1 / 30, (now - previousFrame) / 1000);
    previousFrame = now;
    try {
      resizeSurface();
      if (nextPointer) hover(nextPointer);
      if (pendingClick) burst(pendingClick);
      nextPointer = pendingClick = null;
      fluid.step(dt, Math.min(1, (IDLE_MS - idle) / 750));
      schedule();
    } catch {
      if (surface.gl.isContextLost()) contextLost();
      else release();
    }
  }

  function schedule() {
    if (frameId === null) frameId = requestAnimationFrame(frame);
  }

  function release() {
    stopFrame();
    lastInput = pointer = nextPointer = pendingClick = null;
    if (!surface) return;
    const { canvas, gl } = surface;
    canvas.removeEventListener('webglcontextlost', contextLost);
    canvas.removeEventListener('webglcontextrestored', contextRestored);
    if (!gl.isContextLost()) {
      fluid?.destroy();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    canvas.remove();
    surface = fluid = null;
  }

  function contextLost(event) {
    event?.preventDefault();
    stopFrame();
    lastInput = pointer = nextPointer = pendingClick = fluid = null;
    surface.canvas.hidden = true;
  }

  function contextRestored() {
    try {
      surface.canvas.hidden = false;
      fluid = createFluid(surface.gl, surface.webgl2);
      resizeSurface();
    } catch {
      if (surface.gl.isContextLost()) contextLost();
      else release();
    }
  }

  function syncPreferences() {
    if (!finePointer.matches || reducedMotion.matches) {
      release();
      attempted = false;
      return;
    }
    if (attempted || document.hidden) return;
    attempted = true;
    for (const type of ['webgl2', 'webgl']) {
      const canvas = document.createElement('canvas');
      try {
        const gl = canvas.getContext(type, contextOptions);
        if (!gl) continue;
        surface = { canvas, gl, webgl2: type === 'webgl2' };
        canvas.className = 'fluid-cursor';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.addEventListener('webglcontextlost', contextLost);
        canvas.addEventListener('webglcontextrestored', contextRestored);
        document.body.prepend(canvas);
        fluid = createFluid(gl, surface.webgl2);
        resizeSurface();
        return;
      } catch {
        if (surface?.gl.isContextLost()) {
          contextLost();
          return;
        }
        release();
      }
    }
  }

  function track(event) {
    if (!fluid || document.hidden || event.pointerType === 'touch') return;
    const point = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    if (event.type === 'pointerdown') pendingClick = point;
    else nextPointer = point;
    lastInput = performance.now();
    schedule();
  }

  const passive = { capture: true, passive: true };
  window.addEventListener('pointermove', track, passive);
  window.addEventListener('pointerdown', track, passive);
  window.addEventListener('pointerout', event => {
    if (!event.relatedTarget) pointer = nextPointer = null;
  }, passive);
  document.addEventListener('visibilitychange', () => {
    stopFrame();
    pointer = nextPointer = pendingClick = null;
    if (document.hidden) return;
    syncPreferences();
    if (lastInput === null || !fluid) return;
    if (performance.now() - lastInput >= IDLE_MS) sleep();
    else schedule();
  });
  for (const query of [finePointer, reducedMotion]) {
    if (query.addEventListener) query.addEventListener('change', syncPreferences);
    else query.addListener(syncPreferences);
  }
  syncPreferences();
})();
