// Soft bodies with XPBD (extended position-based dynamics), in one file with no libraries.
//
// Each body is a ring of points held by three kinds of constraint: edges keep their length,
// every second point keeps its distance (so the skin resists bending), and the whole ring
// keeps its area (so it bulges when squashed, like something full of water). Bodies collide
// by pushing points that are inside another body out through its nearest edge.
//
// The same code builds to WebAssembly for the page and to a native test:
//   clang++ --target=wasm32 -O3 -nostdlib -Wl,--no-entry -Wl,--export-dynamic softbody.cpp -o softbody.wasm
//   g++ -O2 -DSOFTBODY_TEST softbody.cpp -o softbody && ./softbody
#ifdef __wasm__
#define EXPORT extern "C" __attribute__((visibility("default")))
// The compiler may turn a clearing loop into a call to memset, and there is no libc here.
extern "C" __attribute__((no_builtin("memset"))) void* memset(void* to, int value, unsigned long size) {
	for (unsigned long i = 0; i < size; i++) static_cast<unsigned char*>(to)[i] = static_cast<unsigned char>(value);
	return to;
}
#else
#define EXPORT extern "C"
#endif

namespace {

constexpr int kMaxPoints = 4096;
constexpr int kMaxBodies = 128;
constexpr float kPi = 3.14159265f;

struct Vec {
	float x = 0, y = 0;
	Vec operator+(Vec o) const { return {x + o.x, y + o.y}; }
	Vec operator-(Vec o) const { return {x - o.x, y - o.y}; }
	Vec operator*(float s) const { return {x * s, y * s}; }
	Vec& operator+=(Vec o) { x += o.x; y += o.y; return *this; }
	Vec& operator-=(Vec o) { x -= o.x; y -= o.y; return *this; }
};
float dot(Vec a, Vec b) { return a.x * b.x + a.y * b.y; }
float cross(Vec a, Vec b) { return a.x * b.y - a.y * b.x; }
float length(Vec a) { return __builtin_sqrtf(dot(a, a)); }
float minf(float a, float b) { return a < b ? a : b; }
float maxf(float a, float b) { return a > b ? a : b; }
float clampf(float v, float lo, float hi) { return maxf(lo, minf(v, hi)); }

// There is no libm in the browser build. Good to about 1e-3, which is plenty for a circle.
float sine(float a) {
	while (a > kPi) a -= 2 * kPi;
	while (a < -kPi) a += 2 * kPi;
	const float y = 4 / kPi * a - 4 / (kPi * kPi) * a * (a < 0 ? -a : a);
	return 0.225f * (y * (y < 0 ? -y : y) - y) + y;
}

struct Body {
	int first, count;
	float edge;  // rest length of an edge
	float skip;  // rest distance between every second point
	float area;
	float stiffness;
	Vec low, high;  // bounds, refreshed every substep
};

Vec position[kMaxPoints], previous[kMaxPoints], velocity[kMaxPoints];
Body bodies[kMaxBodies];
int pointCount = 0, bodyCount = 0;
float worldWidth = 100, worldHeight = 60;
float gravityX = 0, gravityY = 60;
int grabbed = -1;
Vec grabAt;

// One distance constraint. `compliance` is the inverse of stiffness: 0 is a rigid rod.
void solveDistance(int a, int b, float rest, float compliance, float dt) {
	const Vec d = position[b] - position[a];
	const float now = length(d);
	if (now < 1e-6f) return;
	const Vec push = d * ((now - rest) / now / (2 + compliance / (dt * dt)));
	position[a] += push;
	position[b] -= push;
}

float areaOf(const Body& body) {
	float sum = 0;
	for (int i = 0; i < body.count; i++) {
		sum += cross(position[body.first + i], position[body.first + (i + 1) % body.count]);
	}
	return sum / 2;
}

void solveArea(const Body& body, float dt) {
	const float error = areaOf(body) - body.area;
	float weight = 0;
	auto gradient = [&](int i) {
		const Vec before = position[body.first + (i + body.count - 1) % body.count];
		const Vec after = position[body.first + (i + 1) % body.count];
		return Vec{(after.y - before.y) / 2, (before.x - after.x) / 2};
	};
	static Vec grads[kMaxPoints];
	for (int i = 0; i < body.count; i++) {
		grads[i] = gradient(i);
		weight += dot(grads[i], grads[i]);
	}
	const float scale = error / (weight + 1e-5f / (dt * dt) + 1e-9f);
	for (int i = 0; i < body.count; i++) position[body.first + i] -= grads[i] * scale;
}

void refreshBounds(Body& body) {
	body.low = body.high = position[body.first];
	for (int i = 1; i < body.count; i++) {
		const Vec p = position[body.first + i];
		body.low = {minf(body.low.x, p.x), minf(body.low.y, p.y)};
		body.high = {maxf(body.high.x, p.x), maxf(body.high.y, p.y)};
	}
}

bool contains(const Body& body, Vec p) {
	bool inside = false;
	for (int i = 0, j = body.count - 1; i < body.count; j = i++) {
		const Vec a = position[body.first + i], b = position[body.first + j];
		if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
	}
	return inside;
}

// Pushes point `p` out of `body` through the nearest edge. The edge gives way by the same
// amount, split between its ends, so momentum is shared.
void pushOut(int p, const Body& body) {
	float best = 1e9f, bestT = 0;
	int bestA = 0, bestB = 0;
	Vec bestAt;
	for (int i = 0; i < body.count; i++) {
		const int a = body.first + i, b = body.first + (i + 1) % body.count;
		const Vec edge = position[b] - position[a];
		const float t = clampf(dot(position[p] - position[a], edge) / maxf(dot(edge, edge), 1e-9f), 0, 1);
		const Vec at = position[a] + edge * t;
		const Vec d = at - position[p];
		const float distance = dot(d, d);
		if (distance < best) best = distance, bestT = t, bestA = a, bestB = b, bestAt = at;
	}
	const Vec push = bestAt - position[p];
	const float wa = 1 - bestT, wb = bestT;
	const float share = 1 / (1 + wa * wa + wb * wb);
	position[p] += push * share;
	position[bestA] -= push * (share * wa);
	position[bestB] -= push * (share * wb);
	// Friction: lose some of the sliding between the two surfaces.
	const Vec slide = (position[p] - previous[p]) - ((position[bestA] - previous[bestA]) * wa + (position[bestB] - previous[bestB]) * wb);
	const float size = length(push);
	if (size > 1e-6f) {
		const Vec normal = push * (1 / size);
		position[p] -= (slide - normal * dot(slide, normal)) * 0.15f;
	}
}

void substep(float dt) {
	for (int i = 0; i < pointCount; i++) {
		velocity[i] += Vec{gravityX, gravityY} * dt;
		previous[i] = position[i];
		position[i] += velocity[i] * dt;
	}
	if (grabbed >= 0) {
		// Pull the whole body, the grabbed point hardest, so it hangs instead of tearing.
		const Vec pull = (grabAt - position[grabbed]) * 0.25f;
		for (int b = 0; b < bodyCount; b++) {
			const Body& body = bodies[b];
			if (grabbed < body.first || grabbed >= body.first + body.count) continue;
			for (int i = 0; i < body.count; i++) position[body.first + i] += pull * 0.12f;
		}
		position[grabbed] += pull;
	}
	for (int b = 0; b < bodyCount; b++) {
		const Body& body = bodies[b];
		for (int i = 0; i < body.count; i++) {
			solveDistance(body.first + i, body.first + (i + 1) % body.count, body.edge, 0, dt);
			solveDistance(body.first + i, body.first + (i + 2) % body.count, body.skip, body.stiffness, dt);
		}
		solveArea(body, dt);
		refreshBounds(bodies[b]);
	}
	for (int b = 0; b < bodyCount; b++) {
		for (int o = 0; o < bodyCount; o++) {
			const Body &body = bodies[b], &other = bodies[o];
			if (b == o || body.high.x < other.low.x || body.low.x > other.high.x || body.high.y < other.low.y || body.low.y > other.high.y) continue;
			for (int i = 0; i < body.count; i++) {
				const int p = body.first + i;
				const Vec at = position[p];
				if (at.x < other.low.x || at.x > other.high.x || at.y < other.low.y || at.y > other.high.y) continue;
				if (contains(other, at)) pushOut(p, other);
			}
		}
	}
	for (int i = 0; i < pointCount; i++) {
		Vec& p = position[i];
		if (p.y > worldHeight) {
			p.y = worldHeight;
			p.x -= (p.x - previous[i].x) * 0.35f;
		}
		p.y = maxf(p.y, -200);
		p.x = clampf(p.x, 0, worldWidth);
		velocity[i] = (p - previous[i]) * (0.9995f / dt);
	}
}

}  // namespace

