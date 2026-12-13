import AppKit
import Foundation
import SceneKit
import simd

typealias F = CGFloat
typealias V = SCNVector3
typealias N = SCNNode
typealias C = NSColor
let W = 1280
let H = 720

struct Block: Decodable {
  let x, y, z: Int
  let name: String
  let open, powered, north: Bool?
}
struct Drop: Decodable {
  let x, y, z: F
  let name: String
}
struct ChestReading: Decodable {
  let phase: String
  let helmet, head, bread, carried, untouched: Int
}
struct Journey: Decodable {
  struct Location: Decodable { let x, y, z: F }
  let stage: String
  struct Terrain: Decodable {
    let kind: String
    let entered, changed, exposed, bypass, recovered, held: Bool
    let minAir, confirmedDigs: Int?
    let reopened: Bool?
  }
  let terrain: Terrain?
  let crossed: Int?
  let task, failure: String?
  let damaged, placements: Int
  let mob, secondMob: Location?
  let blocked, meals, kills, logs, safeSeconds: Int?
  let shield, guarding: Bool?
}
struct Hike: Decodable {
  let stage: String
  let elevation: F
  let natural: Bool
}
struct Frame: Decodable {
  let hike: Hike?
  let journey: Journey?
  let chest: ChestReading?
  let scenario: String
  let stopped: Bool?
  let bridge: Bool?
  let x, y, z, yaw, pitch: F
  let t: Double
  let swing, window: Bool
  let hp, air: Double?
  let items: [Drop]
  let blocks: [Block]
  let hand, head: String
  let carried: Int
}
guard let device = MTLCreateSystemDefaultDevice() else { exit(2) }
var shore = false
var section = false
func col(_ n: Int, _ a: F = 1) -> C {
  C(srgbRed: F(n >> 16) / 255, green: F(n >> 8 & 255) / 255, blue: F(n & 255) / 255, alpha: a)
}
func mat(_ n: Int, _ a: F = 1) -> SCNMaterial {
  let m = SCNMaterial()
  m.diffuse.contents = col(n)
  m.lightingModel = .lambert
  m.transparency = a
  if a < 1 {
    m.writesToDepthBuffer = false
    m.isDoubleSided = false
  }
  return m
}
let renderer = SCNRenderer(device: device, options: nil)
let scene = SCNScene()
renderer.scene = scene
let root = scene.rootNode
let cam = N()
cam.camera = SCNCamera()
cam.camera!.fieldOfView = 41
cam.camera!.zNear = 0.05
cam.camera!.zFar = 80
root.addChildNode(cam)
renderer.pointOfView = cam
scene.background.contents = col(0xb8e4ef)
scene.fogColor = col(0xb8e4ef)
scene.fogStartDistance = 13
scene.fogEndDistance = 28
func light(_ type: SCNLight.LightType, _ tint: Int, _ intensity: F, _ pos: V) {
  let n = N()
  n.light = SCNLight()
  let l = n.light!
  l.type = type
  l.intensity = intensity
  l.color = col(tint)
  n.position = pos
  root.addChildNode(n)
  n.look(at: V(3, 0, 1))
  if type == .directional {
    l.castsShadow = true
    l.shadowColor = col(0x162a47, 0.59)
    l.shadowMapSize = CGSize(width: 2048, height: 2048)
    l.shadowSampleCount = 8
    l.shadowRadius = 2.8
    l.orthographicScale = 15
    l.zNear = 1
    l.zFar = 70
    l.shadowBias = 0.003
  }
}
light(.ambient, 0xe0ecff, 580, V(1, 10, 0))
light(.directional, 0xffefd1, 880, V(-6, 19, 13))
@discardableResult func node(_ parent: N, _ x: F = 0, _ y: F = 0, _ z: F = 0) -> N {
  let n = N()
  n.position = V(x, y, z)
  parent.addChildNode(n)
  return n
}
@discardableResult func box(
  _ parent: N, _ x: F, _ y: F, _ z: F, _ w: F, _ h: F, _ d: F, _ c: Int, _ bevel: F = 0,
  _ opacity: F = 1
) -> N {
  let n = node(parent, x, y, z)
  let mesh = SCNBox(width: w, height: h, length: d, chamferRadius: bevel)
  mesh.chamferSegmentCount = 1
  mesh.materials = [mat(c, opacity)]
  n.geometry = mesh
  if opacity < 1 {
    n.castsShadow = false
    n.renderingOrder = 4
  }
  return n
}
func bitmap(_ w: Int, _ h: Int) -> CGContext {
  CGContext(
    data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
      | CGBitmapInfo.byteOrder32Little.rawValue)!
}
var textures: [String: SCNMaterial] = [:]
func texture(_ name: String) -> SCNMaterial {
  if let m = textures[name] { return m }
  let palette = [
    "birch_log": 0xe2dac0, "birch_leaves": 0x74b952, "birch_planks": 0xf8d795,
    "andesite": 0x657889, "deepslate": 0x293447, "tuff": 0xa2644a,
    "iron_ore": 0xbc835d, "spruce_slab": 0x88502f,
    "stone": 0x92a2ab, "oak_log": 0x88512b, "rings": 0xcf9150, "oak_planks": 0xe1a65b,
    "cobblestone": 0x707f8c, "oak_leaves": 0x5b9c49, "grass_block": 0x82bf56,
    "packed_ice": 0x8bc7ec, "blue_ice": 0x589ddd, "snow_block": 0xf1f7ff, "powder_snow": 0xafbdd7,
    "sand": 0xe7c286, "cactus": 0x3d9959, "sandstone": 0xcf9b64, "red_sand": 0xc76639,
    "magma_block": 0xf25726, "sweet_berry_bush": 0xc03553, "spruce_log": 0x604638,
    "mycelium": 0x957894, "dripstone_block": 0xa48779, "pointed_dripstone": 0x815441,
    "gravel": 0x90827a, "moss_block": 0x77a940, "sculk": 0x0b5866, "podzol": 0x915e39,
    "dirt": 0xa6714d, "coarse_dirt": 0x905541, "bamboo": 0x66a847,
    "crafting_table": 0xb77740, "chest": 0xcb7a2d,
  ]
  let b = palette[name] ?? 0x939da0
  let g = bitmap(32, 32)
  var seed: UInt64 = 17
  func rand(_ n: Int) -> Int {
    seed = seed &* 6_364_136_223_846_793_005 &+ 1
    return Int(seed >> 32) % n
  }
  for x in 0..<32 {
    for y in 0..<32 {
      var l = rand(13) - 6
      if ["stone","andesite","deepslate","tuff","iron_ore"].contains(name) {
        l += ((x / 5 * 13 + y / 3 * 7) % 11) - 5
        if x == 0 || y == 0 { l -= 14 }
      }
      if name == "oak_log" {
        l += (x / 2 * 17 % 47) - 19 + rand(16)
        if x % 7 == 0 { l -= 28 }
      }
      if name == "rings" { l += max(abs(x - 16), abs(y - 16)) % 4 == 0 ? -42 : 4 }
      if name == "oak_planks" {
        l += y % 8 == 0 || (x + ((y / 8) % 2) * 16) % 32 == 0 ? -56 : (y * 5 % 18)
      }
      if name == "cobblestone" {
        l += y % 8 == 0 || (x + ((y / 8) % 2) * 6) % 12 == 0 ? -40 : (x / 12 + y / 8) * 8
      }
      if name == "oak_leaves" || name == "grass_block" { l += rand(40) - 20 }
      if name == "crafting_table" { l += x % 10 < 2 || y % 10 < 2 ? -64 : 24 }
      func tone(_ channel: Int) -> Int { min(255, max(0, channel + l)) }
      let val = tone(b >> 16) * 65536 + tone((b >> 8) & 255) * 256 + tone(b & 255)
      g.setFillColor(col(val).cgColor)
      g.fill(CGRect(x: x, y: y, width: 1, height: 1))
    }
  }
  let m = mat(b)
  m.diffuse.contents = g.makeImage()!
  m.diffuse.magnificationFilter = .nearest
  m.diffuse.minificationFilter = .linear
  textures[name] = m
  return m
}
var cells: [String: N] = [:]
func cell(_ x: Int, _ y: Int, _ z: Int) -> String { "\(x),\(y),\(z)" }
var doors: [String: Bool] = [:]
func block(_ x: Int, _ y: Int, _ z: Int, _ key: String, _ state: Block? = nil) {
  let id = cell(x, y, z)
  cells[id]?.removeFromParentNode()
  cells[id] = nil
  doors[id] = nil
  if key == "air" || key == "cave_air" || (y < 69 && !shore && !section) { return }
  let n = node(root, F(x) + 0.5, F(y) - 69.5, F(z) + 0.5)
  cells[id] = n
  if let open = state?.open {
    if y == 70 { doors[id] = open }
    let iron = key == "iron_door"
    let slab = node(n)
    if state?.north == true { slab.eulerAngles.y = .pi / 2 }
    if open { slab.eulerAngles.y += .pi / 2 }
    let sign: F = open ? 1 : -1
    box(slab, sign * 0.4, 0, 0, 0.17, 0.995, 0.98, iron ? 0x5e7684 : 0x683820, 0.013)
    for side: F in [-1, 1] {
      box(slab, sign * 0.4 + side * 0.087, 0, 0, 0.012, 0.87, 0.83, iron ? 0xb8d1da : 0xcc743d)
      if y == 70 { box(slab, sign * 0.4 + side * 0.12, 0.33, 0.33, 0.09, 0.09, 0.14, 0xffde7d) }
    }
    box(slab, sign * 0.4, 0.49, 0, 0.18, 0.024, 0.96, open ? 0x22ffb7 : 0xff9d46)
    return
  }
  if let on = state?.powered {
    let light = on ? 0xff5531 : 0x762939
    switch key {
    case "stone_pressure_plate":
      box(n, 0, -0.476, 0, 0.88, on ? 0.035 : 0.08, 0.88, on ? light : 0x435567)
    case "redstone_wire":
      box(n, 0, -0.49, 0, 1, 0.022, 0.17, light)
    case "stone_button":
      box(n, 0.429, 0, 0, on ? 0.08 : 0.16, 0.26, 0.39, 0x384c63, 0.02)
    case "lever":
      if y == 70 {
        box(n, 0, -0.43, 0, 0.55, 0.16, 0.4, 0x465263)
        box(n, 0, -0.12, 0, 0.15, 0.55, 0.15, light).eulerAngles.z = on ? 0.62 : -0.62
      } else {
        box(n, 0.42, 0, 0, 0.16, 0.55, 0.4, 0x465263)
        box(n, 0.13, 0, 0, 0.55, 0.14, 0.14, light).eulerAngles.z = on ? 0.62 : -0.62
      }
    default: break
    }
    return
  }
  if key == "water" {
    if section {
      box(n, 0, -0.04, 0, 1, 0.92, 1, 0x0498cf, 0, 0.19)
      return
    }
    if y == (shore ? 69 : 72) { box(n, 0, 0.43, 0, 1, 0.04, 1, 0x25cef4, 0, 0.48) }
    if !shore && abs(x) == 2 { box(n, x < 0 ? -0.49 : 0.49, 0, 0, 0.013, 1, 1, 0x1688d7, 0, 0.26) }
    if !shore && abs(z) == 2 { box(n, 0, 0, z < 0 ? -0.49 : 0.49, 1, 1, 0.013, 0x1688d7, 0, 0.31) }
    return
  }
  if key == "glass" {
    if abs(x) == 3 && abs(z) == 3 { box(n, 0, 0, 0, 0.065, 1, 0.065, 0xd2fcff, 0, 0.76) }
    if y == 74 {
      box(n, 0, 0.49, 0, abs(x) == 3 ? 0.045 : 1, 0.035, abs(z) == 3 ? 0.045 : 1, 0xedffff, 0, 0.93)
    }
    box(n, 0, 0, 0, 0.995, 0.995, 0.995, 0xbbeaff, 0, 0.059)
    return
  }
  if key == "chest" {
    box(n, 0, -0.21, 0, 0.925, 0.56, 0.91, 0x493129, 0.02)
    box(n, 0, -0.21, 0, 0.934, 0.44, 0.919, 0xd68532, 0.015)
    let lid = node(n, 0.46, 0.08, 0)
    lid.name = "lid"
    box(lid, -0.46, 0.136, 0, 0.94, 0.28, 0.93, 0x4f3022, 0.02)
    box(lid, -0.46, 0.152, 0, 0.946, 0.18, 0.94, 0xf6ac4b, 0.01)
    box(lid, -0.955, 0, 0, 0.07, 0.29, 0.15, 0xf5dfaa, 0.015)
    return
  }
  let g = SCNBox(width: 1, height: 1, length: 1, chamferRadius: 0)
  g.materials = [texture(key)]
  if key == "oak_log" {
    g.materials = [
      texture(key), texture(key), texture(key), texture(key), texture("rings"), texture("rings"),
    ]
  }
  n.geometry = g
  if key == "crafting_table" {
    for l: F in [-0.46, 0.46] {
      for k: F in [-0.46, 0.46] { box(n, l, 0, k, 0.1, 1.01, 0.1, 0x53331d) }
    }
    box(n, 0, 0.34, 0, 1.01, 0.1, 1.01, 0x512b20)
  }
}
let actor = node(root)
let shirt = 0x10727a
let trim = 0xf6bc50
let navy = 0x162e3a
let cream = 0xfdf0d4
let head = node(actor, 0, 1.45, 0)
box(head, 0, 0.103, 0, 0.53, 0.49, 0.53, cream, 0.034)
box(head, 0, 0.11, -0.245, 0.47, 0.243, 0.092, navy, 0.023)
for k: F in [-1, 1] {
  box(head, k * 0.097, 0.121, -0.296, 0.062, 0.091, 0.027, 0x58f4e0, 0.009)
  box(head, k * 0.265, 0.105, 0, 0.092, 0.21, 0.16, trim, 0.017)
}
box(head, 0, 0.196, 0.267, 0.37, 0.066, 0.025, shirt, 0.005)
let helmet = node(head)
box(helmet, 0, 0.335, 0, 0.628, 0.20, 0.62, 0x10f0f7, 0.024)
box(helmet, 0, 0.238, -0.27, 0.65, 0.067, 0.18, 0x0bb2d0, 0.009)
for k: F in [-1, 1] { box(helmet, k * 0.287, 0.088, 0.034, 0.092, 0.32, 0.532, 0x0fcbdd, 0.01) }
box(helmet, 0, 0.13, 0.281, 0.58, 0.29, 0.068, 0x0888ac)
box(actor, 0, 1.05, 0, 0.49, 0.665, 0.32, shirt, 0.024)
box(actor, 0, 1.358, 0, 0.57, 0.111, 0.405, trim, 0.012)
box(actor, 0, 0.77, 0, 0.52, 0.104, 0.37, navy, 0.01)
box(actor, 0, 1.067, 0.217, 0.413, 0.47, 0.186, 0x784631, 0.022)
box(actor, 0, 1.169, 0.281, 0.443, 0.146, 0.086, 0xb86b32, 0.014)
box(actor, 0, 1.144, 0.336, 0.076, 0.076, 0.023, trim)
var arms: [N] = []
var legs: [N] = []
for k: F in [-1, 1] {
  let arm = node(actor, k * 0.361, 1.292, 0)
  box(arm, 0, -0.22, 0, 0.203, 0.54, 0.263, shirt, 0.017)
  box(arm, 0, -0.07, 0, 0.22, 0.11, 0.28, trim, 0.009)
  box(arm, 0, -0.518, 0, 0.208, 0.214, 0.258, cream, 0.02)
  let leg = node(actor, k * 0.125, 0.743, 0)
  box(leg, 0, -0.317, 0, 0.229, 0.599, 0.266, 0x244a5d, 0.013)
  box(leg, 0, -0.639, -0.026, 0.238, 0.209, 0.332, navy, 0.016)
  arms.append(arm)
  legs.append(leg)
}
let shield = node(actor)
box(shield, 0, 0, 0, 0.70, 0.91, 0.105, 0x18354f, 0.05)
box(shield, 0, 0, -0.058, 0.60, 0.81, 0.05, 0x3bcac0, 0.04)
box(shield, 0, 0, -0.092, 0.27, 0.27, 0.03, trim, 0.02).eulerAngles.z = .pi / 4
let hand = node(arms[1], 0, -0.514, -0.161)
let held = box(hand, 0, 0, -0.073, 0.265, 0.265, 0.265, 0xa16f44, 0.013)
let tool = node(hand)
box(tool, 0, 0, -0.14, 0.061, 0.065, 0.56, 0x6b4629)
box(tool, 0, 0, -0.396, 0.075, 0.405, 0.084, 0xdeac60)
for i: F in [-1, 1] { box(tool, 0, i * 0.21, -0.34, 0.07, 0.077, 0.107, 0xc78b45) }
let drops = (0..<8).map { _ in box(root, 0, 0, 0, 0.29, 0.29, 0.29, trim, 0.013) }
let shadow = N(geometry: SCNCylinder(radius: 0.44, height: 0.008))
shadow.geometry!.materials = [mat(0x18202b, 0.33)]
shadow.castsShadow = false
root.addChildNode(shadow)
let ctx = bitmap(W, H)
let gc = NSGraphicsContext(cgContext: ctx, flipped: false)
let aqua = 0x63ead2
let ink = 0x0c2030
let paper = 0xf6faff
let orange = 0xffc36a
let sub = 0xb9d4df
func rect(_ x: F, _ top: F, _ w: F, _ h: F, _ r: F, _ color: Int, _ alpha: F = 1) {
  let shape = CGPath(
    roundedRect: CGRect(x: x, y: F(H) - top - h, width: w, height: h), cornerWidth: r,
    cornerHeight: r, transform: nil)
  ctx.addPath(shape)
  ctx.setFillColor(col(color, alpha).cgColor)
  ctx.fillPath()
}
func text(
  _ value: String, _ x: F, _ top: F, _ size: F, _ color: Int, _ bold: Bool = false,
  _ mono: Bool = false
) {
  let font =
    mono
    ? NSFont.monospacedDigitSystemFont(ofSize: size, weight: .semibold)
    : NSFont.systemFont(ofSize: size, weight: bold ? .bold : .medium)
  (value as NSString).draw(
    at: NSPoint(x: x, y: F(H) - top - size * 1.25),
    withAttributes: [.font: font, .foregroundColor: col(color)])
}
let labels = [
  "indoor": "屋内から作業場へ　／　平常時",
  "separated": "屋内から作業場へ　／　壁越しの敵",
  "encounter": "屋内から作業場へ　／　短い接触",
  "terrain-cave": "地下坑道を往復", "terrain-ridge": "尾根を越えて帰還",
  "terrain-ravine": "谷の脇道を探す", "terrain-gallery": "地下の狭い迂回路",
  "terrain-washout": "帰路で中央の橋が消失", "terrain-rockfall": "帰路で坑道の一部が閉塞",
  "terrain-late": "橋の直前で足場が消失",
  "terrain-sealed": "帰路で坑道が完全に閉塞", "terrain-flood": "探索中に坑道が浸水",
  "route-choice": "二つのチェストと脇の出口", "route-spare": "予備の装備と二重扉",
  "route-wood": "木扉を開けて原木を回収", "route-open": "開いた木扉から原木を回収",
  "route-lever": "鉄扉と壁のレバー", "route-button": "鉄扉と石のボタン",
  "route-plate": "鉄扉と感圧板", "route-wire": "離れたレバーと配線・壁の外に敵",
  "route-north": "夜の曲がり廊下と北の出口", "route-fork": "閉じた正面と脇の出口",
  "route-airlock": "木扉の先に感圧式の鉄扉", "route-stream": "川と橋を越えてシラカバへ",
  "route-contact": "木扉の先で敵と遭遇", "route-return": "夜の探索と同じ扉からの帰還",
  "pressure": "屋内から作業場へ　／　通常体力の敵",
  "mob-skeleton": "スケルトン　／　採木を中断", "mob-stray": "ストレイ　／　採木を中断",
  "mob-plains": "クリーパー　／　平地での回復",
  "mob-fuse": "クリーパー　／　浅瀬での回復", "mob-pair": "ゾンビとハスク　／　同時出現",
  "mob-depleted": "物資不足　／　2体から離脱", "mob-ravine": "深い溝　／　遮蔽物へ移動",
  "mob-archer": "スケルトン　／　防御と遮蔽", "mob-craft": "ストレイ　／　盾を作成",
  "mob-stop": "防御中の停止と解除", "mob-zombie": "ゾンビ　／　盾と持ち替え",
  "mob-spider": "クモ　／　採木を再開", "mob-wall": "壁越しの敵　／　採木を継続",
  "mob-pursuit": "通常速度の追跡　／　再接近", "mob-recover": "ハスク　／　食事と再接近", "mob-hungry": "食料なし　／　離れて待機",
  "mob-creeper": "クリーパー　／　退避", "mob-crowd": "複数の敵　／　段差を回避",
  "edge": "浅瀬から岸へ", "collect": "原木の回収と加工", "fieldwork": "自律作業と建築", "tank": "水槽での呼吸維持",
  "shore": "段差のある池からの離水",
  "chest": "チェストからの取り出しと装備",
]
func overlay(_ f: Frame, _ time: Double) {
  rect(24, 22, 474, 85, 15, ink, 0.91)
  let source =
    f.bridge == true
    ? "PAPER 26.3   /   VIA   •   3D 観戦記録" : "COMPANION    /    PAPER    •    3D 観戦記録"
  text(source, 46, 34, 15, aqua, true)
  if let h = f.hike {
    let title = h.natural ? (f.scenario == "amp-foothill" ? "自然斜面　高低差 17" : "自然斜面　高低差 18")
      : f.scenario.dropFirst(4).replacingOccurrences(of: "-", with: " ").capitalized
    text(title, 45, 57, 23, paper, true)
    rect(514, 22, 552, 85, 15, ink, 0.92)
    let stage = h.stage == "done" ? "出発地点への帰還を確認" : h.stage == "out"
      ? "往路　目的地へ移動" : h.natural ? "復路　斜面を下る" : "復路　往路の足場を撤去"
    text(stage, 536, 35, 22, aqua, true)
    let sourceLabel = h.natural ? "自然生成" : "バイオーム別の再現区間"
    text("Amplified    /    " + sourceLabel + "　　地表を抜粋表示", 536, 69, 16, paper, true)
  } else {
    text(labels[f.scenario] ?? "隔離プレイ", 45, 57, 26, paper, true)
  }
  if let j = f.journey {
    let stage = [
      "engaged": "交戦中", "oneLeft": "1体を撃破　残り1体", "cleared": "全対象の討伐を確認",
      "sheltering": "安全な距離を維持", "safe": "8秒間の生存を確認",
      "working": "採木中", "contact": "周囲を確認", "guard": "防御を試行", "blocked": "防御量の増加を確認",
      "covered": "遮蔽物の裏に移動", "retreated": "距離を確保", "fed": "食事を確認",
      "recovered": "体力が回復", "waiting": "再接近せず待機", "stopped": "停止を確認",
      "gathered": "原木4個を確認", "outbound": "24ブロック以上に到達", "returned": "帰還を確認",
      "preparing": "試験場を準備中", "inside": "室内で装備を探す", "equipped": "装備を確認",
      "outside": "屋外に到達", "harvest": "原木を入手", "nearby": "敵が接近",
      "response": "被害と対応を確認", "resumed": "建築の進行を確認", "built": "完成　9か所を確認",
    ]
    rect(514, 22, 552, 85, 15, ink, 0.92)
    let label = j.blocked != nil && j.stage == "returned" ? "同じ相手に再接近"
      : j.blocked != nil && j.stage == "resumed" ? "原木4個を確認" : (stage[j.stage] ?? "観測中")
    text(j.failure != nil ? "未達" : label, 536, 35, 22, j.stage == "nearby" ? orange : aqua, true)
    let note = j.damaged > 0
      ? "被害を検知  " + String(j.damaged) + " 回　／　対応後の設置  " + String(j.placements)
      : "屋根・手前の壁を省略　／　赤い印は敵の位置"
    if let e = j.terrain {
      var state = e.entered ? "坑道に進入" : "経路を観測中"
      if e.bypass { state = "脇道を通過" }
      if e.changed {
        state = e.kind == "flood" ? "浸水" : "経路が変化"
        if e.recovered { state = e.kind == "flood" ? "空気量が回復" : "迂回を確認" }
        if e.held { state = "閉塞箇所の手前に滞在" }
        if e.kind == "sealed", let digs = e.confirmedDigs {
          if digs > 0 { state = "通路の掘削を確認  " + String(digs) + " 個" }
          if e.reopened == true { state = e.recovered ? "復旧した通路を通過" : "通路の復旧を確認" }
        }
      }
      text(state + "　／　地層・天井・手前の壁を省略", 536, 69, 16,
           e.changed && !e.recovered ? orange : paper, true)
    } else if let blocked = j.blocked {
      let guardState = j.guarding == true ? "盾を使用中" : j.shield == true ? "盾を装備" : "盾なし"
      let amount = String(format: "%.1f", Double(blocked) / 10)
      let info = guardState + "　防御量 " + amount + "　被害 " + String(j.damaged) + " 回　食事 " + String(j.meals ?? 0) + " 回"
      if let kills = j.kills, let logs = j.logs {
        let action = j.safeSeconds.map { "離脱後 " + String($0) + " 秒" }
          ?? (j.shield == true ? guardState + "  " + amount : "食事 " + String(j.meals ?? 0) + " 回")
        let totals = "討伐 " + String(kills) + " 体　原木 " + String(logs) + " / 4"
        text(action + "　／　" + totals, 536, 69, 17, j.guarding == true ? orange : paper, true)
      } else {
        text(info, 536, 69, 17, j.guarding == true ? orange : paper, true)
      }
    } else if let crossed = j.crossed {
      let status = "扉の開放  " + String(doors.values.filter { $0 }.count) + " / " + String(doors.count)
      text(status + "　通過確認  " + String(crossed) + " 回　／　屋根・前壁を省略", 536, 69, 16, paper, true)
    } else {
      text(note, 536, 69, 16, paper, true)
    }
  }
  if let chest = f.chest {
    let stage = [
      "initial": "開始前", "autonomous": "自動装備後", "inspect": "開閉のみ", "partial": "3個移動後",
      "settled": "再確認",
    ]
    rect(517, 22, 305, 174, 15, ink, 0.91)
    text("サーバー実測   /   " + (stage[chest.phase] ?? "確認中"), 537, 37, 18, aqua, true)
    text("箱", 684, 71, 16, sub, true)
    text("Bot", 746, 71, 16, sub, true)
    for (i, row) in [
      ("ヘルメット", chest.helmet, chest.head), ("パン", chest.bread, chest.carried),
      ("土", chest.untouched, 0),
    ].enumerated() {
      let y = CGFloat(94 + i * 29)
      text(row.0, 537, y, 18, paper, true)
      text(String(row.1), 686, y, 19, paper, true, true)
      text(i == 2 ? "—" : String(row.2), 754, y, 19, row.2 > 0 ? aqua : paper, true, true)
    }
  }
  if f.stopped == true {
    rect(515, 22, 388, 58, 14, ink, 0.95)
    text("オーナー停止   /   自動入力を解除", 536, 36, 21, orange, true)
  }
  rect(1092, 22, 164, 52, 14, ink, 0.91)
  text(
    String(
      format: "%02d:%04.1f", Int(time) / 60000, time.truncatingRemainder(dividingBy: 60000) / 1000),
    1122, 33, 22, paper, true, true)
  rect(24, 606, 1232, 90, 17, ink, 0.94)
  let values = [
    ("体力", f.hp.map { String(format: "%.1f / 20", $0) } ?? "—"),
    ("呼吸", f.air.map { String(format: "%.0f / 20", $0) } ?? "不明"),
    ("足元の高さ", String(format: "Y  %.2f", f.hike?.elevation ?? f.y)),
    ("所持数", String(f.carried)),
    ("頭の装備", f.head == "diamond_helmet" ? "ダイヤのヘルメット" : f.head.isEmpty ? "なし" : "装備あり"),
    ("ウィンドウ", f.window ? "開" : "閉"),
  ]
  for (i, v) in values.enumerated() {
    let x: F = [50, 234, 411, 602, 755, 1050][i]
    text(v.0, x, 619, 16, sub)
    let warn = (i == 1 && (f.air ?? 20) < 10) || (i == 0 && (f.hp ?? 20) < 20)
    text(v.1, x, 645, 23, warn ? orange : (i == 4 && !f.head.isEmpty ? aqua : paper), true, true)
  }
}
var lastSwing = -1000.0
var stride: F = 0
var xCam: F = 0.5
var zCam: F = 0.5
var yCam: F = 0
// A position marker from the spectator feed, independent of outcome scoring.
let contact = node(root)
contact.isHidden = true
let beacon = SCNCylinder(radius: 0.33, height: 1.32)
beacon.materials = [mat(0xd44836)]
node(contact, 0, 0.67, 0).geometry = beacon
box(contact, 0, 1.85, 0, 0.48, 0.48, 0.48, 0xff6a39, 0.06).eulerAngles.z = .pi / 4
let secondContact = contact.clone()
root.addChildNode(secondContact)
func update(_ f: Frame) {
  secondContact.isHidden = f.journey?.secondMob == nil
  if let p = f.journey?.secondMob { secondContact.position = V(p.x, p.y - 70, p.z) }
  section = f.hike != nil || f.scenario.hasPrefix("terrain-")
  shore = f.scenario == "shore" || f.scenario == "edge" || f.scenario == "route-stream"
  for b in f.blocks {
    if (section || f.journey != nil || f.scenario.hasPrefix("route-")) && b.name == "spruce_planks" {
      if b.y == 73 || b.z == 3 || (b.y > 70 && (b.x >= 3 || b.x == -2)) { continue }
      block(b.x, b.y, b.z, "oak_planks")
    } else {
      block(b.x, b.y, b.z, b.name, b)
    }
  }
  contact.isHidden = f.journey?.mob == nil
  if let p = f.journey?.mob { contact.position = V(p.x, p.y - 70, p.z) }
  // A window alone does not identify the chest in a room with two.
  if f.journey != nil && f.scenario != "route-choice" {
    cells["0,70,2"]?.childNode(withName: "lid", recursively: false)?.eulerAngles.z =
      f.window ? -1.26 : 0
  }
  if f.swing { lastSwing = f.t }
  if f.scenario == "chest" {
    cells["5,70,0"]?.childNode(withName: "lid", recursively: false)?.eulerAngles.z =
      f.window ? -1.26 : 0
  }
  helmet.isHidden = f.head.isEmpty
  held.isHidden = f.hand.isEmpty || f.hand.hasSuffix("pickaxe")
  tool.isHidden = !f.hand.hasSuffix("pickaxe")
  if !held.isHidden { held.geometry?.materials = [texture(f.hand)] }
  for (j, n) in drops.enumerated() {
    n.isHidden = j >= f.items.count
    if n.isHidden { continue }
    let d = f.items[j]
    n.position = V(d.x, d.y - 69.8, d.z)
    n.eulerAngles.y = F(f.t / 490)
    n.geometry?.materials = [texture(d.name)]
  }
}
func draw(_ f: Frame, _ b: Frame, _ t: Double) {
  let alpha = F((t - f.t) / max(1, b.t - f.t))
  func mix(_ a: F, _ z: F) -> F { a + (z - a) * alpha }
  let x = mix(f.x, b.x)
  let y = mix(f.y, b.y) - 70
  let z = mix(f.z, b.z)
  let distance = hypot(x - actor.position.x, z - actor.position.z)
  stride += distance
  let gait = sin(stride * 3.15) * 0.69 * min(1, distance * 6)
  let swing = sin(F.pi * F(min(1, (t - lastSwing) / 320)))
  actor.position = V(x, y, z)
  actor.eulerAngles.y = f.yaw + atan2(sin(b.yaw - f.yaw), cos(b.yaw - f.yaw)) * alpha
  head.eulerAngles.x = mix(f.pitch, b.pitch)
  legs[0].eulerAngles.x = gait
  legs[1].eulerAngles.x = -gait
  let raised = f.journey?.guarding == true && f.journey?.shield == true
  shield.isHidden = f.journey?.shield != true
  shield.position = raised ? V(-0.16, 1.18, -0.58) : V(-0.52, 0.89, -0.18)
  shield.eulerAngles.y = raised ? 0 : 1.25
  arms[0].eulerAngles.x = raised ? 1.27 : -gait
  arms[1].eulerAngles.x = gait * 0.64 + swing * 1.42 + (f.hand.isEmpty ? 0 : 0.52)
  shadow.position = V(x, 0.004, z)
  shadow.isHidden = shore || y < -0.18 || y > 0.25
  xCam += (x - xCam) * 0.18
  zCam += (z - zCam) * 0.18
  var target = V(xCam, 1, zCam)
  switch f.scenario {
  case let name where name.hasPrefix("mob-"):
    let other = f.journey?.mob
    let dx = (other?.x ?? xCam) - xCam
    let dz = (other?.z ?? zCam) - zCam
    let zoom = 1 + max(0, min(11, hypot(dx, dz)) - 3) * 0.071
    target = V(xCam + dx * 0.46, 0.85, zCam + dz * 0.46)
    cam.position = V(target.x - 6.6 * zoom, 7.25 * zoom, target.z + 2.7 * zoom)
  case let name where name.hasPrefix("amp-"):
    if t < 50 {
      xCam = x
      zCam = z
      yCam = y
      scene.fogStartDistance = 19
      scene.fogEndDistance = 40
    }
    yCam += (y - yCam) * 0.18
    target = V(xCam, yCam + 0.65, zCam)
    cam.position = V(target.x - 3.9, target.y + 10.9, target.z + 8.6)
  case let name where name.hasPrefix("terrain-"):
    target = V(xCam, y + 0.58, zCam)
    cam.position = V(target.x - 2.8, target.y + 8.9, target.z + 8.2)
  case let name where name.hasPrefix("route-"):
    target = V(xCam + (name == "route-north" ? 0 : 1), 0.72, zCam)
    cam.position = V(target.x - 4.6, 8.25, target.z + 6.9)
  case "indoor", "separated", "encounter", "pressure":
    target = V(xCam, 0.85, zCam + 0.38)
    cam.position = V(target.x + 2.7, 7.9, target.z + 7.3)
  case "tank":
    target = V(0.5, 1.7 + max(0, y) * 0.18, 0.5)
    cam.position = V(-1.8, 4.8, 9.5)
  case "shore", "edge":
    target = V(xCam * 0.8 + 0.1, max(-1.5, y * 0.65 + 0.58), zCam * 0.82 + 0.09)
    cam.position = V(target.x + 4.5, 7.9, target.z + 6.7)
  case "chest":
    target = V((xCam + 5.5) * 0.5, 0.9, 0.5)
    cam.position = V(target.x - 2, 3.3, 5.9 + max(0, 3 - xCam) * 0.65)
  default:
    cam.position = V(xCam + 5.45, 4.85, zCam + 5.95)
  }
  cam.look(at: target, up: V(0, 1, 0), localFront: V(0, 0, -1))
  SCNTransaction.flush()
  let img = renderer.snapshot(
    atTime: t / 1000, with: NSSize(width: W, height: H), antialiasingMode: .multisampling2X)
  guard let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
  ctx.draw(cg, in: CGRect(x: 0, y: 0, width: W, height: H))
  NSGraphicsContext.current = gc
  overlay(f, t)
  NSGraphicsContext.current = nil
  FileHandle.standardOutput.write(
    Data(bytesNoCopy: ctx.data!, count: W * H * 4, deallocator: .none))
}
// Keep recorded time even when the renderer trails the server. Only positions
// and rotations interpolate. Inventory and block changes never arrive early.
let decoder = JSONDecoder()
var prior: Frame?
var time = 0.0
var complete = false
var endedOnDeath = false
// A regular trace file can still be growing during the test. Preserve
// partial lines and require the end marker, even in follow mode.
let follow = CommandLine.arguments.contains("--follow")
var pending = ""
var lastRead = ProcessInfo.processInfo.systemUptime
while true {
  guard let fragment = readLine(strippingNewline: false) else {
    if !follow || ProcessInfo.processInfo.systemUptime - lastRead > 30 { break }
    clearerr(stdin)
    Thread.sleep(forTimeInterval: 0.05)
    continue
  }
  lastRead = ProcessInfo.processInfo.systemUptime
  pending += fragment
  if !fragment.hasSuffix("\n") { continue }
  let line = String(pending.dropLast())
  pending = ""
  endedOnDeath = line == #"{"end":true,"event":"death"}"#
  if line == #"{"end":true}"# || endedOnDeath {
    complete = true
    break
  }
  guard let f = try? decoder.decode(Frame.self, from: Data(line.utf8)) else { exit(2) }
  if let a = prior {
    guard f.t >= a.t && f.t - a.t <= 1000 else { exit(2) }
    while time < f.t {
      autoreleasepool { draw(a, f, time) }
      time += 50
    }
  } else {
    time = f.t
  }
  update(f)
  prior = f
}
guard complete, let last = prior else { exit(2) }
draw(last, last, last.t)
if endedOnDeath {
  // Hold the last observed frame under a clearly marked terminal card.
  NSGraphicsContext.current = gc
  rect(24, 604, 1232, 95, 17, ink)
  text("死亡を検知　／　作業未完了", 50, 619, 26, orange, true)
  text("映像は直前の観測で停止しています", 51, 661, 17, paper, true)
  NSGraphicsContext.current = nil
  for _ in 0..<36 {
    FileHandle.standardOutput.write(
      Data(bytesNoCopy: ctx.data!, count: W * H * 4, deallocator: .none))
  }
}
