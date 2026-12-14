"""Build the data for the insulin granule and the insulin hexamer levels.

Sources (RCSB PDB):
  1MSO  T6 human insulin hexamer with two Zn2+, X-ray 1.0 A. Smith GD, Pangborn WA, Blessing RH (2003)
        Acta Cryst D 59:474. doi:10.1107/S0907444902023685. Space group R3 (hexagonal setting
        a = b = 81.286 A, c = 33.714 A); the asymmetric unit is one insulin dimer (chains A,B and C,D),
        and the hexamer is made by the crystal's 3-fold axis (REMARK 350 BIOMT).
  6XPE  Human zinc transporter ZnT8 (SLC30A8) with zinc, outward-facing, cryo-EM 4.1 A.
        Xue J, Xie T, Zeng W, Jiang Y, Bai XC (2020) eLife 9:e58823. doi:10.7554/eLife.58823
  6WM2  Human V-ATPase, state 1, cryo-EM 3.1 A. Wang L, Wu D, Robinson CV, Wu H, Fu TM (2020)
        Mol Cell 80:501. doi:10.1016/j.molcel.2020.09.029. The Legionella effector SidK that was
        used to purify it (entity 8) is left out.

Run:  python3 tools/pdb/build_granule.py   (needs numpy and scikit-image)
Writes
  public/data/insulin-hexamer.json  every heavy atom of the hexamer (angstrom, file frame: 3-fold axis
                                    along z, hexamer centre at the origin), bonds, the Zn sites and the
                                    contacts computed below, and the crystal lattice vectors;
  public/data/granule-proteins.bin/.json  low-resolution surfaces: the hexamer (to pack the granule core),
                                    ZnT8 and V-ATPase, each membrane protein in a membrane frame
                                    (y = membrane normal towards the cytosol, origin on the mid-plane).
"""

import gzip
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_respirasome  # noqa: E402
from build_membrane_proteins import long_axis, midplane  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "tools" / "pdb" / "cache"
OUT = ROOT / "public" / "data"

HBOND = 3.4      # N/O ... N/O distance counted as a hydrogen bond, angstrom
CONTACT = 4.0    # heavy-atom distance counted as a contact, angstrom
COVALENT = 1.95  # bond cut-off between heavy atoms (S-S is 2.0-2.1, handled separately)


def read_pdb(path):
    """1MSO in PDB format: heavy atoms (first alternate location only), waters, Zn, BIOMT, SCALE."""
    atoms, waters, zinc, biomt, scale = [], [], [], {}, []
    for line in open(path):
        rec = line[:6]
        if line.startswith("REMARK 350   BIOMT"):
            row, op = int(line[18]), int(line[19:23])
            biomt.setdefault(op, np.zeros((3, 4)))[row - 1] = [float(v) for v in line[23:].split()[:4]]
        elif rec.startswith("SCALE"):
            scale.append([float(v) for v in line[10:].split()[:3]])
        elif rec in ("ATOM  ", "HETATM"):
            alt = line[16]
            if alt not in (" ", "A"):
                continue
            el = line[76:78].strip()
            if el == "H":
                continue
            a = {"name": line[12:16].strip(), "resn": line[17:20].strip(), "chain": line[21],
                 "resi": int(line[22:26]), "el": el, "xyz": np.array([float(line[30:38]), float(line[38:46]), float(line[46:54])])}
            if a["resn"] == "HOH":
                waters.append(a)
            elif a["resn"] == "ZN":
                zinc.append(a)
            elif rec == "ATOM  ":
                atoms.append(a)
    return atoms, waters, zinc, [biomt[k] for k in sorted(biomt)], np.array(scale)


def apply(op, xyz):
    return xyz @ op[:, :3].T + op[:, 3]


