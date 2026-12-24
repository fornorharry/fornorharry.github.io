import java.awt.image.BufferedImage;
import java.io.File;
import java.util.SplittableRandom;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.IntStream;
import javax.imageio.ImageIO;

/**
 * A path tracer for voxel worlds: the kind of tool that bakes lighting for a blocky game.
 *
 * <p>Light bounces around for real. Every pixel follows hundreds of paths through the voxel
 * grid, and at every hit a shadow ray is also sent to one lamp picked by brightness, which is
 * what makes a night scene with hundreds of small lights come out clean. Fog scatters light on
 * the way, so lamps get halos.
 *
 * <pre>java Lantern.java out.png [width] [samples] [threads]</pre>
 *
 * <p>No libraries. The scene is an oil rig in a night sea, built in code below.
 */
public final class Lantern {
    static final int W = 150, H = 96, D = 110;
    static final byte AIR = 0, STEEL = 1, RUST = 2, RED = 3, WHITE = 4, YELLOW = 5, LAMP = 6, WINDOW = 7, BEACON = 8, GRATE = 9, TEAL = 10;
    static final float[][] COLOR = {
        {0, 0, 0}, {.20f, .22f, .23f}, {.34f, .15f, .07f}, {.52f, .05f, .04f}, {.62f, .62f, .58f}, {.75f, .46f, .04f},
        {1, .74f, .42f}, {1, .82f, .55f}, {1, .10f, .05f}, {.10f, .11f, .11f}, {.05f, .30f, .28f},
    };
    static final float[] GLOW = {0, 0, 0, 0, 0, 0, 26, 5, 34, 0, 0};
    static final float SEA = 9.5f, FOG = 0.0032f;

    final byte[] grid = new byte[W * H * D];
    int[] lights = new int[4096];
    int lightCount;
    float[] lightPick;

    // ---- scene ----

    void set(int x, int y, int z, byte v) {
        if (x >= 0 && y >= 0 && z >= 0 && x < W && y < H && z < D) grid[(y * D + z) * W + x] = v;
    }

    byte at(int x, int y, int z) {
        return x < 0 || y < 0 || z < 0 || x >= W || y >= H || z >= D ? AIR : grid[(y * D + z) * W + x];
    }

    void box(int x0, int y0, int z0, int x1, int y1, int z1, byte v) {
        for (int y = y0; y <= y1; y++) for (int z = z0; z <= z1; z++) for (int x = x0; x <= x1; x++) set(x, y, z, v);
    }

