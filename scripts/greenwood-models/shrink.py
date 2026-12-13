"""Web copy of a dressed model: textures at 1024 px, WEBP.
blender -b --factory-startup --python shrink.py -- <in.glb> <out.glb>"""
import bpy, sys
src, dst = sys.argv[sys.argv.index("--") + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
for im in bpy.data.images:
    if im.size[0] > 1024:
        im.scale(1024, int(im.size[1] * 1024 / im.size[0]))
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_skins=True, export_image_format="WEBP",
                          export_morph=True)
