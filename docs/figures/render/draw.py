#!/usr/bin/env python3
# Diagram renderer for Ghost-Band mechanism docs (matplotlib, JP font).
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
import matplotlib.font_manager as fm, os, textwrap
for f in ["/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"]:
    if os.path.exists(f): fm.fontManager.addfont(f)
plt.rcParams["font.family"] = "Noto Sans CJK JP"
OUT = os.path.expanduser("~/workspace/projects/meeting-pointer-prototype/docs/figures")
C = dict(ink="#1c2333", sub="#4a5568", line="#5b6b82",
         host="#e8eaf6", hostb="#3949ab", part="#e0f2f1", partb="#00897b",
         core="#fff3e0", coreb="#e65100", ext="#f3e5f5", extb="#8e24aa",
         plain="#f5f7fa", plainb="#78909c", warn="#ffebee", warnb="#c62828",
         ok="#e8f5e9", okb="#2e7d32")

class Fig:
    def __init__(self, title, w=16, h=9.5):
        self.fig, self.ax = plt.subplots(figsize=(w, h), dpi=170)
        self.ax.set_xlim(0, 100); self.ax.set_ylim(0, 100*h/w)
        self.ax.axis("off"); self.H = 100*h/w
        self.ax.text(1.5, self.H-2.2, title, fontsize=17, fontweight="bold",
                     color=C["ink"], va="top")
        self.nodes = {}
    def group(self, x, y, w, h, label, fc="#fafbfc"):
        self.ax.add_patch(FancyBboxPatch((x, y), w, h,
            boxstyle="round,pad=0.25,rounding_size=1.2",
            fc=fc, ec="#c3ccd8", lw=1.1, ls=(0,(4,3)), zorder=0))
        self.ax.text(x+1.2, y+h-1.0, label, fontsize=10.5, color=C["sub"],
                     fontweight="bold", va="top", zorder=1)
    def box(self, nid, x, y, w, h, title, body="", kind="plain", fs=10.5):
        fc, ec = C[kind], C[kind+"b"]
        self.ax.add_patch(FancyBboxPatch((x, y), w, h,
            boxstyle="round,pad=0.15,rounding_size=0.9",
            fc=fc, ec=ec, lw=1.5, zorder=2))
        ty = y + h - 2.0
        self.ax.text(x+w/2, ty, title, fontsize=fs+1, fontweight="bold",
                     color=C["ink"], ha="center", va="top", zorder=3)
        if body:
            self.ax.text(x+w/2, ty-3.1, body, fontsize=fs-1, color=C["sub"],
                         ha="center", va="top", zorder=3, linespacing=1.45)
        self.nodes[nid] = (x, y, w, h)
    def _pt(self, nid, side):
        x, y, w, h = self.nodes[nid]
        return {"r": (x+w, y+h/2), "l": (x, y+h/2),
                "t": (x+w/2, y+h), "b": (x+w/2, y),
                "tr": (x+w, y+h-2), "br": (x+w, y+2),
                "tl": (x, y+h-2), "bl": (x, y+2)}[side]
    def arrow(self, a, b, label="", sa="r", sb="l", color=None,
              style="-", rad=0.0, lx=0, ly=1.2, fs=9.5, both=False):
        p, q = self._pt(a, sa), self._pt(b, sb)
        col = color or C["line"]
        self.ax.add_patch(FancyArrowPatch(p, q, arrowstyle="-|>",
            mutation_scale=15, color=col, lw=1.6, linestyle=style,
            shrinkA=2, shrinkB=2, zorder=1,
            connectionstyle=f"arc3,rad={rad}"))
        if both:
            self.ax.add_patch(FancyArrowPatch(q, p, arrowstyle="-|>",
                mutation_scale=15, color=col, lw=1.6, linestyle=style,
                shrinkA=2, shrinkB=2, zorder=1,
                connectionstyle=f"arc3,rad={-rad}"))
        if label:
            mx, my = (p[0]+q[0])/2+lx, (p[1]+q[1])/2+ly
            self.ax.text(mx, my, label, fontsize=fs, color=C["ink"],
                         ha="center", va="center", zorder=4, linespacing=1.35,
                         bbox=dict(fc="white", ec="none", alpha=0.88, pad=1.6))
    def note(self, x, y, text, fs=9.5, ha="left"):
        self.ax.text(x, y, text, fontsize=fs, color=C["sub"], ha=ha,
                     va="top", linespacing=1.5)
    def save(self, name):
        self.fig.tight_layout(pad=0.4)
        p = os.path.join(OUT, name)
        self.fig.savefig(p, facecolor="white"); plt.close(self.fig)
        print(p)
