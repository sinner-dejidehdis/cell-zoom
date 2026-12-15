"""Build the data for the SNARE fusion level (one docking/fusion site under an insulin granule).

All structures are rat proteins (no human structures of these complexes were found); the sequences of the
SNARE motifs are identical or nearly so in human, but that was not checked residue by residue here.

Sources (RCSB PDB):
  3C98  Munc18-1 with closed syntaxin-1A, X-ray 2.6 A. Burkhardt P, Hattendorf DA, Weis WI, Fasshauer D (2008)
        EMBO J 27:923. doi:10.1038/emboj.2008.37
  7UDB  Munc18-1 holding syntaxin-1A and synaptobrevin-2 (VAMP2) side by side ("template complex"), cryo-EM 3.5 A.
        Stepien KP, Xu J, Zhang X, Bai XC, Rizo J (2022) Sci Adv 8:eabo5272. doi:10.1126/sciadv.abo5272
        The deposited constructs carry Cys mutations (syntaxin L205C, VAMP2 Q36C).
  1SFC  The SNARE core complex (four-helix bundle), X-ray 2.4 A. Sutton RB, Fasshauer D, Jahn R, Brunger AT
        (1998) Nature 395:347. doi:10.1038/26412
  5W5C  SNARE complex with complexin-1 and synaptotagmin-1 C2AB, X-ray 1.85 A. Zhou Q, Zhou P, Wang AL, et al.
        (2017) Nature 548:420. doi:10.1038/nature23484. VAMP2 in this entry is residues 29-66 only. Its Syt1
        (chain F) binds the SNARE complex and complexin; a crystal neighbour's Syt1 C2B binds the other side
        of the SNARE complex (the "primary" interface); both are used (see add_primary_syt1). No Ca2+ is bound.
  3HD7  SNARE complex with the linkers and transmembrane helices (the cis, post-fusion state), X-ray 3.4 A.
        Stein A, Weber G, Wahl MC, Jahn R (2009) Nature 460:525. doi:10.1038/nature08156

Frame of the output ("site frame", angstrom): y = normal of the plasma membrane, pointing into the cell
(towards the granule); y = 0 is the cytosolic surface of the plasma membrane; the contact point (closest
approach of the granule) is on the y axis; z = 0 is the granule's cut plane, the kept half is z < 0.
How each structure sits against the membranes is not measured: the rules below place them (illustrative).

Run:  python3 tools/pdb/build_snare.py   (needs numpy and scikit-image)
Writes public/data/snare.json and public/data/snare-surfaces.bin
"""

import gzip
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_respirasome  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "tools" / "pdb" / "cache"
OUT = ROOT / "public" / "data"

HBOND = 3.5
CONTACT = 4.0

# Roles of the chains used from each entry.
CHAINS = {
    "1SFC": {"A": "vamp2", "B": "stx", "C": "sn1", "D": "sn2"},
    "3HD7": {"A": "vamp2", "B": "stx", "C": "sn1", "D": "sn2"},
    "5W5C": {"A": "vamp2", "B": "stx", "C": "sn1", "D": "sn2", "E": "cpx", "F": "syt1"},
    "7UDB": {"A": "munc18", "B": "stx", "C": "vamp2"},
    "3C98": {"A": "munc18", "B": "stx"},
}
# The zero ("ionic") layer of the bundle, rat numbering (Sutton 1998); checked against the coordinates below.
ZERO = {"vamp2": 56, "stx": 226, "sn1": 53, "sn2": 174}
# Synaptotagmin-1 C2B aspartates that bind Ca2+ (rat numbering). 5W5C has no Ca2+ bound (only one Mg2+).
SYT_C2B_CA_ASP = [303, 309, 363, 365, 371]
SYT_C2B_START = 271


def read_cif(pdb_id, chains):
    header, out = [], []
    for line in gzip.open(CACHE / f"{pdb_id}.cif.gz", "rt"):
        if line.startswith("_atom_site."):
            header.append(line.split(".", 1)[1].strip())
            continue
        if header and (line.startswith("ATOM") or line.startswith("HETATM")):
            f = dict(zip(header, line.split()))
            if f.get("label_alt_id", ".") not in (".", "A") or f.get("pdbx_PDB_model_num", "1") != "1":
                continue
            if f["group_PDB"] != "ATOM" or f["auth_asym_id"] not in chains or f["type_symbol"] == "H":
                continue
            out.append({"role": chains[f["auth_asym_id"]], "resn": f["label_comp_id"], "name": f["label_atom_id"],
                        "resi": int(f["auth_seq_id"]), "el": f["type_symbol"],
                        "xyz": np.array([float(f["Cartn_x"]), float(f["Cartn_y"]), float(f["Cartn_z"])])})
        elif header and out:
            break
    return out


