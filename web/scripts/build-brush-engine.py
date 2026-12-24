"""Reads the owner's own brush files for build-brush-engine.mjs. Python standard library only.

    python -I build-brush-engine.py --pipeline <brushes/pipeline> --library <brushes/library> --out <empty folder> <pack> [<pack> ...]

Not meant to be run by hand. It opens every .brush and .brushset file under library/user/<pack>, and writes
one JSON file (brushes.json) and the shape, grain and stroke picture of each brush into --out. It never
writes into brushes/. A pack that library/sources.json does not record as the owner's own ("kind": "mine")
is refused before any of its files is opened.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pipeline", required=True)
    parser.add_argument("--library", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("packs", nargs="+")
    args = parser.parse_args()

    library = Path(args.library)
    sources = json.loads((library / "sources.json").read_text(encoding="utf-8"))
    mine = {p["id"] for p in sources.get("packs", []) if p.get("kind") == "mine"}
    refused = [p for p in args.packs if p not in mine]
    if refused:
        sys.exit(f"REFUSED: not the owner's own: {', '.join(refused)}")

    sys.dont_write_bytecode = True                      # nothing is written under brushes/
    sys.path.insert(0, args.pipeline)
    import brush_model
    import container
    import identity

    out = Path(args.out)

    def keep(data):
        if data is None:
            return None
        name = hashlib.sha256(data).hexdigest()
        path = out / name
        if not path.exists():
            path.write_bytes(data)
        return name

    brushes = {}
    for pack in args.packs:
        for path in sorted((library / "user" / pack).rglob("*")):
            if path.suffix.lower() not in (".brush", ".brushset"):
                continue
            data = container.read_path(path)
            if container.is_lfs_pointer(data):
                sys.exit(f"{pack}/{path.name} is a Git LFS pointer, not a brush file: run git lfs pull, or give --library")
            for item in container.read_any(data, path.name):
                folders = [b for _, b in item.brushes] if isinstance(item, container.BrushSet) else [item]
                for folder in folders:
                    brush_id = identity.brush_id(*container.identity_inputs(folder))
                    if brush_id in brushes:
                        continue
                    params = brush_model.decode(folder.archive).params
                    plain = {}
                    for key, form in params.items():
                        # A number stored in an unusual width comes wrapped; scalar() opens it.
                        value = form if isinstance(form, dict) and "points" in form else brush_model.scalar(form)
                        if isinstance(value, (bool, int, float, dict)):
                            plain[key] = value
                    entry = {"pack": pack, "params": plain}
                    names = container.texture_names(params)
                    for role, (image, source) in container.resolve_textures(folder, params).items():
                        entry[role] = {"source": source, "name": names[role], "file": keep(image),
                                       "texture": identity.texture_id(image) if image else None}
                    entry["picture"] = keep(folder.thumbnail)
                    brushes[brush_id] = entry
    (out / "brushes.json").write_text(json.dumps(brushes), encoding="utf-8")


main()
