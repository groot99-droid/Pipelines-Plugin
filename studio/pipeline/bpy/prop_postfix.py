"""Blender headless: a raw Trellis GLB -> a game prop. Run by comfy_batch.py.

blender -b --factory-startup --python prop_postfix.py -- raw.glb out.glb sx sy sz stats.json [budget]

Joins the meshes, decimates to the triangle budget (default 80000), caps textures at 2K, turns it 90 degrees
about Z when its long side is on the other axis from size_m, scales it uniformly so its largest requested
side matches, puts its base at z=0 centred on the origin, and exports a GLB (Y-up, JPEG textures). Writes
stats.json with the triangle counts, the final dimensions and the problems it noticed.

Two fixes from the first run are kept: rotation_mode is set to XYZ before rotating (Trellis imports carry
a quaternion), and the view layer is updated before reading dimensions again.
"""
import json
import sys

import bpy
import mathutils

a = sys.argv[sys.argv.index("--") + 1:]
raw, out, size, stats_path = a[0], a[1], [float(v) for v in a[2:5]], a[5]
budget = int(a[6]) if len(a) > 6 else 80000

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=raw)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
obj = bpy.context.view_layer.objects.active
for o in list(bpy.context.scene.objects):
    if o is not obj and o.type != "MESH":
        bpy.data.objects.remove(o)
obj.parent = None
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

problems = []
tris_in = sum(len(p.vertices) - 2 for p in obj.data.polygons)
if tris_in > budget:
    m = obj.modifiers.new("dec", "DECIMATE")
    m.ratio = budget / tris_in
    bpy.ops.object.modifier_apply(modifier=m.name)
for img in bpy.data.images:
    if img.size[0] > 2048 or img.size[1] > 2048:
        f = 2048 / max(img.size)
        img.scale(int(img.size[0] * f), int(img.size[1] * f))
bpy.context.view_layer.update()

d = list(obj.dimensions)
sx, sy, _ = size
if (d[0] > d[1]) != (sx > sy) and abs(sx - sy) > 0.15 * max(sx, sy) and abs(d[0] - d[1]) > 0.15 * max(d[0], d[1]):
    obj.rotation_mode = "XYZ"
    obj.rotation_euler = (0, 0, 1.5707963)
    bpy.ops.object.transform_apply(rotation=True)
    bpy.context.view_layer.update()
    d = list(obj.dimensions)
    problems.append("rotated 90 deg about Z so its long side matches size_m")

ratios = [s / max(x, 1e-6) for s, x in zip(size, d)]
k = ratios[max(range(3), key=lambda i: size[i])]
if max(ratios) / min(ratios) > 1.35:
    problems.append("proportions differ from size_m (axis ratios " + ", ".join(f"{r / k:.2f}" for r in ratios)
                    + "); scaled uniformly so its largest requested side matches")
obj.scale = (k, k, k)
bpy.ops.object.transform_apply(scale=True)

bb = [obj.matrix_world @ mathutils.Vector(c) for c in obj.bound_box]
cx = (min(v.x for v in bb) + max(v.x for v in bb)) / 2
cy = (min(v.y for v in bb) + max(v.y for v in bb)) / 2
obj.location = (-cx, -cy, -min(v.z for v in bb))
bpy.ops.object.transform_apply(location=True)
bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
bpy.context.view_layer.update()
obj.name = obj.data.name = out.replace("\\", "/").rsplit("/", 1)[-1][:-4]
tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_image_format="JPEG", export_yup=True, use_selection=False)
json.dump({"triangles": tris, "triangles_raw": tris_in, "dimensions_m": [round(v, 3) for v in obj.dimensions],
           "problems": problems + ["front direction (-y) not checked by eye"]}, open(stats_path, "w"))