def build_hexamer():
    atoms, waters, zinc, ops, scale = read_pdb(CACHE / "1MSO.pdb")
    # Monomer m = 2*op + (0 for chains A,B; 1 for chains C,D). A and C are insulin A chains, B and D B chains.
    hexa = []
    for k, op in enumerate(ops):
        for a in atoms:
            mono = 2 * k + (0 if a["chain"] in "AB" else 1)
            hexa.append({**a, "xyz": apply(op, a["xyz"]), "mono": mono, "dimer": k, "ab": "A" if a["chain"] in "AC" else "B"})
    pos = np.array([a["xyz"] for a in hexa])
    n = len(hexa)

    # Bonds: by distance inside a monomer, plus disulfides (S-S up to 2.2 A).
    bonds = []
    mono = np.array([a["mono"] for a in hexa])
    el = np.array([a["el"] for a in hexa])
    for m in range(6):
        idx = np.where(mono == m)[0]
        P = pos[idx]
        d = np.linalg.norm(P[:, None] - P[None, :], axis=2)
        for i, j in zip(*np.where(np.triu(d, 1) > 0)):
            lim = 2.2 if el[idx[i]] == "S" and el[idx[j]] == "S" else COVALENT
            if d[i, j] < lim:
                bonds.append((int(idx[i]), int(idx[j])))
    disulfides = [(i, j) for i, j in bonds if el[i] == "S" and el[j] == "S"]

    # Zn sites: each Zn sits on the 3-fold axis; its ligands are the three HisB10 NE2 and three waters.
    zn_out = []
    for z in zinc:
        zx = z["xyz"]
        ligands = []
        for i, a in enumerate(hexa):
            if a["resn"] == "HIS" and a["name"] == "NE2" and np.linalg.norm(a["xyz"] - zx) < 2.6:
                ligands.append({"atom": i, "d": round(float(np.linalg.norm(a["xyz"] - zx)), 2)})
        wat = []
        for w in waters:
            for op in ops:
                p = apply(op, w["xyz"])
                if np.linalg.norm(p - zx) < 2.6 and not any(np.linalg.norm(p - np.array(q)) < 0.3 for q, _ in wat):
                    wat.append((p.tolist(), round(float(np.linalg.norm(p - zx)), 2)))
        zn_out.append({"xyz": [round(float(v), 3) for v in zx], "his": ligands,
                       "waters": [{"xyz": [round(v, 3) for v in p], "d": d} for p, d in wat]})
        print("Zn", np.round(zx, 2), "His NE2:", [l["d"] for l in ligands], "waters:", [d for _, d in wat])

    # Contacts between monomers, from the coordinates.
    polar = np.isin(el, ["N", "O"])
    d_all = np.linalg.norm(pos[:, None] - pos[None, :], axis=2)
    dimer = np.array([a["dimer"] for a in hexa])

    def pairs(mask_pair, cutoff, need_polar):
        out = []
        ii, jj = np.where(np.triu(d_all < cutoff, 1) & mask_pair)
        for i, j in zip(ii, jj):
            if need_polar and not (polar[i] and polar[j]):
                continue
            out.append({"i": int(i), "j": int(j), "d": round(float(d_all[i, j]), 2)})
        return out

    same_dimer_other_mono = (dimer[:, None] == dimer[None, :]) & (mono[:, None] != mono[None, :])
    other_dimer = dimer[:, None] != dimer[None, :]
    dimer_hb = pairs(same_dimer_other_mono, HBOND, True)
    hex_hb = pairs(other_dimer, HBOND, True)
    dimer_contacts = pairs(same_dimer_other_mono, CONTACT, False)
    hex_contacts = pairs(other_dimer, CONTACT, False)

    def residues(contacts, only_mono=None):
        s = set()
        for c in contacts:
            for k in (c["i"], c["j"]):
                a = hexa[k]
                if only_mono is None or a["mono"] in only_mono:
                    s.add((a["mono"], a["ab"], a["resi"], a["resn"]))
        return sorted(s)

    lab = lambda a: f'{a["ab"]}{a["resn"].title()}{a["resi"]}'
    print("dimer H-bonds (monomers 0-1):")
    for c in dimer_hb:
        a, b = hexa[c["i"]], hexa[c["j"]]
        if a["dimer"] == 0:
            print("  ", lab(a), a["name"], "-", lab(b), b["name"], c["d"])
    print("dimer interface residues (monomer 0):", [f"{ab}{rn}{ri}" for m, ab, ri, rn in residues(dimer_contacts, {0})])
    print("dimer-dimer interface residues (monomer 0):", [f"{ab}{rn}{ri}" for m, ab, ri, rn in residues(hex_contacts, {0})])
    print("dimer-dimer H-bonds:", len(hex_hb))

    # Lattice vectors in the file frame: the columns of the inverse of the SCALE matrix.
    m = np.linalg.inv(scale)
    lattice = {"a": m[:, 0].round(4).tolist(), "b": m[:, 1].round(4).tolist(), "c": m[:, 2].round(4).tolist(),
               "centering": [[0, 0, 0], [2 / 3, 1 / 3, 1 / 3], [1 / 3, 2 / 3, 2 / 3]], "spaceGroup": "R3 (H 3)"}
    print("lattice", lattice["a"], lattice["b"], lattice["c"])

    data = {
        "pdbId": "1MSO",
        "atoms": {
            "el": [a["el"] for a in hexa], "name": [a["name"] for a in hexa], "resn": [a["resn"] for a in hexa],
            "resi": [a["resi"] for a in hexa], "ab": "".join(a["ab"] for a in hexa), "mono": [a["mono"] for a in hexa],
            "pos": [round(float(v), 3) for v in pos.ravel()],
        },
        "bonds": bonds, "disulfides": disulfides, "zinc": zn_out, "lattice": lattice,
        "dimerHbonds": dimer_hb, "hexamerHbonds": hex_hb,
        "dimerContacts": [[c["i"], c["j"]] for c in dimer_contacts],
        "hexamerContacts": [[c["i"], c["j"]] for c in hex_contacts],
    }
    print("hexamer heavy atoms:", n, "bonds:", len(bonds), "disulfides:", len(disulfides))
    return data, pos