class Entry:
    def __init__(self, pdb_id):
        self.id = pdb_id
        self.atoms = read_cif(pdb_id, CHAINS[pdb_id])
        self.xyz = np.array([a["xyz"] for a in self.atoms])

    def ca(self, role, resi=None):
        """{resi: xyz} of the C-alpha atoms of one chain."""
        out = {a["resi"]: a["xyz"] for a in self.atoms if a["role"] == role and a["name"] == "CA"}
        return out if resi is None else {r: out[r] for r in resi if r in out}

    def atom(self, role, resi, name):
        for a in self.atoms:
            if a["role"] == role and a["resi"] == resi and a["name"] == name:
                return a["xyz"]
        raise KeyError((self.id, role, resi, name))

    def transform(self, R, t):
        self.xyz = self.xyz @ R.T + t
        for a, p in zip(self.atoms, self.xyz):
            a["xyz"] = p


def kabsch(P, Q):
    """R, t minimising |R P + t - Q| (rows are points)."""
    pc, qc = P.mean(axis=0), Q.mean(axis=0)
    H = (P - pc).T @ (Q - qc)
    U, _, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, qc - R @ pc


def superpose(mobile, target, pairs):
    """Move `mobile` onto `target` using C-alpha pairs [(role, resi list)]. Returns the RMSD."""
    P, Q = [], []
    for role, resi in pairs:
        a, b = mobile.ca(role), target.ca(role)
        for r in resi:
            if r in a and r in b:
                P.append(a[r])
                Q.append(b[r])
    P, Q = np.array(P), np.array(Q)
    R, t = kabsch(P, Q)
    mobile.transform(R, t)
    return float(np.sqrt(((P @ R.T + t - Q) ** 2).sum(axis=1).mean())), len(P)


# 5W5C is P 2_1 2_1 2 (a = 85.663, b = 89.683, c = 91.728 A). Its one Syt1 (chain F) binds the SNARE complex and
# complexin (the "tripartite" interface). A second Syt1 that binds the other side of the SNARE complex through the
# "primary" interface (Zhou 2017) is a crystal neighbour: symmetry operator (-x+1/2, y+1/2, -z) moved by (-1, -1, -1)
# cells; found by searching all neighbours for the one with the most SNARE contacts that is not a Ca2+-loop contact.
CELL_5W5C = np.array([85.663, 89.683, 91.728])


def add_primary_syt1(entry):
    R = np.diag([-1.0, 1.0, -1.0])
    t = np.array([0.5, 0.5, 0.0]) + np.array([-1.0, -1.0, -1.0])
    mate = []
    for a in entry.atoms:
        if a["role"] == "syt1" and a["resi"] >= SYT_C2B_START:
            mate.append({**a, "role": "syt1p", "xyz": ((a["xyz"] / CELL_5W5C) @ R.T + t) * CELL_5W5C})
    entry.atoms += mate
    entry.xyz = np.array([a["xyz"] for a in entry.atoms])