    void beam(float x0, float y0, float z0, float x1, float y1, float z1, byte v) {
        int n = (int) (Math.max(Math.abs(x1 - x0), Math.max(Math.abs(y1 - y0), Math.abs(z1 - z0))) * 1.5f) + 1;
        for (int i = 0; i <= n; i++) {
            float t = (float) i / n;
            set(Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), Math.round(z0 + (z1 - z0) * t), v);
        }
    }

    void railing(int x0, int z0, int x1, int z1, int y) {
        for (int x = x0; x <= x1; x++) for (int z : new int[] {z0, z1}) {
            set(x, y + 2, z, YELLOW);
            if (x % 4 == 0) set(x, y + 1, z, YELLOW);
        }
        for (int z = z0; z <= z1; z++) for (int x : new int[] {x0, x1}) {
            set(x, y + 2, z, YELLOW);
            if (z % 4 == 0) set(x, y + 1, z, YELLOW);
        }
    }

    void buildRig() {
        SplittableRandom random = new SplittableRandom(4);
        int x0 = 38, x1 = 110, z0 = 34, z1 = 78, deck = 34;
        int[] legsX = {42, 64, 85, 106}, legsZ = {38, 74};
        for (int z : legsZ) {
            for (int i = 0; i < 4; i++) {
                box(legsX[i] - 1, 0, z - 1, legsX[i] + 1, deck, z + 1, RUST);
                if (i < 3) {
                    beam(legsX[i], 12, z, legsX[i + 1], 31, z, STEEL);
                    beam(legsX[i], 31, z, legsX[i + 1], 12, z, STEEL);
                    beam(legsX[i], 21, z, legsX[i + 1], 21, z, STEEL);
                }
            }
        }
        for (int x : legsX) {
            beam(x, 12, 38, x, 31, 74, STEEL);
            beam(x, 31, 38, x, 12, 74, STEEL);
        }
        // Two decks and what stands on them.
        box(x0, deck, z0, x1, deck + 1, z1, STEEL);
        railing(x0, z0, x1, z1, deck + 1);
        for (int x = x0 + 3; x < x1; x += 6) for (int z : new int[] {z0, z1}) set(x, deck - 1, z, LAMP);
        for (int i = 0; i < 9; i++) {
            int x = x0 + 4 + (i % 5) * 12, z = z0 + 3 + (i / 5) * 9;
            byte c = new byte[] {RED, TEAL, WHITE, RED, YELLOW}[random.nextInt(5)];
            int tall = 5 + (random.nextInt(3) == 0 ? 6 : 0);
            box(x, deck + 2, z, x + 9, deck + 1 + tall, z + 5, c);
            for (int k = x + 1; k < x + 9; k += 2) for (int y = deck + 3; y < deck + 1 + tall; y++) if ((y - deck) % 6 != 1) set(k, y, z, GRATE);
        }
        box(76, deck + 2, 52, 108, deck + 20, 74, WHITE);
        for (int floor = 0; floor < 4; floor++) {
            int y = deck + 5 + floor * 4;
            for (int x = 78; x < 107; x += 3) if (random.nextInt(10) < 7) box(x, y, 52, x + 1, y + 1, 52, WINDOW);
            for (int z = 54; z < 73; z += 3) if (random.nextInt(10) < 7) box(76, y, z, 76, y + 1, z + 1, WINDOW);
            box(75, y - 2, 51, 109, y - 2, 51, GRATE);
        }
        box(80, deck + 21, 54, 106, deck + 22, 73, TEAL); // helideck
        for (int i = 0; i < 360; i += 4) set((int) Math.round(93 + 8 * Math.cos(Math.toRadians(i))), deck + 22, (int) Math.round(63.5 + 8 * Math.sin(Math.toRadians(i))), YELLOW);
        for (int[] c : new int[][] {{80, 54}, {106, 54}, {80, 73}, {106, 73}, {93, 54}}) set(c[0], deck + 23, c[1], LAMP);
        // Derrick.
        int cx = 58, cz = 62;
        for (int y = 0; y <= 40; y++) {
            float w = 8 - y * 0.15f;
            for (int s = 0; s < 4; s++) {
                int sx = s < 2 ? -1 : 1, sz = s % 2 == 0 ? -1 : 1;
                set(Math.round(cx + sx * w), deck + 2 + y, Math.round(cz + sz * w), RED);
            }
            if (y % 8 == 0) for (float k = -w; k <= w; k++) {
                set(Math.round(cx + k), deck + 2 + y, Math.round(cz - w), RED);
                set(Math.round(cx + k), deck + 2 + y, Math.round(cz + w), RED);
                set(Math.round(cx - w), deck + 2 + y, Math.round(cz + k), RED);
                set(Math.round(cx + w), deck + 2 + y, Math.round(cz + k), RED);
            }
            float zig = (y % 16 < 8 ? y % 8 : 8 - y % 8) / 8f * 2 - 1;
            set(Math.round(cx + zig * w), deck + 2 + y, Math.round(cz - w), RED);
            set(Math.round(cx - w), deck + 2 + y, Math.round(cz + zig * w), RED);
            set(cx, deck + 2 + y, cz, STEEL);
            if (y % 10 == 6) {
                set(Math.round(cx - w), deck + 3 + y, Math.round(cz - w) - 1, LAMP);
                set(Math.round(cx + w), deck + 3 + y, Math.round(cz - w) - 1, LAMP);
            }
        }
        box(cx - 2, deck + 43, cz - 2, cx + 2, deck + 44, cz + 2, STEEL);
        set(cx, deck + 46, cz, BEACON);
        set(cx, deck + 45, cz, STEEL);
        // Cranes.
        box(43, deck + 2, 70, 45, deck + 22, 72, YELLOW);
        beam(44, deck + 22, 71, 14, deck + 38, 60, YELLOW);
        beam(44, deck + 25, 71, 14, deck + 39, 60, YELLOW);
        beam(14, deck + 37, 60, 14, deck + 12, 60, STEEL);
        set(14, deck + 40, 60, BEACON);
        beam(110, deck + 1, 60, 136, deck + 22, 48, STEEL); // flare boom
        box(135, deck + 22, 47, 137, deck + 24, 49, LAMP);
        for (int i = 0; i < 12; i++) set(x0 + 2 + random.nextInt(34), deck + 9 + random.nextInt(8), z0 + 1 + random.nextInt(12), LAMP);
        for (int x = 44; x < 106; x += 14) set(x, 20, 38, LAMP);
        collectLights();
    }

    void collectLights() {
        float[] weight = new float[lights.length];
        float total = 0;
        for (int i = 0; i < grid.length; i++) {
            if (GLOW[grid[i]] > 0 && lightCount < lights.length) {
                total += GLOW[grid[i]];
                weight[lightCount] = total;
                lights[lightCount++] = i;
            }
        }
        lightPick = new float[lightCount];
        for (int i = 0; i < lightCount; i++) lightPick[i] = weight[i] / total;
    }

    // ---- tracing ----

    /** What a ray hit. Reused, so tracing allocates nothing. */
    static final class Hit {
        float t, nx, ny, nz;
        byte block;
        boolean water;
    }

    static float swell(float x, float z) {
        return (float) (Math.sin(x * .16 + z * .05) * .6 + Math.sin(x * .07 - z * .19 + 1) * .7 + Math.sin(x * .43 + z * .37) * .22 + Math.sin(z * .81 - x * .29) * .12);
    }

    /** Walks the grid cell by cell (Amanatides and Woo). Returns false if nothing was hit. */
    boolean trace(float ox, float oy, float oz, float dx, float dy, float dz, float limit, Hit hit) {
        hit.water = false;
        float seaT = Float.MAX_VALUE;
        if (dy < -1e-5f && oy > SEA) seaT = (SEA - oy) / dy;
        limit = Math.min(limit, seaT);
        float ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
        float ax = -ox * ix, bx = (W - ox) * ix, ay = -oy * iy, by = (H - oy) * iy, az = -oz * iz, bz = (D - oz) * iz;
        float near = Math.max(0, Math.max(Math.min(ax, bx), Math.max(Math.min(ay, by), Math.min(az, bz))));
        float far = Math.min(Math.max(ax, bx), Math.min(Math.max(ay, by), Math.max(az, bz)));
        if (near < far && near < limit) {
            float px = ox + dx * (near + 1e-3f), py = oy + dy * (near + 1e-3f), pz = oz + dz * (near + 1e-3f);
            int x = (int) Math.floor(px), y = (int) Math.floor(py), z = (int) Math.floor(pz);
            int sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
            float tx = (x + (dx > 0 ? 1 : 0) - ox) * ix, ty = (y + (dy > 0 ? 1 : 0) - oy) * iy, tz = (z + (dz > 0 ? 1 : 0) - oz) * iz;
            float gx = Math.abs(ix), gy = Math.abs(iy), gz = Math.abs(iz), t = near;
            int axis = near == Math.min(ax, bx) ? 0 : near == Math.min(ay, by) ? 1 : 2;
            while (x >= 0 && y >= 0 && z >= 0 && x < W && y < H && z < D && t < limit) {
                byte block = grid[(y * D + z) * W + x];
                if (block != AIR) {
                    hit.t = t;
                    hit.block = block;
                    hit.nx = axis == 0 ? -sx : 0;
                    hit.ny = axis == 1 ? -sy : 0;
                    hit.nz = axis == 2 ? -sz : 0;
                    return true;
                }
                if (tx < ty && tx < tz) { t = tx; tx += gx; x += sx; axis = 0; }
                else if (ty < tz) { t = ty; ty += gy; y += sy; axis = 1; }
                else { t = tz; tz += gz; z += sz; axis = 2; }
            }
        }
        if (seaT < Float.MAX_VALUE && limit == seaT) {
            float x = ox + dx * seaT, z = oz + dz * seaT, e = .05f, flat = 1 / (1 + seaT * .004f);
            float h = swell(x, z);
            float nx = (h - swell(x + e, z)) / e * .55f * flat, nz = (h - swell(x, z + e)) / e * .55f * flat;
            float n = (float) (1 / Math.sqrt(nx * nx + 1 + nz * nz));
            hit.t = seaT;
            hit.block = AIR;
            hit.water = true;
            hit.nx = nx * n;
            hit.ny = n;
            hit.nz = nz * n;
            return true;
        }
        return false;
    }

    static void sky(float dy, float[] out, float r, float g, float b) {
        float up = Math.max(dy, 0), k = (float) Math.exp(-up * 5);
        out[0] += r * (.010f + .034f * k);
        out[1] += g * (.021f + .064f * k);
        out[2] += b * (.027f + .066f * k);
    }

    /** Light from one lamp, picked in proportion to its brightness, at a point. */
    void lamp(float x, float y, float z, float nx, float ny, float nz, boolean fog, float r, float g, float b, float[] out, SplittableRandom rng, Hit scratch) {
        float u = (float) rng.nextDouble();
        int lo = 0, hi = lightCount - 1;
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (lightPick[mid] < u) lo = mid + 1; else hi = mid;
        }
        float chance = lightPick[lo] - (lo > 0 ? lightPick[lo - 1] : 0);
        int cell = lights[lo], cx = cell % W, cz = cell / W % D, cy = cell / W / D;
        float lx = cx + (float) rng.nextDouble() - x, ly = cy + (float) rng.nextDouble() - y, lz = cz + (float) rng.nextDouble() - z;
        float d2 = lx * lx + ly * ly + lz * lz, d = (float) Math.sqrt(d2);
        lx /= d; ly /= d; lz /= d;
        float facing = fog ? .0796f : (nx * lx + ny * ly + nz * lz) * .3183f;
        if (facing <= 0) return;
        if (!trace(x, y, z, lx, ly, lz, d + 2, scratch) || scratch.water || GLOW[scratch.block] == 0 || Math.abs(scratch.t - d) > 1.8f) return;
        byte kind = grid[cell];
        float power = GLOW[kind] * 1.2f * facing / (Math.max(d2, .6f) * chance) * (float) Math.exp(-d * FOG);
        power = Math.min(power, fog ? 1.5f : 25); // Clamps the rare wild sample instead of leaving a white dot.
        out[0] += r * COLOR[kind][0] * power;
        out[1] += g * COLOR[kind][1] * power;
        out[2] += b * COLOR[kind][2] * power;
    }

    void path(float ox, float oy, float oz, float dx, float dy, float dz, float[] out, SplittableRandom rng, Hit hit, Hit scratch) {
        float r = 1, g = 1, b = 1;
        boolean sharp = true; // The last bounce was the camera or a mirror, so lamps are seen directly.
        for (int bounce = 0; bounce < 6; bounce++) {
            boolean struck = trace(ox, oy, oz, dx, dy, dz, 900, hit);
            float fog = (float) -Math.log(1 - rng.nextDouble()) / FOG;
            if (fog < (struck ? hit.t : 500)) {
                ox += dx * fog; oy += dy * fog; oz += dz * fog;
                if (oy > 130) { sky(dy, out, r, g, b); return; }
                r *= .82f; g *= .88f; b *= .88f;
                lamp(ox, oy, oz, 0, 0, 0, true, r, g, b, out, rng, scratch);
                double z = rng.nextDouble() * 2 - 1, a = rng.nextDouble() * Math.PI * 2, s = Math.sqrt(1 - z * z);
                dx = (float) (s * Math.cos(a)); dy = (float) (s * Math.sin(a)); dz = (float) z;
                sharp = false;
                continue;
            }
            if (!struck) { sky(dy, out, r, g, b); return; }
            ox += dx * hit.t; oy += dy * hit.t; oz += dz * hit.t;
            if (hit.water) {
                float cos = -(dx * hit.nx + dy * hit.ny + dz * hit.nz);
                float fresnel = (float) (.02 + .98 * Math.pow(1 - Math.max(cos, 0), 5));
                if (rng.nextDouble() > Math.max(fresnel, .12f)) {
                    out[0] += r * .0015f; out[1] += g * .0085f; out[2] += b * .0085f;
                    return;
                }
                float gain = fresnel / Math.max(fresnel, .12f);
                r *= gain; g *= gain; b *= gain;
                dx += 2 * cos * hit.nx; dy = Math.abs(dy + 2 * cos * hit.ny); dz += 2 * cos * hit.nz;
                oy = SEA + 1e-2f;
                sharp = true;
                continue;
            }
            float glow = GLOW[hit.block];
            float[] c = COLOR[hit.block];
            if (glow > 0) {
                if (sharp) { out[0] += r * c[0] * glow * .5f; out[1] += g * c[1] * glow * .5f; out[2] += b * c[2] * glow * .5f; }
                return;
            }
            float nx = hit.nx, ny = hit.ny, nz = hit.nz;
            ox += nx * 1e-2f; oy += ny * 1e-2f; oz += nz * 1e-2f;
            // Wet steel: some rays reflect instead of scattering.
            float shine = ny > .5f ? .16f : .06f;
            if (rng.nextDouble() < shine) {
                float k = 2 * (dx * nx + dy * ny + dz * nz);
                dx -= k * nx + (float) (rng.nextDouble() - .5) * .12f;
                dy -= k * ny + (float) (rng.nextDouble() - .5) * .12f;
                dz -= k * nz + (float) (rng.nextDouble() - .5) * .12f;
                sharp = true;
            } else {
                r *= c[0]; g *= c[1]; b *= c[2];
                lamp(ox, oy, oz, nx, ny, nz, false, r, g, b, out, rng, scratch);
                double z = rng.nextDouble() * 2 - 1, a = rng.nextDouble() * Math.PI * 2, s = Math.sqrt(1 - z * z);
                dx = nx + (float) (s * Math.cos(a)); dy = ny + (float) (s * Math.sin(a)); dz = nz + (float) z;
                sharp = false;
            }
            float n = (float) (1 / Math.sqrt(dx * dx + dy * dy + dz * dz + 1e-9));
            dx *= n; dy *= n; dz *= n;
            if (bounce > 1) {
                float keep = Math.min(.95f, Math.max(r, Math.max(g, b)) + .05f);
                if (rng.nextDouble() > keep) return;
                r /= keep; g /= keep; b /= keep;
            }
        }
    }

    float[] render(int width, int height, int samples, int threads) throws Exception {
        float[] image = new float[width * height * 3];
        float ex = -34, ey = 21, ez = -62, tx = 74, ty = 43, tz = 60;
        float fx = tx - ex, fy = ty - ey, fz = tz - ez, fl = (float) Math.sqrt(fx * fx + fy * fy + fz * fz);
        fx /= fl; fy /= fl; fz /= fl;
        float rl = (float) Math.hypot(fx, fz), rx = fz / rl, rz = -fx / rl;
        float ux = -fy * rz * -1, uy, uz;
        // up = forward x right, flipped to point up
        ux = fy * rz; uy = fz * rx - fx * rz; uz = -fy * rx;
        float us = uy < 0 ? -1 : 1;
        final float UX = ux * us, UY = uy * us, UZ = uz * us, FX = fx, FY = fy, FZ = fz;
        AtomicInteger done = new AtomicInteger();
        try (var pool = Executors.newFixedThreadPool(threads)) {
            var rows = IntStream.range(0, height).mapToObj(y -> pool.submit(() -> {
                SplittableRandom rng = new SplittableRandom(y * 7919L + 13);
                Hit hit = new Hit(), scratch = new Hit();
                float[] sum = new float[3], one = new float[3];
                for (int x = 0; x < width; x++) {
                    sum[0] = sum[1] = sum[2] = 0;
                    for (int s = 0; s < samples; s++) {
                        float u = ((x + (float) rng.nextDouble()) * 2 - width) / height * .31f;
                        float v = (height - (y + (float) rng.nextDouble()) * 2) / height * .31f;
                        float dx = FX + rx * u + UX * v, dy = FY + UY * v, dz = FZ + rz * u + UZ * v;
                        float n = (float) (1 / Math.sqrt(dx * dx + dy * dy + dz * dz));
                        one[0] = one[1] = one[2] = 0;
                        path(ex, ey, ez, dx * n, dy * n, dz * n, one, rng, hit, scratch);
                        for (int c = 0; c < 3; c++) sum[c] += Math.min(one[c], 12);
                    }
                    for (int c = 0; c < 3; c++) image[(y * width + x) * 3 + c] = sum[c] / samples;
                }
                done.incrementAndGet();
                return null;
            })).toList();
            for (var row : rows) row.get();
        }
        return image;
    }

    static BufferedImage develop(float[] image, int width, int height) {
        // Bloom: a wide, cheap blur of the brightest parts, added back.
        float[] bright = new float[image.length], blur = new float[image.length];
        for (int i = 0; i < image.length; i++) bright[i] = Math.max(0, image[i] - .9f);
        for (int radius : new int[] {width / 260 + 1, width / 90 + 1, width / 30 + 1}) {
            float[] pass = bright.clone(), next = new float[image.length];
            for (int axis = 0; axis < 4; axis++) {
                int stride = axis % 2 == 0 ? 3 : width * 3, count = axis % 2 == 0 ? width : height, lines = axis % 2 == 0 ? height : width;
                for (int line = 0; line < lines; line++) for (int c = 0; c < 3; c++) {
                    int base = (axis % 2 == 0 ? line * width : line) * 3 + c;
                    float run = 0;
                    for (int i = -radius; i < count; i++) {
                        if (i + radius < count) run += pass[base + (i + radius) * stride];
                        if (i - radius - 1 >= 0) run -= pass[base + (i - radius - 1) * stride];
                        if (i >= 0) next[base + i * stride] = run / (radius * 2 + 1);
                    }
                }
                float[] swap = pass; pass = next; next = swap;
            }
            for (int i = 0; i < blur.length; i++) blur[i] += pass[i] * .22f;
        }
        BufferedImage out = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) {
            int rgb = 0;
            float vx = (float) x / width * 2 - 1, vy = (float) y / height * 2 - 1, shade = 1 - .22f * (vx * vx + vy * vy);
            for (int c = 0; c < 3; c++) {
                float v = (image[(y * width + x) * 3 + c] + blur[(y * width + x) * 3 + c]) * 1.9f * shade;
                v = v * (2.51f * v + .03f) / (v * (2.43f * v + .59f) + .14f); // filmic curve
                rgb = rgb << 8 | (int) (Math.pow(Math.min(Math.max(v, 0), 1), 1 / 2.2) * 255 + .5);
            }
            out.setRGB(x, y, rgb);
        }
        return out;
    }

    static void check(String name, boolean ok) {
        System.out.println((ok ? "ok   " : "FAIL ") + name);
        if (!ok) System.exit(1);
    }

    public static void main(String[] args) throws Exception {
        Lantern scene = new Lantern();
        scene.buildRig();
        if (args.length > 0 && args[0].equals("test")) {
            // The fast grid walk must agree with checking every cell in tiny steps.
            SplittableRandom rng = new SplittableRandom(1);
            Hit hit = new Hit();
            int agree = 0, rays = 4000;
            for (int i = 0; i < rays; i++) {
                float ox = (float) rng.nextDouble() * W, oy = 12 + (float) rng.nextDouble() * 70, oz = -5;
                double a = rng.nextDouble() * 2 - 1, b = rng.nextDouble() * .3;
                float n = (float) (1 / Math.sqrt(a * a + b * b + 1)), dx = (float) a * n, dy = (float) b * n, dz = n;
                boolean struck = scene.trace(ox, oy, oz, dx, dy, dz, 400, hit);
                float slow = -1;
                for (float t = 0; t < 260; t += .01f) {
                    if (scene.at((int) Math.floor(ox + dx * t), (int) Math.floor(oy + dy * t), (int) Math.floor(oz + dz * t)) != AIR) { slow = t; break; }
                }
                if (struck ? slow >= 0 && Math.abs(slow - hit.t) < .05f || slow < 0 : slow < 0) agree++;
            }
            check(agree + " of " + rays + " rays agree with brute force", agree > rays * .995);
            float[] a = scene.render(80, 34, 4, 4), b = scene.render(80, 34, 4, 1);
            check("the picture doesn't depend on the thread count", java.util.Arrays.equals(a, b));
            boolean finite = true;
            for (float v : a) finite &= v >= 0 && v < 100;
            check("no broken pixels", finite);
            return;
        }
        String file = args.length > 0 ? args[0] : "rig.png";
        int width = args.length > 1 ? Integer.parseInt(args[1]) : 1600, samples = args.length > 2 ? Integer.parseInt(args[2]) : 64;
        int threads = args.length > 3 ? Integer.parseInt(args[3]) : Runtime.getRuntime().availableProcessors() / 2;
        int height = width * 100 / 239;
        long began = System.nanoTime();
        float[] image = scene.render(width, height, samples, threads);
        ImageIO.write(develop(image, width, height), "png", new File(file));
        System.out.printf("%s: %dx%d, %d paths a pixel, %d lamps, %.1f s on %d threads%n", file, width, height, samples, scene.lightCount, (System.nanoTime() - began) / 1e9, threads);
    }
}
