import { materials as pixelMaterials } from "./materials.js";
export const perspective = String.raw`
${pixelMaterials}
const unitCube = [[0, 0, 0, 16, 16, 16]];
function containsPoint(b, x, y, z) {
  return (
    !b.boxes ||
    b.boxes.some(
      ([a, l, c, A, L, C]) =>
        (x - b.x) * 16 >= a &&
        (x - b.x) * 16 < A &&
        (y - b.y) * 16 >= l &&
        (y - b.y) * 16 < L &&
        (z - b.z) * 16 >= c &&
        (z - b.z) * 16 < C,
    )
  );
}
function blockScene(parts) {
  const cells = new Map(),
    blocks = [],
    meshes = new Map();
  // The sampled window spans 208 blocks. Verify absolute coordinates too,
  // so a ray beyond the window can never wrap onto a recorded block.
  const key = (x, y, z) => (x & 255) * 16384 + (y & 63) * 256 + (z & 255);
  const strides = new Map();
  const at = (x, y, z) => {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    const stride = strides.get(key(x >> 4, 0, z >> 4)) || 1;
    x &= -stride; z &= -stride;
    const b = cells.get(key(x, y, z));
    return b && b.x === x && b.y === y && b.z === z ? b : null;
  };
  for (const slab of parts) {
    const bytes = atob(slab.data);
    const stride = slab.stride || 1, side = stride === 1 ? 8 : 16 / stride;
    strides.set(key(slab.x >> 4, 0, slab.z >> 4), stride);
    const tiles = slab.palette.map((name) => (name ? pattern(name) : 0));
    for (let n = 0; n < bytes.length; n += 2) {
      const id = bytes.charCodeAt(n) + 256 * bytes.charCodeAt(n + 1);
      const name = slab.palette[id];
      if (!name || name === "air") continue;
      const i = n / 2,
        x = slab.x + (Math.floor(i / side) % side) * stride,
        y = slab.y + Math.floor(i / (side * side)),
        z = slab.z + (i % side) * stride;
      const model = slab.models?.[id];
      const block = {
        x,
        y,
        z,
        name,
        stride,
        tile: stride === 1 ? tiles[id] : 0,
        layer: model?.layer ?? layerModes.length - 1,
        boxes: model?.boxes,
      };
      cells.set(key(x, y, z), block);
      blocks.push(block);
    }
  }
  function mesh(cut, range = Infinity, anchor = [0,0,0]) {
    // Cull once per focus chunk, not for every camera movement.
    const cx=Math.floor(anchor[0]/16)*16+8, cz=Math.floor(anchor[2]/16)*16+8;
    const id = [cut, layerModes, range,cx,cz].join("/");
    if (meshes.has(id)) return meshes.get(id);
    const solid = [],
      faded = [];
    for (const b of blocks) {
      const { x, y, z, name, boxes, stride } = b;
      const mode = layerModes[b.layer];
      if (y > cut || mode === "2" || Math.abs(x-cx)>range+12 || Math.abs(z-cz)>range+12) continue;
      const output = mode === "1" ? faded : solid;
      let color, shadeTop;
      for (const [a, l, c, A, L, C] of boxes || unitCube) {
        for (const [nx, ny, nz, light] of normals) {
          const boundary = nx
            ? nx > 0
              ? A === 16
              : a === 0
            : ny
              ? ny > 0
                ? L === 16
                : l === 0
              : nz > 0
                ? C === 16
                : c === 0;
          if (boundary) {
            const near = at(x + (nx > 0 ? stride : nx), y + ny, z + (nz > 0 ? stride : nz));
            if (
              near &&
              near.y <= cut && near.stride >= stride &&
              !near.boxes &&
              layerModes[near.layer] === mode &&
              !(near.name === "water" && name !== "water")
            )
              continue;
          }
          color ??= shade(name, x, y, z);
          const tile = stride > 1 ? 0 :
            ny === 0 && name === "grass_block"
              ? grain.bank
              : ny && name.endsWith("_log")
                ? grain.rings
                : b.tile;
          const side =
            ny === 0 && name === "grass_block"
              ? 0x947251
              : ny && /_log$/.test(name)
                ? 0xd5ad72
                : ny === 1 && /torch$/.test(name)
                  ? 0xffef83
                  : color;
          if (ny === 1 && !boxes && shadeTop === undefined) {
            shadeTop = 1;
            for (let step = 2; step <= 5 && y + step <= cut; step++) {
              const above = at(x, y + step, z);
              if (above && layerModes[above.layer] === "0") {
                shadeTop = 0.77;
                break;
              }
            }
          }
          face(
            output,
            x + stride * (a + A) / 32,
            y + (l + L) / 32,
            z + stride * (c + C) / 32,
            stride * (A - a) / 32,
            (L - l) / 32,
            stride * (C - c) / 32,
            nx,
            ny,
            nz,
            side,
            ny === 1 ? (shadeTop ?? 1) : light,
            0,
            tile,
          );
        }
      }
    }
    if (meshes.size >= 3) meshes.delete(meshes.keys().next().value);
    const buffer = {
      solid: new Float32Array(solid),
      faded: new Float32Array(faded),
    };
    meshes.set(id, buffer);
    return buffer;
  }
  return {
    mesh,
    at,
    coverage: parts.reduce((n,p) => n + (p.stride > 1 ? 4 : 1),0),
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
const materialColors = [
  [/glass|ice$/, 0x9edce7],
  [/iron_bars|iron_door|iron_trapdoor/, 0xa7b8c6],
  [/torch|lantern/, 0xffb343],
  [/poppy|rose_bush|red_tulip/, 0xed5554],
  [/dandelion|sunflower|wheat/, 0xe8c34f],
  [/fern|sapling|bush|vine|bamboo$|sugar_cane/, 0x6fb44b],
  [/dark_oak/, 0x63442f],
  [/spruce/, 0x926341],
  [/birch/, 0xe7d397],
  [/acacia/, 0xc26940],
  [/cherry/, 0xf2bdbe],
  [/mangrove/, 0x994338],
  [/oak|jungle|bamboo_/, 0xcca16b],
  [/deepslate|blackstone/, 0x484a5b],
  [/stone_brick|cobblestone|andesite/, 0x919596],
  [/bricks/, 0xb96b53],
  [/quartz|diorite/, 0xe6e1d7],
  [/sandstone/, 0xe9cd96],
  [/copper/, 0xcd7954],
];
const dyes = {
  white: 0xeeeeea,
  orange: 0xe68129,
  magenta: 0xbf55c1,
  light_blue: 0x57add6,
  yellow: 0xeec539,
  lime: 0x85c43e,
  pink: 0xec92ae,
  gray: 0x555961,
  light_gray: 0xaaa9a2,
  cyan: 0x218e96,
  purple: 0x8540b5,
  blue: 0x3b50a2,
  brown: 0x815338,
  green: 0x607a30,
  red: 0xb43834,
  black: 0x25262d,
};
function shade(name, x, y, z) {
  const dye =
    /^([a-z_]+)_(?:wool|carpet|concrete(?:_powder)?|terracotta|glazed_terracotta|stained_glass(?:_pane)?|bed|shulker_box)$/.exec(
      name,
    );
  if (dye && Object.hasOwn(dyes, dye[1])) return dyes[dye[1]];
  if (name === "cherry_leaves") return 0xf2a9c5;
  if (name === "birch_log") return 0xe5e2d4;
  if (/leaves|moss/.test(name))
    return [0x41775a, 0x478060, 0x507f53][Math.abs(x * 7 + z * 3 + y) % 3];
  if (/grass/.test(name))
    return [0x81b763, 0x84b864, 0x7fb461, 0x85b667][
      Math.abs(x * 13 + z * 7 + x * z) % 4
    ];
  if (/water/.test(name)) return 0x4194bc;
  if (/lava|fire/.test(name)) return 0xff782d;
  if (/chest/.test(name)) return 0xf9b553;
  if (/spruce_log|dark_oak_log/.test(name)) return 0x62462e;
  if (/log/.test(name)) return 0x896443;
  if (/coal_ore/.test(name)) return 0x414246;
  if (/gold_ore/.test(name)) return 0xeecc55;
  if (/iron_ore/.test(name)) return 0xd2a489;
  if (/redstone_ore/.test(name)) return 0xcb3833;
  if (/emerald_ore/.test(name)) return 0x43cf83;
  if (/lapis_ore/.test(name)) return 0x375eba;
  for (const [pattern, color] of materialColors)
    if (pattern.test(name)) return color;
  if (/planks/.test(name)) return 0xd1a875;
  if (/_ore/.test(name)) return 0x72d9d1;
  return parseInt(tint(name, y).slice(1), 16);
}
function face(
  out,
  x,
  y,
  z,
  w,
  h,
  d,
  nx,
  ny,
  nz,
  color,
  light,
  angle,
  tile = 0,
) {
  const a = Math.cos(angle),
    b = Math.sin(angle);
  const r = ((color >> 16) * light) / 255,
    g = (((color >> 8) & 255) * light) / 255,
    blue = ((color & 255) * light) / 255;
  // Sub-block parts sample a portion of the same tile, keeping a uniform pixel scale.
  const across = !tile ? 0.5 : nx ? z : x,
    up = !tile ? 0.5 : ny ? z : y;
  const left = ((tile % 8) + across - Math.floor(across)) / 8;
  const top = ((tile >> 3) + 1 - (up - Math.floor(up))) / 4;
  const du = (nx ? d : w) * 0.122,
    dv = (ny ? d : h) * 0.244;
  for (const [u, v] of [
    [-1, -1],
    [1, -1],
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
      left + u * du,
      top - v * dv,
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
    if (e.name === "player") {
      box(e.x, e.y + 1.55, e.z, 0.52, 0.5, 0.52, 0xe3b380);
      box(e.x, e.y + 1.74, e.z, 0.55, 0.17, 0.55, 0x453449);
      box(e.x, e.y + 1, e.z, 0.8, 0.65, 0.38, 0x9785ee);
      for (const sign of [-1, 1])
        box(e.x + sign * 0.15, e.y + 0.34, e.z, 0.27, 0.68, 0.3, 0x344261);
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
  const cut = cam.cut === null ? Infinity : Math.floor(p.y) + cam.cut;
  if (follow) {
    for (let t = 0.2; t < distance; t += 0.18) {
      const point = target.map((v, i) => v - t * forward[i]);
      const b = world.at(...point);
      if (
        b &&
        b.y <= cut &&
        layerModes[b.layer] === "0" &&
        b.name !== "water" &&
        containsPoint(b, ...point)
      ) {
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
    anchor: target,
    right,
    above,
    forward,
    aspect,
    focal: 1.37 / (first ? cam.zoom : 1),
    ortho: high ? 11 * cam.zoom : 0,
    cut,
  };
}
const vertexSource = [
  "attribute vec3 xyz, color;attribute vec2 uv;",
  "uniform vec3 eye,right,above,forward,anchor; uniform float aspect,focal,ortho,range;",
  "varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump vec2 fade;",
  "void main(){vec3 d=xyz-eye;float z=dot(d,forward);vec2 v=vec2(dot(d,right)/aspect,dot(d,above));",
  "float w=ortho>0.?1.:z; vec2 xy=ortho>0.?v/ortho:v*focal;",
  "gl_Position=vec4(xy,ortho>0.?z/160.-1.:1.0005*z-.12,w);",
  "float dist=length(xyz-anchor);fade=vec2(smoothstep(range*.78,range,dist),ortho>0. ? .58 : smoothstep(11.,22.,dist));",
  "rgb=color;edge=uv;}",
].join("\n");
const fragmentSource = [
  "precision mediump float; varying mediump vec3 rgb;varying mediump vec2 edge;varying mediump vec2 fade;",
  "uniform vec3 sky;uniform float opacity; uniform sampler2D pixels;",
  "void main(){",
  "if(fade.x>=1.)discard;",
  "vec3 c=rgb*mix(texture2D(pixels,edge).rgb*1.9921875,vec3(1.),fade.y);",
  "gl_FragColor=vec4(mix(c,sky,fade.x),opacity);}",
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
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    128,
    64,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    materialPixels(),
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const ground = gl.createBuffer(),
    glass = gl.createBuffer(),
    actors = gl.createBuffer();
  // Reuse triangle indices across chunks, layers and frames. No WebGL2 dependency.
  const batch = 8192;
  const indices = new Uint16Array(batch * 6);
  for (let i = 0; i < batch; i++) {
    const base = i * 4;
    indices.set([base, base + 1, base + 2, base, base + 2, base + 3], i * 6);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  const attributes = [
    ["xyz", 3, 0],
    ["color", 3, 12],
    ["uv", 2, 24],
  ].map(([name, len, offset]) => {
    const pos = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(pos);
    return { pos, len, offset };
  });
  const uniforms = Object.fromEntries(
    [
      "eye",
      "anchor",
      "right",
      "above",
      "forward",
      "sky",
      "aspect",
      "focal",
      "ortho",
      "range",
      "opacity",
    ].map((k) => [k, gl.getUniformLocation(program, k)]),
  );
  let last;
  function paint(buffer, data, update) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (update)
      gl.bufferData(
        gl.ARRAY_BUFFER,
        data,
        buffer === actors ? gl.STREAM_DRAW : gl.STATIC_DRAW,
      );
    const faces = data.length / 32;
    for (let start = 0; start < faces; start += batch) {
      for (const { pos, len, offset } of attributes)
        gl.vertexAttribPointer(
          pos,
          len,
          gl.FLOAT,
          false,
          32,
          start * 128 + offset,
        );
      gl.drawElements(
        gl.TRIANGLES,
        Math.min(batch, faces - start) * 6,
        gl.UNSIGNED_SHORT,
        0,
      );
    }
  }
  return (terrain, actor, pose, sky, range) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...sky, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const key of ["eye", "anchor", "right", "above", "forward"])
      gl.uniform3fv(uniforms[key], pose[key]);
    gl.uniform3fv(uniforms.sky, sky);
    for (const key of ["aspect", "focal", "ortho"])
      gl.uniform1f(uniforms[key], pose[key]);
    gl.uniform1f(uniforms.range, range);
    const opacity = uniforms.opacity;
    gl.uniform1f(opacity, 1);
    paint(ground, terrain.solid, terrain !== last);
    paint(actors, actor, true);
    if (terrain.faded.length) {
      // Composite only the nearest translucent surface, even through thick canopies.
      gl.colorMask(false, false, false, false);
      paint(glass, terrain.faded, terrain !== last);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.EQUAL);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(opacity, 0.32);
      paint(glass, terrain.faded, false);
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.LESS);
    }
    last = terrain;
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
    for (const a of [terrain.solid, terrain.faded, actor])
      for (let i = 0; i < a.length; i += 32) {
        const origin = pose.anchor || pose.eye;
        if ((a[i]-origin[0])**2 + (a[i+1]-origin[1])**2 + (a[i+2]-origin[2])**2 > (range+4)**2) continue;
        const v = [0, 8, 16, 24].map((k) => [
          a[i + k],
          a[i + k + 1],
          a[i + k + 2],
        ]);
        const depth = v.map((p) => projectView(pose, ...p)[2]);
        if (
          Math.max(...depth) < 0.06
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
        faces.push([
          depth.reduce((x, y) => x + y),
          q,
          color,
          a === terrain.faded ? 0.17 : 1,
        ]);
      }
    for (const [, q, color, opacity] of faces.sort((a, b) => b[0] - a[0])) {
      g.globalAlpha = opacity;
      g.fillStyle = color;
      g.strokeStyle = color;
      g.beginPath();
      for (const [x, y] of q) g.lineTo(((x + 1) * w) / 2, ((1 - y) * h) / 2);
      g.closePath();
      g.fill();
      g.stroke();
    }
    g.globalAlpha = 1;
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
  const anchor=pose.anchor || pose.eye;
  const limit=range + Math.hypot(...anchor.map((n,i)=>n-eye[i]));
  const step=0.045 / Math.hypot(...dir);
  for (let t = 0.06; t < limit; t += step) {
    const point = eye.map((c, i) => c + dir[i] * t);
    if ((point[0]-anchor[0])**2+(point[1]-anchor[1])**2+(point[2]-anchor[2])**2 > range*range) continue;
    const cell = world.at(...point);
    if (
      cell &&
      cell.y <= pose.cut &&
      layerModes[cell.layer] !== "2" &&
      containsPoint(cell, ...point)
    )
      return cell;
  }
}
`;