def rotation_to(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    v, c = np.cross(a, b), float(np.dot(a, b))
    if np.linalg.norm(v) < 1e-9:
        return np.eye(3) if c > 0 else -np.eye(3)
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + vx + vx @ vx / (1 + c)


def helix_axis(points):
    """Points on a helix's axis: the mean of four consecutive C-alpha atoms (about one turn)."""
    return np.array([points[i:i + 4].mean(axis=0) for i in range(len(points) - 3)])


# ---- Layers of the four-helix bundle, from the coordinates ----

def bundle_axis(entry, roles=("vamp2", "stx", "sn1", "sn2")):
    pts = np.concatenate([np.array(list(entry.ca(r).values())) for r in roles])
    c = pts.mean(axis=0)
    _, vecs = np.linalg.eigh(np.cov((pts - c).T))
    axis = vecs[:, -1]
    # Orient N -> C: from the N-terminal end of syntaxin's motif to its C-terminal end.
    s = entry.ca("stx")
    if np.dot(s[max(s)] - s[min(s)], axis) < 0:
        axis = -axis
    return c, axis


def inward_score(entry, role, r, c, axis):
    """Cosine between the C-alpha -> C-beta direction and the direction to the bundle's local centre
    (the mean C-alpha of the four helices within 6 A of the residue's height). None if there is no C-beta."""
    ca = entry.ca(role)
    if r not in ca:
        return None
    p = ca[r]
    try:
        cb = entry.atom(role, r, "CB")
    except KeyError:
        return -1.0 if resname(entry, role, r) == "GLY" else None
    h = np.dot(p - c, axis)
    near = [q for rr in ZERO for q in entry.ca(rr).values() if abs(np.dot(q - c, axis) - h) < 6]
    centre = np.mean(near, axis=0)
    inward = centre - p
    inward -= axis * np.dot(inward, axis)
    return float(np.dot(cb - p, inward) / (np.linalg.norm(cb - p) * np.linalg.norm(inward)))


def heptad_walk(entry, role, c, axis):
    """Core residues of one helix, stepping 3 or 4 residues from the zero layer (whichever points more inward)."""
    ca = entry.ca(role)
    walk = {0: ZERO[role]}
    for sign in (1, -1):
        r, n = ZERO[role], 0
        while True:
            cand = [(inward_score(entry, role, r + sign * k, c, axis), r + sign * k) for k in (3, 4)]
            cand = [(s, q) for s, q in cand if s is not None]
            if not cand:
                break
            s, q = max(cand)
            if s < 0.1:
                break
            n += sign
            walk[n] = q
            r = q
    return walk


def layers(entry):
    c, axis = bundle_axis(entry)
    walks = {role: heptad_walk(entry, role, c, axis) for role in ZERO}
    z0 = float(np.dot(entry.ca("stx")[ZERO["stx"]] - c, axis))
    out = []
    for n in sorted(set.intersection(*[set(w) for w in walks.values()])):
        if not -7 <= n <= 8:
            continue  # the 16 layers of Sutton 1998; the crystal is helical a little beyond them
        l = {"n": n, **{role: walks[role][n] for role in ZERO}}
        l["h"] = float(np.mean([np.dot(entry.ca(role)[l[role]] - c, axis) for role in ZERO])) - z0
        out.append(l)
    return out, c, axis


def resname(entry, role, resi):
    for a in entry.atoms:
        if a["role"] == role and a["resi"] == resi:
            return a["resn"]
    return "?"


THREE = {"ALA": "A", "ARG": "R", "ASN": "N", "ASP": "D", "CYS": "C", "GLN": "Q", "GLU": "E", "GLY": "G", "HIS": "H",
         "ILE": "I", "LEU": "L", "LYS": "K", "MET": "M", "PHE": "F", "PRO": "P", "SER": "S", "THR": "T", "TRP": "W",
         "TYR": "Y", "VAL": "V"}


def polar_contacts(entry, sel_a, sel_b, cutoff=HBOND):
    """N/O pairs (at least one O) closer than cutoff between two atom selections (lists of indices)."""
    out = []
    for i in sel_a:
        a = entry.atoms[i]
        if a["el"] not in ("N", "O"):
            continue
        for j in sel_b:
            b = entry.atoms[j]
            if b["el"] not in ("N", "O") or (a["el"] == "N" and b["el"] == "N"):
                continue
            d = float(np.linalg.norm(a["xyz"] - b["xyz"]))
            if d < cutoff:
                out.append((i, j, round(d, 2)))
    return out


def side_chain(entry, role, resi):
    return [i for i, a in enumerate(entry.atoms) if a["role"] == role and a["resi"] == resi and a["name"] not in ("N", "C", "O")]


def interface(entry, roles_a, roles_b, cutoff=CONTACT):
    A = [i for i, a in enumerate(entry.atoms) if a["role"] in roles_a]
    B = [i for i, a in enumerate(entry.atoms) if a["role"] in roles_b]
    PA, PB = entry.xyz[A], entry.xyz[B]
    d = np.linalg.norm(PA[:, None] - PB[None, :], axis=2)
    ii, jj = np.where(d < cutoff)
    res_a = sorted({(entry.atoms[A[i]]["role"], entry.atoms[A[i]]["resi"]) for i in ii})
    res_b = sorted({(entry.atoms[B[j]]["role"], entry.atoms[B[j]]["resi"]) for j in jj})
    return res_a, res_b




# ---- Placement in the site frame ----

X_C = 30.0     # the bundle's C-terminal end (layer +8) this far from the contact axis, along +x (A)
Z_FRONT = -40.0  # the front complex this far behind the cut plane (A)


def place_bundle(entry, roll_deg):
    """Lay the bundle along x (N-terminus out at +x, C-terminus towards the contact), VAMP2 turned up by
    `roll_deg` from straight up, resting on the plasma membrane. Returns the transform applied."""
    c, axis = bundle_axis(entry)
    R1 = rotation_to(axis, np.array([-1.0, 0, 0]))
    v = np.mean(list(entry.ca("vamp2").values()), axis=0) - c
    s = np.mean(list(entry.ca("stx").values()), axis=0) - c
    up = R1 @ (v - s)
    up[0] = 0
    a = np.arctan2(up[2], up[1])  # angle of VAMP2-over-syntaxin from +y, about x
    t = np.radians(roll_deg) - a
    Rx = np.array([[1, 0, 0], [0, np.cos(t), -np.sin(t)], [0, np.sin(t), np.cos(t)]])
    R = Rx @ R1
    entry.transform(R, -R @ c)
    return R, -R @ c


def lowest(entry, roles):
    return min(a["xyz"][1] for a in entry.atoms if a["role"] in roles)


def highest(entry, roles):
    return max(a["xyz"][1] for a in entry.atoms if a["role"] in roles)




ROLL = 30.0        # VAMP2 this many degrees off straight up: chosen so both Syt1 C2B domains of 5W5C sit on the membrane
FLOOR = 1.0        # lowest atom of a complex this far above the plasma membrane surface (A)
CIS_AT = (135.0, -45.0)  # x, z of the cis complex after fusion (A), illustrative
MEMBRANE = 50.0    # bilayer thickness (A), as on the granule level


def h_axis(entry, role, resi):
    return entry.ca(role)[resi]


def layer_centre(entry, layer):
    return np.mean([entry.ca(role)[layer[role]] for role in ZERO], axis=0)


def shift(entry, d):
    entry.transform(np.eye(3), np.asarray(d, dtype=float))


def chain_out(entry, role, lo=None, hi=None):
    ca = entry.ca(role)
    keys = [r for r in sorted(ca) if (lo is None or r >= lo) and (hi is None or r <= hi)]
    return {"resi": keys, "ca": [round(float(v), 2) for r in keys for v in ca[r]]}


def atoms_out(entry, sel):
    return [{"role": entry.atoms[i]["role"], "resi": entry.atoms[i]["resi"], "resn": entry.atoms[i]["resn"],
             "name": entry.atoms[i]["name"], "el": entry.atoms[i]["el"],
             "xyz": [round(float(v), 2) for v in entry.atoms[i]["xyz"]]} for i in sel]


def local_bonds(entry, sel):
    out = []
    P = entry.xyz[sel]
    d = np.linalg.norm(P[:, None] - P[None, :], axis=2)
    for a in range(len(sel)):
        for b in range(a + 1, len(sel)):
            if d[a, b] < 1.95:
                out.append([a, b])
    return out


def label(entry, role, resi):
    return f"{THREE.get(resname(entry, role, resi), '?')}{resi}"


def main():
    # 1. The bundle (1SFC): along x, VAMP2 up, resting on the plasma membrane, C-terminal layer at x = X_C.
    bundle = Entry("1SFC")
    lay, _, _ = layers(bundle)
    place_bundle(bundle, ROLL)
    l8 = next(l for l in lay if l["n"] == 8)
    snares = ("vamp2", "stx", "sn1", "sn2")
    shift(bundle, [X_C - layer_centre(bundle, l8)[0], FLOOR - lowest(bundle, snares), 0])
    axis_y = float(np.mean([a["xyz"][1] for a in bundle.atoms if a["name"] == "CA"]))
    axis_z = float(np.mean([a["xyz"][2] for a in bundle.atoms if a["name"] == "CA"]))
    shift(bundle, [0, 0, Z_FRONT - axis_z])
    for l in lay:
        l["x"] = round(float(layer_centre(bundle, l)[0]), 2)
        print(f'layer {l["n"]:+d}  x={l["x"]:6.1f}  VAMP2 {label(bundle,"vamp2",l["vamp2"])}  Stx {label(bundle,"stx",l["stx"])}  '
              f'SN1 {label(bundle,"sn1",l["sn1"])}  SN2 {label(bundle,"sn2",l["sn2"])}')
    top = highest(bundle, snares)
    print("bundle: axis y", round(axis_y, 1), "top", round(top, 1))

    # Zero layer: side chains and their polar contacts.
    zsel = [i for role, r in ZERO.items() for i in side_chain(bundle, role, r)]
    zero_hb = []
    roles_z = list(ZERO)
    for a in range(len(roles_z)):
        for b in range(a + 1, len(roles_z)):
            for i, j, d in polar_contacts(bundle, side_chain(bundle, roles_z[a], ZERO[roles_z[a]]),
                                          side_chain(bundle, roles_z[b], ZERO[roles_z[b]])):
                zero_hb.append({"i": zsel.index(i), "j": zsel.index(j), "d": d})
                print("  zero layer", bundle.atoms[i]["role"], label(bundle, bundle.atoms[i]["role"], bundle.atoms[i]["resi"]), bundle.atoms[i]["name"],
                      "-", bundle.atoms[j]["role"], label(bundle, bundle.atoms[j]["role"], bundle.atoms[j]["resi"]), bundle.atoms[j]["name"], d)

    # 2. The primed complex (5W5C) on the bundle, with the second Syt1 C2B from the crystal neighbour.
    primed = Entry("5W5C")
    add_primary_syt1(primed)
    # Only the C2B domains are drawn (C2A is joined to C2B by a flexible linker; it is left out).
    primed.atoms = [a for a in primed.atoms if not (a["role"] == "syt1" and a["resi"] < SYT_C2B_START)]
    primed.xyz = np.array([a["xyz"] for a in primed.atoms])
    rms, n = superpose(primed, bundle, [(r, range(1, 400)) for r in snares])
    print(f"5W5C on 1SFC: rmsd {rms:.2f} A over {n} C-alpha")
    # Rest the lowest of the bundle and both C2B domains on the membrane.
    dy = FLOOR - min(lowest(bundle, snares), lowest(primed, ("syt1", "syt1p", "cpx")))
    shift(bundle, [0, dy, 0])
    shift(primed, [0, dy, 0])
    for role in ("syt1", "syt1p", "cpx"):
        sel = [a for a in primed.atoms if a["role"] == role]
        print(f"  {role} y {min(a['xyz'][1] for a in sel):6.1f} .. {max(a['xyz'][1] for a in sel):5.1f}   z {np.mean([a['xyz'][2] for a in sel]):6.1f}")
    top = max(highest(bundle, snares), highest(primed, ("syt1", "syt1p", "cpx")))
    syt_res, snare_res = interface(primed, ("syt1",), (*snares, "cpx"))
    syp_res, snare_p = interface(primed, ("syt1p",), snares)
    cpx_res, snare_cpx = interface(primed, ("cpx",), snares)
    print("  tripartite Syt1:", [label(primed, "syt1", i) for _, i in syt_res])
    print("     partners:", [f"{r}:{label(primed, r, i)}" for r, i in snare_res])
    print("  primary Syt1:", [label(primed, "syt1p", i) for _, i in syp_res])
    print("     partners:", [f"{r}:{label(primed, r, i)}" for r, i in snare_p])
    print("  Cpx:", [label(primed, "cpx", i) for _, i in cpx_res])
    sn_sel = [i for i, a in enumerate(primed.atoms) if a["role"] in (*snares, "cpx")]
    syt_hb = []
    for role in ("syt1", "syt1p"):
        sel = [i for i, a in enumerate(primed.atoms) if a["role"] == role]
        for i, j, d in polar_contacts(primed, sel, sn_sel):
            syt_hb.append((i, j, d))
            print("    polar", role, label(primed, role, primed.atoms[i]["resi"]), primed.atoms[i]["name"], "-",
                  primed.atoms[j]["role"], label(primed, primed.atoms[j]["role"], primed.atoms[j]["resi"]), primed.atoms[j]["name"], d)
    # C2B Ca2+-binding aspartates: where their carboxylates are.
    asp = [i for i, a in enumerate(primed.atoms) if a["role"] in ("syt1", "syt1p") and a["resi"] in SYT_C2B_CA_ASP and a["name"] in ("CB", "CG", "OD1", "OD2")]
    for role in ("syt1", "syt1p"):
        ox = np.array([primed.atoms[i]["xyz"] for i in asp if primed.atoms[i]["role"] == role and primed.atoms[i]["name"].startswith("OD")])
        print(f"  {role} Ca2+ aspartate carboxylates: spread {max(np.linalg.norm(p - q) for p in ox for q in ox):.1f} A, centroid y {ox[:, 1].mean():.1f}")

    # 3. The template complex (7UDB): syntaxin's SNARE motif along -x at the membrane, Munc18 on top.
    template = Entry("7UDB")
    s = template.ca("stx")
    h3 = [r for r in range(190, 247) if r in s]
    pts = np.array([s[r] for r in h3])
    c = pts.mean(axis=0)
    _, vec = np.linalg.eigh(np.cov((pts - c).T))
    ax = vec[:, -1] if np.dot(s[h3[-1]] - s[h3[0]], vec[:, -1]) > 0 else -vec[:, -1]
    R1 = rotation_to(ax, np.array([-1.0, 0, 0]))
    m18 = np.array([a["xyz"] for a in template.atoms if a["role"] == "munc18"]).mean(axis=0)
    up = R1 @ (m18 - c)
    t = -np.arctan2(up[2], up[1])
    Rx = np.array([[1, 0, 0], [0, np.cos(t), -np.sin(t)], [0, np.sin(t), np.cos(t)]])
    R = Rx @ R1
    template.transform(R, -R @ c)
    allr = ("munc18", "stx", "vamp2")
    shift(template, [bundle.ca("stx")[240][0] - template.ca("stx")[240][0], FLOOR - lowest(template, allr), Z_FRONT - np.mean(np.array([template.ca("stx")[r] for r in h3])[:, 2])])
    m_top = highest(template, ("munc18",))
    print("7UDB: Munc18 y up to", round(m_top, 1), " z", round(min(a["xyz"][2] for a in template.atoms), 1), "..", round(max(a["xyz"][2] for a in template.atoms), 1),
          " stx246", np.round(template.ca("stx")[246], 1), " VAMP2 80", np.round(template.ca("vamp2")[80], 1))

    # 4. Closed syntaxin on Munc18 (3C98), superposed on the template's Munc18.
    closed = Entry("3C98")
    rms, n = superpose(closed, template, [("munc18", range(1, 600))])
    print(f"3C98 on 7UDB (Munc18): rmsd {rms:.2f} A over {n}; closed stx C-term", max(closed.ca("stx")), np.round(closed.ca("stx")[max(closed.ca("stx"))], 1),
          " lowest atom y", round(lowest(closed, ("munc18", "stx")), 1))

    # 5. The cis complex (3HD7): bundle axis down into the membrane, transmembrane helices across the bilayer.
    cis = Entry("3HD7")
    sn_c, sn_ax = bundle_axis(cis)
    R = rotation_to(sn_ax, np.array([0, -1.0, 0]))
    cis.transform(R, -R @ sn_c)
    tm = np.array([p for r, p in cis.ca("stx").items() if r >= 266] + [p for r, p in cis.ca("vamp2").items() if r >= 95])
    tmc = tm.mean(axis=0)
    shift(cis, [CIS_AT[0] - tmc[0], -MEMBRANE / 2 - tmc[1], CIS_AT[1] - tmc[2]])
    print("3HD7: top y", round(highest(cis, ("vamp2", "stx", "sn1", "sn2")), 1), " TM y", round(min(p[1] for p in tm) - tmc[1] - MEMBRANE / 2, 1))

    gap_docked = float(np.ceil(m_top + 6))
    gap_zipped = float(np.ceil(top + 4))
    print("gaps: docked", gap_docked, " zipped", gap_zipped)

    # Surfaces.
    build_respirasome.GRID, build_respirasome.SIGMA = 2.5, 2.2
    buf = bytearray()
    meta = {"units": "angstrom", "proteins": []}
    for name, pdb, pts in (
        ("Munc18", "7UDB", np.array([a["xyz"] for a in template.atoms if a["role"] == "munc18"])),
        ("Syt1-C2B", "5W5C", np.array([a["xyz"] for a in primed.atoms if a["role"] == "syt1"])),
        ("Syt1-C2B-primary", "5W5C", np.array([a["xyz"] for a in primed.atoms if a["role"] == "syt1p"])),
    ):
        verts, faces, _ = build_respirasome.surface(pts)
        part = {"name": name, "atoms": len(pts), "vertexOffset": len(buf), "vertexCount": len(verts)}
        buf += verts.astype("<f4").tobytes()
        part["indexOffset"] = len(buf)
        part["indexCount"] = int(faces.size)
        buf += faces.astype("<u4").tobytes()
        meta["proteins"].append({"name": name, "pdbId": pdb, "parts": [part],
                                 "bounds": {"min": [round(float(v), 1) for v in pts.min(axis=0)], "max": [round(float(v), 1) for v in pts.max(axis=0)]}})
        print(name, len(faces), "triangles")

    # Munc18 in the closed state: the rigid move from the template's Munc18 to the closed complex's.
    P = np.array([template.ca("munc18")[r] for r in template.ca("munc18") if r in closed.ca("munc18")])
    Q = np.array([closed.ca("munc18")[r] for r in template.ca("munc18") if r in closed.ca("munc18")])
    Rm, tm_ = kabsch(P, Q)
    closed_m = np.eye(4)
    closed_m[:3, :3], closed_m[:3, 3] = Rm, tm_

    interface_out = {
        "syt1": [i for _, i in syt_res],
        "sytSnare": [[r, i] for r, i in snare_res],
        "syt1p": [i for _, i in syp_res],
        "sytpSnare": [[r, i] for r, i in snare_p],
        "cpx": [i for _, i in cpx_res],
        "cpxSnare": [[r, i] for r, i in snare_cpx],
    }
    syt_hb_sel = sorted({k for i, j, _ in syt_hb for k in (i, j)})
    data = {
        "units": "angstrom",
        "membrane": MEMBRANE,
        "gap": {"docked": gap_docked, "zipped": gap_zipped},
        "zero": ZERO,
        "layers": [{k: l[k] for k in ("n", "vamp2", "stx", "sn1", "sn2", "x")} for l in lay],
        "states": {
            "closed": {"pdbId": "3C98", "chains": {r: chain_out(closed, r) for r in ("munc18", "stx")}},
            "template": {"pdbId": "7UDB", "chains": {r: chain_out(template, r) for r in ("munc18", "stx", "vamp2")}},
            "bundle": {"pdbId": "1SFC", "chains": {r: chain_out(bundle, r) for r in snares}},
            "primed": {"pdbId": "5W5C", "chains": {r: chain_out(primed, r) for r in (*snares, "cpx", "syt1", "syt1p")}},
            "cis": {"pdbId": "3HD7", "chains": {r: chain_out(cis, r) for r in snares}},
        },
        "munc18Closed": [round(float(v), 5) for v in closed_m.T.ravel()],  # column-major, for THREE.Matrix4.fromArray
        "zeroLayer": {"atoms": atoms_out(bundle, zsel), "bonds": local_bonds(bundle, zsel), "hbonds": zero_hb},
        "sytContacts": {"atoms": atoms_out(primed, syt_hb_sel),
                        "pairs": [{"i": syt_hb_sel.index(i), "j": syt_hb_sel.index(j), "d": d} for i, j, d in syt_hb]},
        "sytCaAsp": {"atoms": atoms_out(primed, asp), "bonds": local_bonds(primed, asp), "resi": SYT_C2B_CA_ASP},
        "interface": interface_out,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "snare.json").write_text(json.dumps(data, separators=(",", ":")))
    (OUT / "snare-surfaces.bin").write_bytes(bytes(buf))
    (OUT / "snare-surfaces.json").write_text(json.dumps(meta, indent=1))
    print("wrote", OUT / "snare.json", (OUT / "snare.json").stat().st_size, "bytes;", len(buf), "bytes of surfaces")


if __name__ == "__main__":
    main()
