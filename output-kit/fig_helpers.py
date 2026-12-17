"""Matplotlib helpers for clean, print-ready mathematical diagrams.

Produces 300 DPI PNG assets with consistent navy/blue/amber styling aligned
with Tutor Hub's A4 DOCX template.
"""

from __future__ import annotations

import math
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Circle

CM_TO_INCH = 1.0 / 2.54
PALETTE_NAVY = "#1B365D"
PALETTE_BLUE = "#2B6CB0"
PALETTE_AMBER = "#D97706"
PALETTE_TEXT = "#1A1A1A"
PALETTE_GRID = "#E2E8F0"


def setup_figure(
    width_cm: float = 11.0,
    height_cm: float = 7.5,
    dpi: int = 300,
) -> tuple[plt.Figure, plt.Axes]:
    """Create a white-background figure sized in centimeters with equal aspect."""
    fig, ax = plt.subplots(
        figsize=(width_cm * CM_TO_INCH, height_cm * CM_TO_INCH),
        dpi=dpi,
    )
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")
    ax.set_aspect("equal", adjustable="box")
    ax.axis("off")
    return fig, ax


def save_figure(
    fig: plt.Figure,
    output_path: Path | str,
    dpi: int = 300,
    *,
    allow_external: bool = False,
) -> Path:
    """Save a figure tightly to PNG inside .../Bai_Soan/sources/ (unless allow_external=True)."""
    target = Path(output_path).resolve()
    if not allow_external:
        if target.parent.name.lower() != "sources" or target.parent.parent.name.lower() != "bai_soan":
            raise ValueError(
                f"Figure output must reside inside '.../Bai_Soan/sources/' (or pass allow_external=True), got: {target}"
            )
    target.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(
        target,
        dpi=dpi,
        bbox_inches="tight",
        pad_inches=0.08,
        facecolor="white",
    )
    plt.close(fig)
    return target


def draw_coordinate_axes(
    ax: plt.Axes,
    x_range: tuple[float, float] = (-5.0, 5.0),
    y_range: tuple[float, float] = (-5.0, 5.0),
    xlabel: str = "x",
    ylabel: str = "y",
    grid: bool = True,
) -> None:
    """Draw arrowed Cartesian axes through the origin with optional subtle grid."""
    xmin, xmax = x_range
    ymin, ymax = y_range
    ax.set_xlim(xmin, xmax)
    ax.set_ylim(ymin, ymax)

    if grid:
        x_ticks = range(math.ceil(xmin), math.floor(xmax) + 1)
        y_ticks = range(math.ceil(ymin), math.floor(ymax) + 1)
        for xv in x_ticks:
            if xv != 0:
                ax.plot([xv, xv], [ymin, ymax], color=PALETTE_GRID, lw=0.6, zorder=0)
        for yv in y_ticks:
            if yv != 0:
                ax.plot([xmin, xmax], [yv, yv], color=PALETTE_GRID, lw=0.6, zorder=0)

    ax.annotate(
        "",
        xy=(xmax, 0),
        xytext=(xmin, 0),
        arrowprops={"arrowstyle": "-|>", "color": PALETTE_TEXT, "lw": 1.1},
        zorder=1,
    )
    ax.annotate(
        "",
        xy=(0, ymax),
        xytext=(0, ymin),
        arrowprops={"arrowstyle": "-|>", "color": PALETTE_TEXT, "lw": 1.1},
        zorder=1,
    )
    ax.text(xmax, -0.25, xlabel, fontsize=10, fontstyle="italic", ha="right", va="top", color=PALETTE_TEXT)
    ax.text(0.2, ymax, ylabel, fontsize=10, fontstyle="italic", ha="left", va="top", color=PALETTE_TEXT)
    ax.text(-0.2, -0.2, "O", fontsize=9.5, fontstyle="italic", ha="right", va="top", color=PALETTE_TEXT)


def draw_point(
    ax: plt.Axes,
    xy: tuple[float, float],
    label: str,
    offset: tuple[float, float] = (6.0, 6.0),
    color: str = PALETTE_TEXT,
    size: float = 20.0,
) -> None:
    """Plot a geometric point marker with an offset label."""
    x, y = xy
    ax.scatter([x], [y], color=color, s=size, zorder=5)
    if label:
        ax.annotate(
            label,
            xy=(x, y),
            xytext=offset,
            textcoords="offset points",
            fontsize=10.5,
            fontweight="bold",
            color=color,
            zorder=6,
        )


def draw_segment(
    ax: plt.Axes,
    p1: tuple[float, float],
    p2: tuple[float, float],
    label: str | None = None,
    style: str = "-",
    color: str = PALETTE_NAVY,
    lw: float = 1.6,
) -> None:
    """Draw a straight segment between p1 and p2 with an optional midpoint label."""
    ax.plot([p1[0], p2[0]], [p1[1], p2[1]], linestyle=style, color=color, lw=lw, zorder=3)
    if label:
        mx = (p1[0] + p2[0]) / 2.0
        my = (p1[1] + p2[1]) / 2.0
        ax.annotate(
            label,
            xy=(mx, my),
            xytext=(0, 6),
            textcoords="offset points",
            ha="center",
            fontsize=9.5,
            color=color,
            zorder=6,
        )


def draw_right_angle(
    ax: plt.Axes,
    vertex: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    size: float = 0.35,
    color: str = PALETTE_NAVY,
    lw: float = 1.1,
) -> None:
    """Draw a square right-angle indicator at vertex along rays toward p1 and p2."""
    vx, vy = vertex
    u1x, u1y = p1[0] - vx, p1[1] - vy
    u2x, u2y = p2[0] - vx, p2[1] - vy
    n1 = math.hypot(u1x, u1y)
    n2 = math.hypot(u2x, u2y)
    if n1 == 0 or n2 == 0:
        return
    e1 = (u1x / n1 * size, u1y / n1 * size)
    e2 = (u2x / n2 * size, u2y / n2 * size)
    q1 = (vx + e1[0], vy + e1[1])
    q2 = (vx + e1[0] + e2[0], vy + e1[1] + e2[1])
    q3 = (vx + e2[0], vy + e2[1])
    ax.plot([q1[0], q2[0], q3[0]], [q1[1], q2[1], q3[1]], color=color, lw=lw, zorder=4)


def draw_circle(
    ax: plt.Axes,
    center: tuple[float, float],
    radius: float,
    label: str | None = None,
    color: str = PALETTE_NAVY,
    lw: float = 1.5,
    style: str = "-",
) -> Circle:
    """Draw a circle centered at center with radius and optional label."""
    patch = Circle(center, radius, fill=False, edgecolor=color, lw=lw, linestyle=style, zorder=2)
    ax.add_patch(patch)
    if label:
        ax.annotate(
            label,
            xy=(center[0] + radius * 0.72, center[1] + radius * 0.72),
            xytext=(4, 4),
            textcoords="offset points",
            fontsize=9.5,
            color=color,
            zorder=6,
        )
    return patch