def read_cif(pdb_id):
    header, out = [], []
    for line in gzip.open(CACHE / f"{pdb_id}.cif.gz", "rt"):
        if line.startswith("_atom_site."):
            header.append(line.split(".", 1)[1].strip())
            continue
        if header and (line.startswith("ATOM") or line.startswith("HETATM")):
            f = dict(zip(header, line.split()))
            if f.get("label_alt_id", ".") not in (".", "A") or f.get("pdbx_PDB_model_num", "1") != "1":
                continue
            out.append({"het": f["group_PDB"] == "HETATM", "resn": f["label_comp_id"], "name": f["label_atom_id"],
                        "chain": f["auth_asym_id"], "entity": int(f["label_entity_id"]), "el": f["type_symbol"],
                        "xyz": np.array([float(f["Cartn_x"]), float(f["Cartn_y"]), float(f["Cartn_z"])])})
        elif header and out:
            break
    return out


def membrane_frame(ca, resn, axis, toward_cytosol):
    origin = ca.mean(axis=0)
    if np.dot(toward_cytosol - origin, axis) < 0:
        axis = -axis
    origin = origin + axis * midplane(ca, resn, axis, origin)
    x = np.cross(axis, [0, 0, 1.0] if abs(axis[2]) < 0.9 else [1.0, 0, 0])
    x /= np.linalg.norm(x)
    return np.stack([x, axis, np.cross(x, axis)]), origin


