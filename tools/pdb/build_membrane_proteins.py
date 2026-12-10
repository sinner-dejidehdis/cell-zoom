"""Build low-resolution surfaces of three transport proteins of the mitochondrial membranes.

  VDAC  - human VDAC1, PDB 2JK4 (Bayrhuber et al. 2008, PNAS, X-ray/NMR, 4.1 A); outer membrane.
  MCU   - human mitochondrial calcium uniporter holocomplex MCU4-EMRE4-MICU1-MICU2, PDB 6WDN
          (Fan et al. 2020, Nature, cryo-EM 3.2 A, low-Ca2+ state); inner membrane.
  ANT   - bovine ADP/ATP carrier AAC1 with carboxyatractyloside, PDB 1OKC (Pebay-Peyroula et al. 2003,
          Nature, X-ray 2.2 A, open to the intermembrane space); inner membrane. No human structure found.

Run:  python3 tools/pdb/build_membrane_proteins.py   (needs numpy and scikit-image)
Writes public/data/membrane-proteins.bin and .json. Each protein is in its own frame, in angstrom:
y = membrane normal (towards the matrix for MCU and ANT; for VDAC the sign is arbitrary, since which face
of VDAC points to the cytosol is not settled), origin on the membrane mid-plane, on the pore axis.

The mid-plane is found as the 30 A slab along the normal with the most exposed hydrophobic residues,
the usual "hydrophobic belt" estimate; it is approximate to a few angstrom.
"""

import gzip
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_respirasome  # noqa: E402
from build_respirasome import surface  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "tools" / "pdb" / "cache"
OUT = ROOT / "public" / "data"

HYDROPHOBIC = {"LEU", "ILE", "VAL", "PHE", "MET", "ALA", "TRP"}
POLAR = {"LYS", "ARG", "ASP", "GLU", "GLN", "ASN"}


def atoms_of(pdb_id):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"{pdb_id}.cif.gz"
    if not path.exists():
        urllib.request.urlretrieve(f"https://files.rcsb.org/download/{pdb_id}.cif.gz", path)
    header, out = [], []
    for line in gzip.open(path, "rt"):
        if line.startswith("_atom_site."):
            header.append(line.split(".", 1)[1].strip())
            continue
        if header and (line.startswith("ATOM") or line.startswith("HETATM")):
            f = dict(zip(header, line.split()))
            if f.get("label_alt_id", ".") not in (".", "A") or f.get("pdbx_PDB_model_num", "1") != "1":
                continue
            out.append({
                "het": f["group_PDB"] == "HETATM", "resn": f["label_comp_id"], "name": f["label_atom_id"],
                "chain": f["auth_asym_id"], "xyz": np.array([float(f["Cartn_x"]), float(f["Cartn_y"]), float(f["Cartn_z"])]),
            })
        elif header and out:
            break
    return out


def barrel_axis(ca):
    """Axis that makes the C-alpha atoms most nearly equidistant from it (for a beta barrel)."""
    c = ca.mean(axis=0)
    best, best_sd = None, 1e9
    for th in np.linspace(0, np.pi / 2, 91):
        for ph in np.linspace(0, 2 * np.pi, 181, endpoint=False):
            a = np.array([np.sin(th) * np.cos(ph), np.sin(th) * np.sin(ph), np.cos(th)])
            d = ca - c
            r = np.linalg.norm(d - np.outer(d @ a, a), axis=1)
            if r.std() < best_sd:
                best, best_sd = a, r.std()
    return best


def long_axis(ca):
    _, vecs = np.linalg.eigh(np.cov((ca - ca.mean(axis=0)).T))
    return vecs[:, 2]


def midplane(cas, resn, axis, origin):
    """Offset along `axis` of the 30 A slab richest in exposed hydrophobic residues."""
    d = cas - origin
    h = d @ axis
    r = np.linalg.norm(d - np.outer(h, axis), axis=1)
    exposed = r > np.median(r)
    score = np.array([1 if n in HYDROPHOBIC else -1 if n in POLAR else 0 for n in resn])
    best, best_s = 0.0, -1e9
    for c in np.arange(h.min(), h.max(), 1.0):
        s = score[exposed & (np.abs(h - c) < 15)].sum()
        if s > best_s:
            best, best_s = c, s
    return best


