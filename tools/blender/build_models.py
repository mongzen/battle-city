"""
BRICKFRONT ONLINE: builds every 3D model of the game in Blender and exports one GLB.

    python3 tools/blender/build_models.py              # needs `pip install bpy` (Python 3.11-3.13)
    blender -b -P tools/blender/build_models.py        # or with Blender 4.2+ installed
    ... -- --out client/public/models --blend          # also save brickfront.blend to open in Blender

Output: client/public/models/brickfront.glb. The game finds models by node name:
  Tank_<kind>          (empty) with children Tank_<kind>_paint (tinted in game) and Tank_<kind>_body
  BrickCell, SteelCell one terrain cell (0.25 x 0.25 tiles); the game instances them
  Tree_A/B/C, Bush     forest; Beacon, Beacon_crystal, Beacon_rubble; Shell
  Ground (grey, tinted grass/sand in game), Border, Outer (tinted too), Props

1 unit = one 16px tile. The field spans x 0..13 and Blender y 0..-13 (glTF z 0..13).
Tanks face +Y in Blender, which is -z ("up" on the field) in the game.
Colours are vertex colours (attribute "Col"), so every model is a single cheap material.
The script is idempotent: it starts from an empty file every run.
"""
import math
import os
import random
import sys

import bpy  # noqa: I001  (bpy must come first: it provides bmesh and mathutils)
import bmesh
from mathutils import Matrix, Vector, noise

GRID = 13
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(argv[argv.index('--out') + 1]) if '--out' in argv else os.path.join(HERE, '..', '..', 'client', 'public', 'models')
SAVE_BLEND = '--blend' in argv

bpy.ops.wm.read_factory_settings(use_empty=True)
random.seed(7)


# ---------------------------------------------------------------- colours
def lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def col(h, k=1.0):
    """'#rrggbb' (sRGB) times k -> linear RGBA for the vertex colour layer."""
    h = h.lstrip('#')
    return tuple(lin(min(1.0, int(h[i:i + 2], 16) / 255 * k)) for i in (0, 2, 4)) + (1.0,)


def jit(h, amt=0.08):
    return col(h, 1 + random.uniform(-amt, amt))


