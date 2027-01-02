// One persistent full-screen triangle per surface. The browser composites
// the small ambience canvas at CSS size, including its existing overscan.
const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0., 1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D previousImage, nextImage;
uniform float progress, opacity;
uniform vec2 crop;
out vec4 color;
void main() {
  vec2 p = (uv - .5) * crop + .5;
  color = mix(texture(previousImage,p), texture(nextImage,p),progress) * opacity;
}`;

const artwork = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D previousImage, nextImage;
uniform vec2 crop;
uniform vec4 geometry;
uniform float progress, opacity;
out vec4 color;
void main() {
  vec2 p = (uv - .5) * geometry.xy - vec2(progress, 0.);
  float halfSide = geometry.z * .5;
  vec2 q = abs(p) - halfSide + geometry.w;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - geometry.w;
  float edge = max(fwidth(d), .001);
  float coverage = clamp(.5 - d / edge, 0., 1.);
  float shadow = texture(previousImage, p / (geometry.z + 224.) + .5).a;
  vec4 image = texture(nextImage, p / geometry.z * crop + .5);
  color = mix(vec4(0., 0., 0., shadow), image, coverage) * opacity;
}`;

export function surface(size, fallback, restore, cover = false) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, stencil: false, powerPreference: 'low-power'
  });
  if (!gl) return;
  canvas.width = canvas.height = size;
  const textures = new Map();
  let program, progress, opacity, crop, geometry, ready;

  function setup() {
    program = gl.createProgram();
    function attach(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER, vertex);
    attach(gl.FRAGMENT_SHADER, cover ? artwork : fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'nextImage'), 1);
    progress = gl.getUniformLocation(program, 'progress');
    opacity = gl.getUniformLocation(program, 'opacity');
    crop = gl.getUniformLocation(program, 'crop');
    geometry = gl.getUniformLocation(program, 'geometry');
    gl.viewport(0, 0, canvas.width, canvas.height);
    return ready = true;
  }
  if (!setup()) return;
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    ready = false;
    textures.clear();
    shadow = undefined;
    fallback();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (setup()) restore();
  });

  let shadow;
  function resize(width, height, side, radius) {
    if (!ready) return;
    // Cap the drawing buffer at two megapixels, including swipe margins.
    const ratio = Math.min(devicePixelRatio, Math.sqrt(2e6 / (width * height)));
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform4f(geometry, width, height, side, radius);
    // Rasterize the existing CSS shadow once per geometry change.
    const mask = document.createElement('canvas');
    mask.width = mask.height = Math.ceil(side + 224);
    const ctx = mask.getContext('2d');
    ctx.shadowColor = '#0005';
    ctx.shadowBlur = 55;
    ctx.shadowOffsetY = 22;
    ctx.beginPath();
    ctx.roundRect(112, 112, side, side, radius);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill();
    if (shadow) gl.deleteTexture(shadow.texture);
    shadow = upload(null, mask);
    return shadow;
  }

  function upload(key, image, pinned) {
    if (!ready) return;
    const hit = textures.get(key);
    if (hit) {
      textures.delete(key);
      textures.set(key, hit);
      return hit;
    }
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height || Math.max(width,height) > 1536) return;
    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } catch {
      gl.deleteTexture(texture);
      return;
    }
    const entry = {texture, x: Math.min(1,height/width), y: Math.min(1,width/height)};
    if (key === null) return entry;
    textures.set(key, entry);
    if (textures.size > 3) {
      for (const [id, old] of textures) {
        if (old === pinned) continue;
        gl.deleteTexture(old.texture);
        textures.delete(id);
        break;
      }
    }
    return entry;
  }

  function draw(next, previous = next, amount = 1, alpha = 1) {
    if (!ready || document.hidden || !next) return false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, previous.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, next.texture);
    gl.uniform2f(crop, next.x, next.y);
    gl.uniform1f(progress, amount);
    gl.uniform1f(opacity, alpha);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }
  return {canvas, upload, draw, resize, has: key => textures.has(key)};
}
