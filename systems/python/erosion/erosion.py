"""Carves mountains with rain, and exports them as a heightmap Roblox Studio can import.

    python erosion.py out/ --size 384 --drops 60000 --seed 7

Drops land at random, roll downhill, pick up rock while they are fast and drop it when they
slow down. Thousands of them cut valleys, join them into rivers and leave fans of sediment at
the bottom, which plain noise can never give you.

Writes height.png (16-bit, for engines), color.png (the matching material map for Studio's
Terrain Importer) and relief.png (before and after, lit from the side). Standard library only.
"""
import argparse
import math
import random
import struct
import time
import zlib
from pathlib import Path


def write_png(path, width, height, rows, *, gray16=False):
    """rows: one bytes object per line. RGB unless gray16."""
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    head = struct.pack(">IIBBBBB", width, height, 16 if gray16 else 8, 0 if gray16 else 2, 0, 0, 0)
    raw = b"".join(b"\0" + row for row in rows)
    Path(path).write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def make_noise(seed):
    order = list(range(256))
    random.Random(seed).shuffle(order)
    order += order
    slopes = [(math.cos(i / 16 * math.tau), math.sin(i / 16 * math.tau)) for i in range(16)]

    def noise(x, y):
        xi, yi = math.floor(x), math.floor(y)
        fx, fy = x - xi, y - yi
        xi &= 255
        yi &= 255
        u, v = fx * fx * fx * (fx * (fx * 6 - 15) + 10), fy * fy * fy * (fy * (fy * 6 - 15) + 10)

        def corner(ox, oy):
            gx, gy = slopes[order[order[xi + ox] + yi + oy] & 15]
            return gx * (fx - ox) + gy * (fy - oy)
        top = corner(0, 0) + u * (corner(1, 0) - corner(0, 0))
        low = corner(0, 1) + u * (corner(1, 1) - corner(0, 1))
        return top + v * (low - top)
    return noise


def raw_terrain(size, seed):
    """Ridged noise, with its own coordinates bent by more noise, inside a soft island edge."""
    noise = make_noise(seed)
    out = [0.0] * (size * size)
    for y in range(size):
        for x in range(size):
            u, v = x / size * 3.2, y / size * 3.2
            wx = u + 0.55 * noise(u * 1.3 + 7.1, v * 1.3 + 2.4)
            wy = v + 0.55 * noise(u * 1.3 + 1.7, v * 1.3 + 9.2)
            total, amp, freq, weight = 0.0, 0.5, 1.0, 1.0
            for _ in range(6):
                ridge = 1 - abs(noise(wx * freq, wy * freq)) * 1.7
                ridge = max(ridge, 0) ** 2 * weight
                weight = min(max(ridge * 1.6, 0), 1)
                total += ridge * amp
                amp *= 0.47
                freq *= 2.05
            edge = max(abs(x / size * 2 - 1), abs(y / size * 2 - 1))
            fall = 1 - max(0, min((edge - 0.55) / 0.45, 1)) ** 2
            out[y * size + x] = total * fall
    low, high = min(out), max(out)
    return [(h - low) / (high - low) for h in out]


def make_brush(radius):
    cells = []
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            d = math.hypot(dx, dy)
            if d < radius:
                cells.append((dx, dy, radius - d))
    total = sum(w for _, _, w in cells)
    return [(dx, dy, w / total) for dx, dy, w in cells]


def erode(heights, size, drops, seed, *, inertia=0.06, capacity=5.0, erosion=0.3, deposition=0.25,
          evaporation=0.02, gravity=4.0, steps=48, radius=3):
    """Changes heights in place. Returns how many drops crossed each cell."""
    rng = random.Random(seed)
    brush = make_brush(radius)
    offsets = [(dy * size + dx, w) for dx, dy, w in brush]
    flow = [0] * (size * size)
    low, high = radius + 1, size - radius - 2
    for _ in range(drops):
        x, y = rng.uniform(low, high), rng.uniform(low, high)
        dx = dy = 0.0
        speed, water, load = 1.0, 1.0, 0.0
        for _ in range(steps):
            xi, yi = int(x), int(y)
            fx, fy = x - xi, y - yi
            at = yi * size + xi
            h00, h10, h01, h11 = heights[at], heights[at + 1], heights[at + size], heights[at + size + 1]
            gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy
            gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx
            here = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy
            dx = dx * inertia - gx * (1 - inertia)
            dy = dy * inertia - gy * (1 - inertia)
            size_ = math.hypot(dx, dy)
            if size_ < 1e-9:
                break
            dx /= size_
            dy /= size_
            x += dx
            y += dy
            if not (low <= x < high and low <= y < high):
                break
            flow[at] += 1
            nx, ny = int(x), int(y)
            tx, ty = x - nx, y - ny
            to = ny * size + nx
            there = (heights[to] * (1 - tx) + heights[to + 1] * tx) * (1 - ty) + (heights[to + size] * (1 - tx) + heights[to + size + 1] * tx) * ty
            change = there - here
            room = max(-change, 0.0004) * speed * water * capacity
            if load > room or change > 0:
                # Uphill: fill the pit behind, but never above the drop. Otherwise settle a share.
                drop = min(change, load) if change > 0 else (load - room) * deposition
                load -= drop
                heights[at] += drop * (1 - fx) * (1 - fy)
                heights[at + 1] += drop * fx * (1 - fy)
                heights[at + size] += drop * (1 - fx) * fy
                heights[at + size + 1] += drop * fx * fy
            else:
                # Never dig deeper than the step down, or drops would drill holes, and stop at
                # sea level, where a river has nowhere left to fall.
                dig = min((room - load) * erosion, -change, max(there, 0) * 0.5)
                for offset, weight in offsets:
                    heights[at + offset] -= dig * weight
                load += dig
            speed = math.sqrt(max(speed * speed - change * gravity * 8, 0.01))
            water *= 1 - evaporation
    return flow