# ---------------------------------------------------------------- materials
def make_material(name, rough=0.8, metal=0.0, emit=None, alpha=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    attr = nt.nodes.new('ShaderNodeVertexColor')
    attr.layer_name = 'Col'
    nt.links.new(attr.outputs['Color'], bsdf.inputs['Base Color'])
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emit:
        bsdf.inputs['Emission Color'].default_value = col(emit)
        bsdf.inputs['Emission Strength'].default_value = 1.5
    return m


MAT = make_material('VCol')
MAT_PAINT = make_material('Paint', rough=0.6, metal=0.15)
MAT_METAL = make_material('Metal', rough=0.45, metal=0.6)
MAT_GLOW = make_material('Glow', rough=0.2, emit='#59f0d0')


# ---------------------------------------------------------------- mesh builder
class Mesh:
    """Collects coloured primitives into one bmesh."""

    def __init__(self):
        self.bm = bmesh.new()
        self.bm.loops.layers.float_color.new('Col')
        self._tmp = bpy.data.meshes.new('_tmp')

    def _add(self, build, color, bevel=0.0, segs=1, warp=None):
        part = bmesh.new()
        layer = part.loops.layers.float_color.new('Col')
        build(part)
        if warp:
            for v in part.verts:
                v.co = warp(v.co)
        if bevel > 0:
            bmesh.ops.bevel(part, geom=list(part.edges), offset=bevel, segments=segs, affect='EDGES', profile=0.5, clamp_overlap=True)
        for f in part.faces:
            c = color(f) if callable(color) else color
            for lp in f.loops:
                lp[layer] = c
        part.to_mesh(self._tmp)
        part.free()
        self.bm.from_mesh(self._tmp)
        return self

    def box(self, size, pos, color, bevel=0.0, rot=(0, 0, 0), taper=None, segs=1):
        """Box of size (x,y,z) centred at pos. taper=(dy_top_front, dx_top) pulls top verts in."""
        M = Matrix.Translation(pos) @ euler(rot) @ Matrix.Diagonal((*size, 1))

        def build(b):
            bmesh.ops.create_cube(b, size=1.0)
            if taper:
                for v in b.verts:
                    if v.co.z > 0:
                        if v.co.y > 0:
                            v.co.y -= taper[0] / size[1]
                        if len(taper) > 2 and v.co.y < 0:
                            v.co.y += taper[2] / size[1]
                        v.co.x *= 1 - taper[1]
            bmesh.ops.transform(b, matrix=M, verts=b.verts)

        return self._add(build, color, bevel, segs)

    def cyl(self, r1, r2, depth, pos, color, segs=8, rot=(0, 0, 0), bevel=0.0):
        """Cylinder/cone along local Z, centred at pos."""
        M = Matrix.Translation(pos) @ euler(rot)

        def build(b):
            bmesh.ops.create_cone(b, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth, matrix=M)

        return self._add(build, color, bevel)

    def ico(self, r, pos, color, sub=1, scale=(1, 1, 1), rough=0.0, seed=0):
        M = Matrix.Translation(pos) @ Matrix.Diagonal((*scale, 1))

        def build(b):
            bmesh.ops.create_icosphere(b, subdivisions=sub, radius=r)
            if rough:
                for v in b.verts:
                    v.co *= 1 + rough * noise.noise(v.co * 6 + Vector((seed, seed * 2, 0)))
            bmesh.ops.transform(b, matrix=M, verts=b.verts)

        return self._add(build, color)

    def finish(self, name, mat=MAT, parent=None, coll=None):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        bpy.data.meshes.remove(self._tmp)
        me.color_attributes.active_color_name = 'Col'
        me.materials.append(mat)
        obj = bpy.data.objects.new(name, me)
        (coll or bpy.context.scene.collection).objects.link(obj)
        if parent:
            obj.parent = parent
        return obj


def euler(rot):
    return Matrix.Rotation(rot[2], 4, 'Z') @ Matrix.Rotation(rot[1], 4, 'Y') @ Matrix.Rotation(rot[0], 4, 'X')


def empty(name, coll=None, loc=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    e.location = loc
    (coll or bpy.context.scene.collection).objects.link(e)
    return e


def collection(name):
    c = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(c)
    return c


C_TANKS, C_TERRAIN, C_NATURE, C_PROPS, C_ENV = (collection(n) for n in ('Tanks', 'Terrain', 'Nature', 'Props', 'Env'))

# ---------------------------------------------------------------- tanks
X90 = (-math.pi / 2, 0, 0)  # turns a Z cylinder to point along +Y (forward)
TRACK = '#2a2d35'
WHEEL = '#4b505c'
STEEL = '#3b3f48'

TANKS = {
    #          W     L     tw    th    hh    tr    th_t  ty     br     bl    extras
    'player': (0.86, 0.92, 0.20, 0.20, 0.15, 0.22, 0.13, -0.04, 0.042, 0.46, {'lights': True, 'segs': 8}),
    'basic':  (0.84, 0.90, 0.20, 0.19, 0.14, 0.20, 0.12, -0.03, 0.038, 0.42, {'segs': 6}),
    'fast':   (0.74, 0.86, 0.16, 0.16, 0.12, 0.16, 0.10, -0.06, 0.030, 0.50, {'antenna': True, 'segs': 8, 'slope': 0.12}),
    'power':  (0.90, 0.94, 0.22, 0.20, 0.16, 0.25, 0.15, -0.05, 0.034, 0.48, {'twin': True, 'segs': 8}),
    'armor':  (0.96, 0.98, 0.24, 0.22, 0.18, 0.27, 0.16, -0.06, 0.056, 0.40, {'skirts': True, 'segs': 6, 'spare': True}),
}


def build_tank(kind, W, L, tw, th, hh, tr, tht, ty, br, bl, ex):
    root = empty(f'Tank_{kind}', C_TANKS)
    paint, body = Mesh(), Mesh()
    lo = 0.02  # tracks float a hair above the ground
    for s in (-1, 1):
        x = s * (W / 2 - tw / 2)
        body.box((tw, L, th), (x, 0, lo + th / 2), col(TRACK), bevel=0.05, segs=2)
        # tread ridges on top and wheels on the outer side
        n = 7
        for i in range(n):
            y = -L / 2 + 0.08 + i * (L - 0.16) / (n - 1)
            body.box((tw + 0.01, 0.03, 0.016), (x, y, lo + th + 0.004), col('#1d1f25'))
        for i in range(4):
            y = -L / 2 + 0.16 + i * (L - 0.32) / 3
            body.cyl(th * 0.34, th * 0.34, 0.03, (x + s * (tw / 2 + 0.005), y, lo + th * 0.42), col(WHEEL), segs=8, rot=(0, math.pi / 2, 0))
        # fender (paint, darker)
        paint.box((tw + 0.03, L * 0.96, 0.025), (x, 0, lo + th + 0.02), col('#bfbfbf'), bevel=0.008)
        if ex.get('skirts'):
            paint.box((0.035, L * 0.8, th * 0.75), (s * (W / 2 + 0.02), 0, lo + th * 0.55), col('#d0d0d0'), bevel=0.01)
            for i in range(3):
                paint.box((0.04, 0.02, th * 0.6), (s * (W / 2 + 0.03), -L * 0.3 + i * L * 0.3, lo + th * 0.55), col('#a8a8a8'))
    # hull with a sloped front (glacis)
    hw = W - 2 * tw + 0.08
    hz = lo + th * 0.55
    paint.box((hw, L * 0.88, hh), (0, 0, hz + hh / 2), col('#e8e8e8'), bevel=0.02, taper=(ex.get('slope', 0.08), 0.0, 0.03))
    # engine deck at the back
    paint.box((hw * 0.7, L * 0.22, 0.03), (0, -L * 0.3, hz + hh + 0.012), col('#b8b8b8'), bevel=0.006)
    for i in range(3):
        body.box((hw * 0.6, 0.015, 0.008), (0, -L * 0.36 + i * 0.05, hz + hh + 0.03), col('#202228'))
    # turret
    tz = hz + hh
    paint.cyl(tr, tr * 0.82, tht, (0, ty, tz + tht / 2), col('#f4f4f4'), segs=ex['segs'], bevel=0.012)
    paint.box((tr * 0.9, 0.08, tht * 0.7), (0, ty + tr * 0.85, tz + tht * 0.45), col('#d6d6d6'), bevel=0.01)  # mantlet
    body.cyl(tr * 0.32, tr * 0.3, 0.03, (-tr * 0.3, ty - tr * 0.25, tz + tht + 0.01), col('#2a2c33'), segs=8)  # hatch
    # barrel(s)
    bz = tz + tht * 0.5
    offs = (-0.065, 0.065) if ex.get('twin') else (0,)
    for ox in offs:
        start = ty + tr * 0.85
        body.cyl(br, br * 0.92, bl, (ox, start + bl / 2, bz), col(STEEL), segs=8, rot=X90)
        body.cyl(br * 1.45, br * 1.45, 0.07, (ox, start + bl - 0.02, bz), col('#2c2f36'), segs=8, rot=X90)  # muzzle
    if ex.get('antenna'):
        body.cyl(0.008, 0.004, 0.42, (tr * 0.5, ty - tr * 0.5, tz + tht + 0.21), col('#1f2127'), segs=4)
        body.ico(0.018, (tr * 0.5, ty - tr * 0.5, tz + tht + 0.42), col('#ff5a4a'), sub=0)
    if ex.get('lights'):
        for s in (-1, 1):
            body.box((0.06, 0.03, 0.035), (s * hw * 0.36, L * 0.44, hz + hh * 0.6), col('#ffe9a8'))
    if ex.get('spare'):
        body.box((hw * 0.8, 0.05, 0.06), (0, -L * 0.46, hz + hh * 0.5), col(TRACK), bevel=0.01)
    paint.finish(f'Tank_{kind}_paint', MAT_PAINT, root, C_TANKS)
    body.finish(f'Tank_{kind}_body', MAT_METAL, root, C_TANKS)
    return root


for i, (k, spec) in enumerate(TANKS.items()):
    build_tank(k, *spec).location = (-4 - i * 1.4, 2, 0)  # parked off-field in the .blend; the game resets it

# ---------------------------------------------------------------- terrain cells
CELL = 0.25
BRICKS = ['#b5523b', '#a84a35', '#c0603f', '#9e4431', '#b8583c']
brick = Mesh()
brick.box((0.232, 0.232, 0.47), (0, 0, 0.235), col('#8f7f6c'))  # mortar core, a little lower so the top shows bricks
course = 0.125
for k in range(4):
    z = k * course + course / 2
    if k % 2 == 0:
        brick.box((CELL - 0.012, CELL - 0.006, course - 0.014), (0, 0, z), jit(random.choice(BRICKS)), bevel=0.01)
    else:
        for sx in (-1, 1):
            brick.box((CELL / 2 - 0.012, CELL - 0.006, course - 0.014), (sx * CELL / 4, 0, z), jit(random.choice(BRICKS)), bevel=0.01)
brick.finish('BrickCell', MAT, None, C_TERRAIN).location = (-2, -1, 0)

steel = Mesh()
steel.box((0.244, 0.244, 0.54), (0, 0, 0.27), col('#7d8798'), bevel=0.02, segs=2)
steel.box((0.19, 0.19, 0.03), (0, 0, 0.545), col('#a6b0c0'), bevel=0.01)
steel.cyl(0.026, 0.02, 0.025, (0, 0, 0.57), col('#d0d6e0'), segs=6)
steel.finish('SteelCell', MAT_METAL, None, C_TERRAIN).location = (-2, -2, 0)

# ---------------------------------------------------------------- nature
GREENS = ['#3f8f3a', '#4fa244', '#367a33', '#5aa84a']


def tree_round(m, x=0, y=0, s=1.0, seed=0):
    m.cyl(0.07 * s, 0.05 * s, 0.6 * s, (x, y, 0.3 * s), col('#6b4a2f'), segs=6)
    for (dx, dy, dz, r) in ((0, 0, 0.88, 0.44), (0.2, 0.12, 1.08, 0.32), (-0.18, -0.12, 1.02, 0.31), (0.05, -0.2, 0.78, 0.3)):
        m.ico(r * s, (x + dx * s, y + dy * s, dz * s), jit(random.choice(GREENS), 0.1), sub=1, rough=0.18, seed=seed + dz)


def tree_pine(m, x=0, y=0, s=1.0):
    m.cyl(0.06 * s, 0.05 * s, 0.4 * s, (x, y, 0.2 * s), col('#5e4129'), segs=6)
    for i, (r, z) in enumerate(((0.5, 0.55), (0.4, 0.88), (0.27, 1.18))):
        m.cyl(r * s, 0.02, 0.5 * s, (x, y, z * s), jit('#2f7a3c' if i % 2 else '#368a45', 0.08), segs=7, rot=(0, 0, i * 0.4))


def bush(m, x=0, y=0, s=1.0, seed=0):
    for i in range(5):
        a = i * 1.3 + seed
        m.ico((0.2 + 0.05 * (i % 2)) * s, (x + math.cos(a) * 0.2 * s, y + math.sin(a) * 0.2 * s, 0.22 * s), jit(random.choice(GREENS), 0.1), sub=1, rough=0.15, seed=seed + i)


NATURE = (
    ('Tree_A', lambda m: tree_round(m, seed=1)),
    ('Tree_B', lambda m: tree_pine(m)),
    ('Tree_C', lambda m: (tree_round(m, s=0.85, seed=3), bush(m, 0.3, -0.25, 0.7, 2))),
    ('Bush', lambda m: bush(m, seed=5)),
)
for i, (name, fn) in enumerate(NATURE):
    m = Mesh()
    fn(m)
    m.finish(name, MAT, None, C_NATURE).location = (-2, -4 - i * 1.5, 0)

# ---------------------------------------------------------------- beacon
b = Mesh()
b.cyl(0.5, 0.48, 0.08, (0, 0, 0.04), col('#4a5168'), segs=6, bevel=0.01)
b.cyl(0.42, 0.38, 0.1, (0, 0, 0.13), col('#5d6681'), segs=6, bevel=0.01)
for i in range(6):
    a = i * math.pi / 3 + math.pi / 6
    b.box((0.06, 0.06, 0.34), (math.cos(a) * 0.36, math.sin(a) * 0.36, 0.35), col('#8a94ad'), bevel=0.01)
    b.box((0.08, 0.08, 0.04), (math.cos(a) * 0.36, math.sin(a) * 0.36, 0.54), col('#59f0d0'))
beacon = b.finish('Beacon', MAT, None, C_PROPS)
beacon.location = (-6, -8, 0)
cr = Mesh()
cr.cyl(0.26, 0.0, 0.5, (0, 0, 0.25), col('#7dffe3'), segs=6)
cr.cyl(0.0, 0.26, 0.32, (0, 0, -0.16), col('#3fd6b6'), segs=6)
crystal = cr.finish('Beacon_crystal', MAT_GLOW, beacon, C_PROPS)
crystal.location = (0, 0, 0.75)
rb = Mesh()
for i in range(7):
    a = i * 0.9
    rb.ico(0.09 + 0.03 * (i % 3), (math.cos(a) * 0.25, math.sin(a) * 0.25, 0.22), col('#4f566b' if i % 2 else '#3fd6b6', 0.8 if i % 2 else 0.6), sub=0, scale=(1, 0.8, 1.4), rough=0.3, seed=i)
rubble = rb.finish('Beacon_rubble', MAT, beacon, C_PROPS)

# ---------------------------------------------------------------- shell
sh = Mesh()
sh.cyl(0.045, 0.045, 0.12, (0, 0, 0), col('#d9b45a'), segs=8, rot=X90)
sh.cyl(0.045, 0.0, 0.09, (0, 0.105, 0), col('#ffe6a0'), segs=8, rot=X90)
sh.finish('Shell', MAT_METAL, None, C_PROPS).location = (-6, -10, 0.3)

# ---------------------------------------------------------------- ground, border, surroundings
# Ground: a field-sized grid with grey vertex colours (light noise + a soft tile checker).
# The game tints it green or sand, so one mesh serves every stage.
g = bmesh.new()
gl = g.loops.layers.float_color.new('Col')
N = GRID * 2
bmesh.ops.create_grid(g, x_segments=N, y_segments=N, size=GRID / 2)
bmesh.ops.translate(g, verts=g.verts, vec=(GRID / 2, -GRID / 2, 0))
for f in g.faces:
    c = f.calc_center_median()
    tx, ty = int(c.x), int(-c.y)
    v = 0.86 + 0.08 * noise.noise(Vector((c.x * 0.7, c.y * 0.7, 0.5))) + (0.03 if (tx + ty) % 2 else 0) + random.uniform(-0.025, 0.025)
    for lp in f.loops:
        lp[gl] = (lin(v), lin(v), lin(v), 1)
me = bpy.data.meshes.new('Ground')
g.to_mesh(me)
g.free()
me.color_attributes.active_color_name = 'Col'
me.materials.append(MAT)
C_ENV.objects.link(bpy.data.objects.new('Ground', me))

# Border: a low wall of irregular stones around the field.
bd = Mesh()
STONES = ['#7c818e', '#6d7280', '#8a8f9b', '#757a86']


def stone_run(x0, y0, x1, y1, depth):
    length = math.hypot(x1 - x0, y1 - y0)
    ang = math.atan2(y1 - y0, x1 - x0)
    t = 0
    while t < length:
        w = min(length - t, random.uniform(0.45, 0.8))
        cx = x0 + math.cos(ang) * (t + w / 2)
        cy = y0 + math.sin(ang) * (t + w / 2)
        h = random.uniform(0.3, 0.42)
        bd.box((w - 0.03, depth, h), (cx, cy, h / 2), jit(random.choice(STONES), 0.06), bevel=0.05, rot=(0, 0, ang), taper=(0, 0.08))
        t += w


m_ = 0.55
stone_run(-m_, m_ / 2, GRID + m_, m_ / 2, m_)
stone_run(-m_, -GRID - m_ / 2, GRID + m_, -GRID - m_ / 2, m_)
stone_run(-m_ / 2, 0, -m_ / 2, -GRID, m_)
stone_run(GRID + m_ / 2, 0, GRID + m_ / 2, -GRID, m_)
bd.finish('Border', MAT, None, C_ENV)

# Outer: rolling land around the field (grey too, tinted in game), rising away from the field.
X0, X1, Y0, Y1 = -18, GRID + 18, 14, -GRID - 10  # Blender y: top (far) is positive


def outer_h(x, y):
    dx = max(-m_ * 1.2 - x, x - GRID - m_ * 1.2, 0)
    dy = max(y - m_ * 1.2, -GRID - m_ * 1.2 - y, 0)
    d = math.hypot(dx, dy)
    k = min(1.0, d / 3)
    return -0.02 + d * 0.06 + k * (0.35 * noise.noise(Vector((x * 0.18, y * 0.18, 1.3))) + 0.15)


o = bmesh.new()
ol = o.loops.layers.float_color.new('Col')
step = 0.75
nx, ny = int((X1 - X0) / step), int((Y0 - Y1) / step)
verts = [[o.verts.new((X0 + i * step, Y0 - j * step, 0)) for i in range(nx + 1)] for j in range(ny + 1)]
for row in verts:
    for v in row:
        v.co.z = outer_h(v.co.x, v.co.y)
for j in range(ny):
    for i in range(nx):
        q = (verts[j][i], verts[j + 1][i], verts[j + 1][i + 1], verts[j][i + 1])  # counter-clockwise from above
        cx = sum(v.co.x for v in q) / 4
        cy = sum(v.co.y for v in q) / 4
        if -0.2 < cx < GRID + 0.2 and -GRID - 0.2 < cy < 0.2:
            continue  # the field has its own ground
        f = o.faces.new(q)
        v = 0.72 + 0.1 * noise.noise(Vector((cx * 0.3, cy * 0.3, 4))) + random.uniform(-0.03, 0.03)
        for lp in f.loops:
            lp[ol] = (lin(v), lin(v), lin(v), 1)
me = bpy.data.meshes.new('Outer')
o.to_mesh(me)
o.free()
me.color_attributes.active_color_name = 'Col'
me.materials.append(MAT)
C_ENV.objects.link(bpy.data.objects.new('Outer', me))

# Props outside the field: trees, rocks, tank traps up top, sandbags and crates down by the players.
pr = Mesh()


def outside(x, y, margin):
    return x < -margin or x > GRID + margin or y > margin or y < -GRID - margin


placed = 0
tries = 0
while placed < 70 and tries < 3000:
    tries += 1
    x, y = random.uniform(X0 + 1, X1 - 1), random.uniform(Y1 + 1, Y0 - 1)
    if not outside(x, y, 1.4):
        continue
    z = outer_h(x, y)
    r = random.random()
    s = random.uniform(0.8, 1.3)
    sub = Mesh()  # build at origin, then lift onto the ground
    if r < 0.4:
        tree_round(sub, s=s, seed=placed)
    elif r < 0.7:
        tree_pine(sub, s=s)
    elif r < 0.85:
        bush(sub, s=s, seed=placed)
    else:
        sub.ico(0.35 * s, (0, 0, 0.12), jit('#7d8290', 0.12), sub=1, scale=(1.2, 1, 0.7), rough=0.25, seed=placed)
    bmesh.ops.translate(sub.bm, verts=sub.bm.verts, vec=(x, y, z - 0.02))
    sub.bm.to_mesh(sub._tmp)
    pr.bm.from_mesh(sub._tmp)
    sub.bm.free()
    bpy.data.meshes.remove(sub._tmp)
    placed += 1

# tank traps across the top edge (where enemies come from)
for i in range(9):
    x = 0.8 + i * 1.45 + random.uniform(-0.2, 0.2)
    y = 1.35 + random.uniform(-0.1, 0.25)
    z = outer_h(x, y)
    for a in range(3):
        pr.box((0.07, 0.07, 0.5), (x, y, z + 0.2), col('#5a5e68'), rot=(0.7 if a == 0 else 0, 0.7 if a == 1 else -0.7 if a == 2 else 0, a * 1.05))
# sandbags and crates at the bottom (the players' side)
for side in (0, 1):
    cx = 2.2 if side == 0 else GRID - 2.2
    for i in range(7):
        a = math.pi * (0.15 + 0.7 * i / 6)
        x, y = cx + math.cos(a) * 1.3, -GRID - 1.25 - math.sin(a) * 0.35
        for lvl in range(2):
            pr.box((0.42, 0.24, 0.13), (x, y, outer_h(x, y) + 0.07 + lvl * 0.12), jit('#b9a476', 0.08), bevel=0.05, rot=(0, 0, -a + math.pi / 2 + lvl * 0.2))
for (x, y) in ((-1.4, -GRID + 1.2), (-1.6, -GRID + 0.3), (GRID + 1.5, -GRID + 0.8), (GRID + 1.3, -2.0), (-1.3, -3.5)):
    pr.box((0.5, 0.5, 0.5), (x, y, outer_h(x, y) + 0.25), jit('#9b6b3d', 0.06), bevel=0.03, rot=(0, 0, random.uniform(0, 1)))
    pr.box((0.52, 0.06, 0.52), (x, y, outer_h(x, y) + 0.25), col('#6e4a28'), rot=(0, 0, 0.785))
pr.finish('Props', MAT, None, C_ENV)

# ---------------------------------------------------------------- export
os.makedirs(OUT, exist_ok=True)
path = os.path.join(OUT, 'brickfront.glb')
kw = dict(filepath=path, export_format='GLB', export_apply=True, export_yup=True, export_extras=False, export_cameras=False, export_lights=False)
try:
    bpy.ops.export_scene.gltf(**kw, export_vertex_color='MATERIAL')
except TypeError:
    bpy.ops.export_scene.gltf(**kw)
print('wrote', path, os.path.getsize(path) // 1024, 'KB')
if SAVE_BLEND:
    bp = os.path.join(HERE, 'brickfront.blend')
    bpy.ops.wm.save_as_mainfile(filepath=bp)
    print('wrote', bp)