EXPORT void reset(float width, float height) {
	worldWidth = width;
	worldHeight = height;
	pointCount = bodyCount = 0;
	grabbed = -1;
}

EXPORT int addBody(float x, float y, float radius, int count, float softness) {
	if (bodyCount >= kMaxBodies || pointCount + count > kMaxPoints || count < 6) return -1;
	Body& body = bodies[bodyCount];
	body.first = pointCount;
	body.count = count;
	body.stiffness = softness;
	for (int i = 0; i < count; i++) {
		const float angle = 2 * kPi * i / count;
		position[pointCount] = {x + sine(angle + kPi / 2) * radius, y + sine(angle) * radius};
		previous[pointCount] = position[pointCount];
		velocity[pointCount] = {};
		pointCount++;
	}
	body.edge = length(position[body.first + 1] - position[body.first]);
	body.skip = length(position[body.first + 2] - position[body.first]);
	body.area = areaOf(body);
	refreshBounds(body);
	return bodyCount++;
}

EXPORT void step(float dt) {
	constexpr int kSubsteps = 10;
	dt = minf(dt, 1.0f / 30);
	for (int i = 0; i < kSubsteps; i++) substep(dt / kSubsteps);
}

EXPORT void setGravity(float x, float y) { gravityX = x, gravityY = y; }
EXPORT void resize(float width, float height) { worldWidth = width, worldHeight = height; }

