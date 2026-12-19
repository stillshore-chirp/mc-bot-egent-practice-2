export const perspective = String.raw`
function blockScene(parts) {
  const cells = new Map(),
    blocks = [],
    meshes = new Map();
  const key = (x, y, z) => (x & 63) * 4096 + (y & 63) * 64 + (z & 63);
  const at = (x, y, z) => {
    const b = cells.get(key(Math.floor(x), Math.floor(y), Math.floor(z)));
    return b &&
      b.x === Math.floor(x) &&
      b.y === Math.floor(y) &&
      b.z === Math.floor(z)
      ? b
      : null;
  };
  for (const slab of parts) {
    const bytes = atob(slab.data);
    for (let n = 0; n < bytes.length; n += 2) {
      const name =
        slab.palette[bytes.charCodeAt(n) + 256 * bytes.charCodeAt(n + 1)];
      if (!name || name === "air") continue;
      const i = n / 2,
        x = slab.x + ((i >> 3) & 7),
        y = slab.y + (i >> 6),
        z = slab.z + (i & 7);
      const block = { x, y, z, name };
      cells.set(key(x, y, z), block);
      blocks.push(block);
    }
  }
  function mesh(cut) {
    if (meshes.has(cut)) return meshes.get(cut);
    const output = [];
    for (const b of blocks) {
      const { x, y, z, name } = b;
      if (y > cut) continue;
      const color = shade(name, x, y, z);
      for (const [nx, ny, nz, light] of normals) {
        const near = at(x + nx, y + ny, z + nz);
        if (
          near &&
          near.y <= cut &&
          !(near.name === "water" && name !== "water")
        )
          continue;
        const side = ny === 0 && name === "grass_block" ? 0x947251 : color;
        face(
          output,
          x + 0.5,
          y + 0.5,
          z + 0.5,
          0.5,
          0.5,
          0.5,
          nx,
          ny,
          nz,
          side,
          light,
          0,
        );
      }
    }
    if (meshes.size >= 4) meshes.delete(meshes.keys().next().value);
    const buffer = new Float32Array(output);
    meshes.set(cut, buffer);
    return buffer;
  }
  return {
    mesh,
    at,
    coverage: parts.length,
    features: blocks.filter((b) =>
      /chest|_ore$|barrel|furnace|table|magma|lava|cactus|fire$/.test(b.name),
    ),
  };
}
const normals = [
  [0, 1, 0, 1],
  [0, -1, 0, 0.5],
  [1, 0, 0, 0.84],
  [-1, 0, 0, 0.68],
  [0, 0, 1, 0.76],
  [0, 0, -1, 0.9],
];
function shade(name, x, y, z) {
  if (/leaves|moss/.test(name))
    return [0x41775a, 0x478060, 0x507f53][Math.abs(x * 7 + z * 3 + y) % 3];
  if (/grass/.test(name))
    return [0x81b763, 0x84b864, 0x7fb461, 0x85b667][
      Math.abs(x * 13 + z * 7 + x * z) % 4
    ];
  if (/water/.test(name)) return 0x4194bc;
  if (/lava|fire/.test(name)) return 0xff782d;
  if (/chest/.test(name)) return 0xf9b553;
  if (/log/.test(name)) return 0x896443;
  if (/planks/.test(name)) return 0xd1a875;
  if (/_ore/.test(name)) return 0x72d9d1;
  return parseInt(tint(name, y).slice(1), 16);
}
function face(out, x, y, z, w, h, d, nx, ny, nz, color, light, angle) {
  const a = Math.cos(angle),
    b = Math.sin(angle);
  const r = ((color >> 16) * light) / 255,
    g = (((color >> 8) & 255) * light) / 255,
    blue = ((color & 255) * light) / 255;
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, -1],
    [1, 1],
    [-1, 1],
  ]) {
    const dx = w * (nx || u),
      dy = h * (ny || v),
      dz = d * (nz || (nx ? u : v));
    out.push(
      x + dx * a + dz * b,
      y + dy,
      z + dz * a - dx * b,
      r,
      g,
      blue,
      u,
      v,
    );
  }
}
function figure(view, first, action, step) {
  const out = [];
  function box(x, y, z, w, h, d, color, angle = 0) {
    for (const [nx, ny, nz, l] of normals)
      face(out, x, y, z, w / 2, h / 2, d / 2, nx, ny, nz, color, l, angle);
  }
  const p = view.position,
    yaw = view.yaw;
  if (!first) {
    const part = (x, y, z, w, h, d, c) =>
      box(
        p.x + x * Math.cos(yaw) + z * Math.sin(yaw),
        p.y + y,
        p.z + z * Math.cos(yaw) - x * Math.sin(yaw),
        w,
        h,
        d,
        c,
        yaw,
      );
    const swing = 0.18 * Math.sin(step * 6);
    const working = /dig|place|use|attack|craft/.test(action || "");
    for (const sign of [-1, 1]) {
      part(0.138 * sign, 0.34, sign * swing, 0.255, 0.68, 0.29, 0x254255);
      part(
        0.138 * sign,
        0.09,
        sign * swing - 0.04,
        0.265,
        0.18,
        0.37,
        0x192936,
      );
      part(
        0.37 * sign,
        1,
        working ? -0.25 : -sign * swing,
        0.19,
        0.57,
        0.25,
        0xf0a356,
      );
      part(
        0.37 * sign,
        0.72,
        working ? -0.36 : -sign * swing,
        0.18,
        0.16,
        0.2,
        0xffd09a,
      );
    }
    part(0, 1, 0, 0.55, 0.65, 0.35, view.equipment[3] ? 0xcbd9e0 : 0x19c3af);
    part(0, 0.98, 0.212, 0.42, 0.48, 0.18, 0x814c37);
    part(0, 1.55, 0, 0.53, 0.51, 0.51, 0xf1bc86);
    part(0, 1.73, 0, 0.57, 0.21, 0.56, view.equipment[2] ? 0xe3edf2 : 0x373444);
    part(0, 1.53, 0.23, 0.54, 0.28, 0.1, 0x373444);
    part(0, 1.54, -0.264, 0.42, 0.1, 0.025, 0x214358);
    for (const sign of [-1, 1])
      part(sign * 0.105, 1.54, -0.28, 0.06, 0.055, 0.02, 0x83f5e0);
    if (view.equipment[0]) part(0.39, 0.82, -0.47, 0.12, 0.46, 0.12, 0xf6cc74);
    part(0, 2.15, 0, 0.13, 0.13, 0.13, 0x36f5da);
  }
  for (const e of view.entities) {
    const c = e.hostile ? 0xf46853 : e.name === "item" ? 0xffdb77 : 0xd4c3a3;
    if (e.name === "item") {
      box(e.x, e.y + 0.22, e.z, 0.26, 0.25, 0.25, c);
      continue;
    }
    box(e.x, e.y + 0.53, e.z, 0.52, 0.85, 0.51, c);
    box(
      e.x,
      e.y + 1.17,
      e.z,
      0.55,
      0.48,
      0.55,
      e.hostile ? 0xba4143 : 0xf2e5cb,
    );
    if (e.hostile) box(e.x, e.y + 1.75, e.z, 0.11, 0.3, 0.11, 0xff3434);
  }
  return new Float32Array(out);
}
function cameraPose(cam, v, world, aspect) {
  const p = v.position,
    mode = cam.mode,
    first = mode === "eye",
    free = mode === "orbit",
    high = mode === "high";
  const follow = mode === "back",
    yaw = first ? v.yaw : follow ? v.yaw + cam.turn : cam.turn;
  const pitch = first
    ? v.pitch
    : high
      ? -0.91
      : follow
        ? -0.3 + cam.tilt
        : cam.tilt - 0.42;
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    up = Math.sin(pitch),
    f = Math.cos(pitch);
  const forward = [-s * f, up, -c * f],
    right = [c, 0, -s],
    above = [s * up, f, c * up];
  const target = free
    ? (cam.target ??= [p.x, p.y + 1, p.z])
    : [p.x, p.y + (first ? v.eye || 1.62 : 1.12), p.z];
  let distance = first ? 0 : cam.zoom * (high ? 22 : free ? 10 : 4.8);
  if (follow) {
    for (let t = 0.2; t < distance; t += 0.18) {
      const b = world.at(...target.map((v, i) => v - t * forward[i]));
      if (b && b.name !== "water") {
        distance = Math.max(0, t - 0.25);
        break;
      }
    }
  }
  const eye = target.map((v, i) => v - distance * forward[i]);
  return {
    mode,
    first: first || (follow && distance < 0.7),
    eye,
    right,
    above,
    forward,
    aspect,
    focal: 1.37 / (first ? cam.zoom : 1),
    ortho: high ? 11 * cam.zoom : 0,
    cut: cam.cut === null ? Infinity : Math.floor(p.y) + cam.cut,
  };
}
const vertexSource = [
  "attribute vec3 xyz, color;attribute vec2 uv;",
  "uniform vec3 eye,right,above,forward; uniform float aspect,focal,ortho,range;",
  "varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump float dist;",
  "void main(){vec3 d=xyz-eye;float z=dot(d,forward);vec2 v=vec2(dot(d,right)/aspect,dot(d,above));",
  "float w=ortho>0.?1.:z; vec2 xy=ortho>0.?v/ortho:v*focal;",
  "gl_Position=vec4(xy,ortho>0.?z/55.-1.:1.002*z-.12,w);",
  "dist=length(d);rgb=color;edge=uv;}",
].join("\n");
const fragmentSource = [
  "precision mediump float; varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump float dist;",
  "uniform highp float range,ortho;uniform vec3 sky;",
  "void main(){float t=ortho>0.?0.:smoothstep(range*.54,range,dist);",
  "vec3 c=rgb*(1.-.12*smoothstep(.96,1.,max(abs(edge.x),abs(edge.y))));",
  "gl_FragColor=vec4(mix(c,sky,t),1.);}",
].join("\n");
function gpu(canvas) {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  const ground = gl.createBuffer(),
    actors = gl.createBuffer();
  let last;
  function paint(buffer, data, update) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (update)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        data,
        buffer === ground ? gl.STATIC_DRAW : gl.STREAM_DRAW,
      );
    for (const [name, len, offset] of [
      ["xyz", 3, 0],
      ["color", 3, 12],
      ["uv", 2, 24],
    ]) {
      const pos = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, len, gl.FLOAT, false, 32, offset);
    }
    gl.drawArrays(gl.TRIANGLES, 0, data.length / 8);
  }
  return (terrain, actor, pose, sky, range) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const key of ["eye", "right", "above", "forward"])
      gl.uniform3fv(gl.getUniformLocation(program, key), pose[key]);
    gl.uniform3fv(gl.getUniformLocation(program, "sky"), sky);
    for (const key of ["aspect", "focal", "ortho"])
      gl.uniform1f(gl.getUniformLocation(program, key), pose[key]);
    gl.uniform1f(gl.getUniformLocation(program, "range"), range);
    paint(ground, terrain, terrain !== last);
    last = terrain;
    paint(actors, actor, true);
  };
}
function projectView(pose, x, y, z) {
  const dx = x - pose.eye[0],
    dy = y - pose.eye[1],
    dz = z - pose.eye[2];
  const dot = (v) => dx * v[0] + dy * v[1] + dz * v[2];
  const depth = dot(pose.forward),
    scale = pose.ortho ? 1 / pose.ortho : pose.focal / depth;
  return [
    (dot(pose.right) * scale) / pose.aspect,
    dot(pose.above) * scale,
    depth,
  ];
}
// Software path for browsers without WebGL. Clip faces at the near plane before division.
function software(canvas) {
  const g = canvas.getContext("2d");
  return (terrain, actor, pose, sky, range) => {
    const w = canvas.width,
      h = canvas.height;
    g.fillStyle = "rgb(" + sky.map((c) => Math.round(c * 255)).join(",") + ")";
    g.fillRect(0, 0, w, h);
    const faces = [];
    for (const a of [terrain, actor])
      for (let i = 0; i < a.length; i += 48) {
        const v = [0, 8, 16, 40].map((k) => [
          a[i + k],
          a[i + k + 1],
          a[i + k + 2],
        ]);
        const depth = v.map((p) => projectView(pose, ...p)[2]);
        if (
          Math.max(...depth) < 0.06 ||
          (!pose.ortho && Math.min(...depth) > range)
        )
          continue;
        const poly = [];
        for (let j = 0; j < 4; j++) {
          const k = (j + 1) % 4;
          if (depth[j] >= 0.06) poly.push(v[j]);
          if (depth[k] >= 0.06 !== depth[j] >= 0.06) {
            const t = (0.06 - depth[j]) / (depth[k] - depth[j]);
            poly.push(v[j].map((p, n) => p + (v[k][n] - p) * t));
          }
        }
        const q = poly.map((p) => projectView(pose, ...p));
        if (
          [0, 1].some(
            (k) => q.every((p) => p[k] < -1) || q.every((p) => p[k] > 1),
          )
        )
          continue;
        const color =
          "rgb(" +
          [3, 4, 5].map((k) => Math.floor(255 * a[i + k])).join(",") +
          ")";
        faces.push([depth.reduce((x, y) => x + y), q, color]);
      }
    for (const [, q, color] of faces.sort((a, b) => b[0] - a[0])) {
      g.fillStyle = color;
      g.strokeStyle = color;
      g.beginPath();
      for (const [x, y] of q) g.lineTo(((x + 1) * w) / 2, ((1 - y) * h) / 2);
      g.closePath();
      g.fill();
      g.stroke();
    }
  };
}
function pickBlock(pose, world, x, y, range) {
  const dir = pose.forward.map(
    (f, i) =>
      f +
      (pose.ortho
        ? 0
        : (pose.right[i] * x * pose.aspect + pose.above[i] * y) / pose.focal),
  );
  const eye = pose.eye.map(
    (c, i) =>
      c + pose.ortho * (pose.right[i] * x * pose.aspect + pose.above[i] * y),
  );
  for (let t = 0.06; t < (pose.ortho ? 86 : range); t += 0.045) {
    const cell = world.at(...eye.map((c, i) => c + dir[i] * t));
    if (cell && cell.y <= pose.cut) return cell;
  }
}
`;