def main():
    hexamer, hex_pos = build_hexamer()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "insulin-hexamer.json").write_text(json.dumps(hexamer, separators=(",", ":")))

    surfaces = []
    # The hexamer, in its own frame (angstrom), for packing the granule core: coarse, it is drawn thousands of times.
    build_respirasome.GRID, build_respirasome.SIGMA = 5.5, 3.5
    surfaces.append(("hexamer", "1MSO", [("hexamer", hex_pos)], None))

    # ZnT8 homodimer: the transport axis is the dimer's 2-fold axis, the long axis of the protein. The
    # C-terminal domains (about 100 residues each) hang into the cytosol, so the side of the membrane with
    # more protein mass is the cytosol.
    znt8 = [a for a in read_cif("6XPE") if not a["het"]]
    ca = np.array([a["xyz"] for a in znt8 if a["name"] == "CA"])
    resn = [a["resn"] for a in znt8 if a["name"] == "CA"]
    axis = long_axis(ca)
    o0 = ca.mean(axis=0)
    o0 = o0 + axis * midplane(ca, resn, axis, o0)
    h = (np.array([a["xyz"] for a in znt8]) - o0) @ axis
    ctd = o0 + axis * (1 if (h > 20).sum() > (h < -20).sum() else -1) * 30
    R, o = membrane_frame(ca, resn, axis, ctd)
    surfaces.append(("ZnT8", "6XPE", [("ZnT8", np.array([a["xyz"] for a in znt8]))], (R, o)))

    # V-ATPase: rotation axis is the long axis; V1 (entities 1,2,3,4,6,7,9,10) is in the cytosol;
    # the membrane is found on the c-ring (entities 11 and 12).
    vat = [a for a in read_cif("6WM2") if not a["het"] and a["entity"] != 8]
    v1_ent = {1, 2, 3, 4, 6, 7, 9, 10}
    all_ca = np.array([a["xyz"] for a in vat if a["name"] == "CA"])
    ring = [a for a in vat if a["name"] == "CA" and a["entity"] in (11, 12)]
    ring_ca = np.array([a["xyz"] for a in ring])
    v1 = np.array([a["xyz"] for a in vat if a["entity"] in v1_ent]).mean(axis=0)
    # Ring axis: the c-ring's smallest principal axis (the ring is flat), oriented towards V1.
    _, vecs = np.linalg.eigh(np.cov((ring_ca - ring_ca.mean(axis=0)).T))
    R, o = membrane_frame(ring_ca, [a["resn"] for a in ring], vecs[:, 0], v1)
    surfaces.append(("V-ATPase", "6WM2", [
        ("V1", np.array([a["xyz"] for a in vat if a["entity"] in v1_ent])),
        ("Vo", np.array([a["xyz"] for a in vat if a["entity"] not in v1_ent])),
    ], (R, o)))

    buf = bytearray()
    meta = {"units": "angstrom", "proteins": []}
    for name, pdb, parts, frame in surfaces:
        entry = {"name": name, "pdbId": pdb, "parts": []}
        allp = []
        if name != "hexamer":
            build_respirasome.GRID, build_respirasome.SIGMA = (6.0, 4.5)
        for pname, pts in parts:
            if frame is not None:
                R, o = frame
                pts = (pts - o) @ R.T
            allp.append(pts)
            verts, faces, _ = build_respirasome.surface(pts)
            part = {"name": pname, "atoms": len(pts), "vertexOffset": len(buf), "vertexCount": len(verts)}
            buf += verts.astype("<f4").tobytes()
            part["indexOffset"] = len(buf)
            part["indexCount"] = int(faces.size)
            buf += faces.astype("<u4").tobytes()
            entry["parts"].append(part)
        allp = np.concatenate(allp)
        entry["bounds"] = {"min": [round(float(v), 1) for v in allp.min(axis=0)], "max": [round(float(v), 1) for v in allp.max(axis=0)]}
        if frame is not None:
            r = np.linalg.norm(allp[:, [0, 2]], axis=1)
            entry["footprintRadius"] = round(float(np.percentile(r[np.abs(allp[:, 1]) < 15], 95)), 1)
        meta["proteins"].append(entry)
        print(name, pdb, entry["bounds"], entry.get("footprintRadius"), sum(p["indexCount"] for p in entry["parts"]) // 3, "triangles")
    (OUT / "granule-proteins.bin").write_bytes(bytes(buf))
    (OUT / "granule-proteins.json").write_text(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main()