EXPORT int grab(float x, float y, float reach) {
	grabAt = {x, y};
	float best = reach * reach;
	grabbed = -1;
	for (int b = 0; b < bodyCount; b++) {
		const bool inside = contains(bodies[b], grabAt);
		for (int i = 0; i < bodies[b].count; i++) {
			const Vec d = position[bodies[b].first + i] - grabAt;
			const float distance = dot(d, d);
			if (distance < best || (inside && grabbed < bodies[b].first)) best = distance, grabbed = bodies[b].first + i;
		}
	}
	return grabbed;
}
EXPORT void drag(float x, float y) { grabAt = {x, y}; }
EXPORT void release() { grabbed = -1; }

EXPORT const float* points() { return &position[0].x; }
EXPORT int bodyTotal() { return bodyCount; }
EXPORT int firstPoint(int body) { return bodies[body].first; }
EXPORT int pointTotal(int body) { return bodies[body].count; }

#ifdef SOFTBODY_TEST
#include <chrono>
#include <cstdio>
#include <cstdlib>

static void check(const char* name, bool ok) {
	std::printf("%s %s\n", ok ? "ok  " : "FAIL", name);
	if (!ok) std::exit(1);
}

int main() {
	reset(100, 60);
	for (int i = 0; i < 48; i++) addBody(8 + (i % 8) * 12.0f, 50 - (i / 8) * 11.0f, 4 + i % 3, 20, 0.0004f);
	const auto began = std::chrono::steady_clock::now();
	for (int i = 0; i < 60 * 12; i++) step(1.0f / 60);
	const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - began).count();
	float worst = 0, fastest = 0;
	int overlapping = 0;
	bool finite = true, inside = true;
	for (int b = 0; b < bodyCount; b++) {
		worst = maxf(worst, __builtin_fabsf(areaOf(bodies[b]) / bodies[b].area - 1));
		for (int i = 0; i < bodies[b].count; i++) {
			const Vec p = position[bodies[b].first + i];
			finite = finite && p.x == p.x && p.y == p.y;
			inside = inside && p.x >= 0 && p.x <= 100 && p.y <= 60;
			fastest = maxf(fastest, length(velocity[bodies[b].first + i]));
			for (int o = 0; o < bodyCount; o++) {
				// Points a hair inside are normal between substeps. Shrink towards nothing to skip them.
				if (o != b && contains(bodies[o], p)) overlapping++;
			}
		}
	}
	std::printf("     48 bodies, 960 points: %.2f ms per frame, area within %.1f%%, %d points touching\n", ms / 720, worst * 100, overlapping);
	check("nothing blows up", finite);
	check("nothing leaves the world", inside);
	check("squashed bodies keep their area", worst < 0.08f);
	check("the pile comes to rest", fastest < 6);
	grab(50, 40, 100);
	for (int i = 0; i < 300; i++) drag(50 + 40 * sine(i * 0.3f), 20), step(1.0f / 60);
	release();
	finite = true;
	for (int i = 0; i < pointCount; i++) finite = finite && position[i].x == position[i].x;
	check("being thrown around doesn't break it", finite);
}
#endif