def frame(atoms, axis, toward, axis_chains):
    """Rows of a rotation taking `axis` (signed so `toward` is on +y) to y; origin on the mid-plane."""
    prot = [a for a in atoms if not a["het"]]
    ca = np.array([a["xyz"] for a in prot if a["name"] == "CA" and a["chain"] in axis_chains])
    resn = [a["resn"] for a in prot if a["name"] == "CA" and a["chain"] in axis_chains]
    origin = ca.mean(axis=0)
    if toward is not None and np.dot(toward - origin, axis) < 0:
        axis = -axis
    origin = origin + axis * midplane(ca, resn, axis, origin)
    x = np.cross(axis, [0, 0, 1.0] if abs(axis[2]) < 0.9 else [1.0, 0, 0])
    x /= np.linalg.norm(x)
    z = np.cross(x, axis)
    return np.stack([x, axis, z]), origin


def main() -> None:
    proteins = []

    vdac = atoms_of("2JK4")
    ca = np.array([a["xyz"] for a in vdac if a["name"] == "CA"])
    R, o = frame(vdac, barrel_axis(ca), None, {"A"})
    proteins.append(("VDAC", "2JK4", [("VDAC1", [a for a in vdac if not a["het"]])], R, o))

    mcu = atoms_of("6WDN")
    mcu_ca = np.array([a["xyz"] for a in mcu if a["name"] == "CA" and a["chain"] in "CEGI"])
    micu = np.array([a["xyz"] for a in mcu if a["chain"] in "AB"]).mean(axis=0)
    ax = long_axis(mcu_ca)
    # MICU1/MICU2 sit in the intermembrane space, so the matrix is on the far side from them.
    R, o = frame(mcu, ax, mcu_ca.mean(axis=0) - (micu - mcu_ca.mean(axis=0)), set("CEGIDFHJ"))
    proteins.append(("MCU", "6WDN", [
        ("MCU-EMRE", [a for a in mcu if not a["het"] and a["chain"] in "CEGIDFHJ"]),
        ("MICU1-MICU2", [a for a in mcu if not a["het"] and a["chain"] in "AB"]),
    ], R, o))

    ant = atoms_of("1OKC")
    ant_ca = np.array([a["xyz"] for a in ant if a["name"] == "CA"])
    catr = np.array([a["xyz"] for a in ant if a["resn"] == "CXT"]).mean(axis=0)
    ax = long_axis(ant_ca)
    # Carboxyatractyloside binds from the intermembrane-space side, so the matrix is on the other side.
    R, o = frame(ant, ax, ant_ca.mean(axis=0) - (catr - ant_ca.mean(axis=0)), {"A"})
    proteins.append(("ANT", "1OKC", [("AAC1", [a for a in ant if not a["het"]])], R, o))

    buf = bytearray()
    meta = {"units": "angstrom", "proteins": []}
    for name, pdb, parts, R, o in proteins:
        entry = {"name": name, "pdbId": pdb, "parts": []}
        allp = []
        for pname, atoms in parts:
            pts = (np.array([a["xyz"] for a in atoms]) - o) @ R.T
            allp.append(pts)
            # VDAC is drawn thousands of times, so its surface is computed on a coarser grid.
            build_respirasome.GRID = 8.0 if name == "VDAC" else 6.0
            verts, faces, _ = surface(pts)
            part = {"name": pname, "atoms": len(pts), "vertexOffset": len(buf), "vertexCount": len(verts)}
            buf += verts.astype("<f4").tobytes()
            part["indexOffset"] = len(buf)
            part["indexCount"] = int(faces.size)
            buf += faces.astype("<u4").tobytes()
            entry["parts"].append(part)
        allp = np.concatenate(allp)
        r = np.linalg.norm(allp[:, [0, 2]], axis=1)
        entry["bounds"] = {"min": [round(float(v), 1) for v in allp.min(axis=0)], "max": [round(float(v), 1) for v in allp.max(axis=0)]}
        entry["footprintRadius"] = round(float(np.percentile(r[np.abs(allp[:, 1]) < 15], 95)), 1)
        meta["proteins"].append(entry)
        tris = sum(p["indexCount"] for p in entry["parts"]) // 3
        print(name, pdb, entry["bounds"], "footprint r", entry["footprintRadius"], "A,", tris, "triangles")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "membrane-proteins.bin").write_bytes(bytes(buf))
    (OUT / "membrane-proteins.json").write_text(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main()