def normal(heights, size, x, y, scale):
    at = y * size + x
    left, right = heights[at - (x > 0)], heights[at + (x < size - 1)]
    up, down = heights[at - size * (y > 0)], heights[at + size * (y < size - 1)]
    nx, ny = (left - right) * scale, (up - down) * scale
    n = 1 / math.sqrt(nx * nx + ny * ny + 1)
    return nx * n, ny * n, n


def mix(a, b, t):
    t = min(max(t, 0), 1)
    return tuple(p + (q - p) * t for p, q in zip(a, b))


def shade(heights, flow, size):
    """Low sun, long shadows, rivers catching the light."""
    scale = size * 0.22
    light = (-0.72, -0.42, 0.55)
    rows = []
    # Shadows: walk towards the sun and see if anything is higher.
    for y in range(size):
        row = bytearray()
        for x in range(size):
            h = heights[y * size + x]
            nx, ny, nz = normal(heights, size, x, y, scale)
            sun = max(nx * light[0] + ny * light[1] + nz * light[2], 0)
            for i in range(1, 26):
                sx, sy = int(x - 0.86 * i * 1.6), int(y - 0.5 * i * 1.6)
                if not (0 <= sx < size and 0 <= sy < size):
                    break
                if heights[sy * size + sx] > h + i * 1.6 / scale * 0.62:
                    sun *= 0.22
                    break
            rock = mix((16, 40, 42), (110, 58, 30), (h - 0.05) * 2.2)
            rock = mix(rock, (250, 214, 168), (h - 0.55) * 2.4)
            lit = mix(tuple(c * 0.30 for c in rock), tuple(min(c * 1.7 + 24, 255) for c in rock), sun * 1.15)
            if flow is not None:
                river = min(max(math.log(1 + flow[y * size + x]) - 2.6, 0) / 2.4, 1) * (1 - h * 0.6)
                lit = mix(lit, (120, 214, 205), river * 0.75)
            row += bytes(int(min(max(c, 0), 255)) for c in lit)
        rows.append(bytes(row))
    return rows


# Colours from Studio's default palette for imported terrain colour maps.
MATERIALS = {"Water": (12, 84, 92), "Sand": (143, 126, 95), "Grass": (106, 127, 63), "Rock": (102, 108, 111), "Snow": (195, 199, 218)}


def material_map(heights, flow, size):
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            h = heights[y * size + x]
            steep = 1 - normal(heights, size, x, y, size * 0.22)[2]
            if h < 0.05 or (flow[y * size + x] > 60 and h < 0.45):
                kind = "Water"
            elif h < 0.09:
                kind = "Sand"
            elif steep > 0.22:
                kind = "Rock"
            else:
                kind = "Snow" if h > 0.68 else "Grass"
            row += bytes(MATERIALS[kind])
        rows.append(bytes(row))
    return rows


def roughness(heights, size):
    return sum(abs(heights[y * size + x] - heights[y * size + x + 1]) for y in range(size) for x in range(size - 1)) / size / size


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("out", type=Path)
    parser.add_argument("--size", type=int, default=384)
    parser.add_argument("--drops", type=int, default=60000)
    parser.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    size = args.size
    began = time.perf_counter()
    before = raw_terrain(size, args.seed)
    after = before[:]
    flow = erode(after, size, args.drops, args.seed)
    low, high = min(after), max(after)
    after = [(h - low) / (high - low) for h in after]
    write_png(args.out / "height.png", size, size, [struct.pack(f">{size}H", *(int(h * 65535) for h in after[y * size:(y + 1) * size])) for y in range(size)], gray16=True)
    write_png(args.out / "color.png", size, size, material_map(after, flow, size))
    left, right = shade(before, None, size), shade(after, flow, size)
    write_png(args.out / "relief.png", size * 2, size, [a + b for a, b in zip(left, right)])
    print(f"{args.drops} drops on {size}x{size} in {time.perf_counter() - began:.1f} s")


if __name__ == "__main__":
    main()
