#version 300 es
// A storm at sea around a lit oil rig, in one fragment shader. No textures, no geometry.
//
//   Sea      Octaves of sharpened waves, each rotated and dragged by the one before, so
//            crests lean and break up. The surface is found by marching the height field.
//   Light    Fresnel sky reflection, light scattering through thin crests, foam where the
//            surface folds, and the rig's lamps smeared down the water.
//   Weather  Three layers of rain, fog that thickens with distance, and lightning that
//            lights the clouds from inside.
precision highp float;
uniform vec2 uSize;
uniform float uTime;
uniform vec2 uLook;    // -1..1, from the pointer
uniform float uStorm;  // 0 calm .. 1 gale
uniform int uDetail;   // octaves for shading
out vec4 color;

const float PI = 3.14159265;
const mat2 TURN = mat2(1.6, 1.2, -1.2, 1.6);

float hash(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}
float noise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float clouds(vec2 p) {
	float v = 0.0, a = 0.5;
	for (int i = 0; i < 5; i++) { v += a * noise(p); p = TURN * p + 3.1; a *= 0.5; }
	return v;
}

// One octave: two crossed waves bent by noise, then sharpened. `choppy` sets how peaked.
float wave(vec2 p, float choppy) {
	p += noise(p) * 2.0 - 1.0;
	vec2 w = 1.0 - abs(sin(p));
	vec2 s = abs(cos(p));
	w = mix(w, s, w);
	return pow(1.0 - pow(w.x * w.y, 0.65), choppy);
}
float sea(vec2 p, int octaves) {
	float freq = 0.16, amp = mix(0.35, 1.05, uStorm), choppy = mix(2.4, 4.2, uStorm), h = 0.0;
	float t = uTime * mix(0.6, 1.15, uStorm);
	// A long swell under everything.
	h += sin(p.x * 0.11 + p.y * 0.05 + t * 0.7) * amp * 0.7;
	p.x *= 0.75;
	for (int i = 0; i < octaves; i++) {
		h += (wave((p + t) * freq, choppy) + wave((p - t) * freq, choppy)) * amp;
		p = TURN * p;
		freq *= 1.0;
		amp *= 0.24;
		choppy = mix(choppy, 1.0, 0.2);
		freq *= 0.95;
	}
	return h;
}

vec3 lampColor = vec3(1.0, 0.72, 0.36);
const vec3 RIG = vec3(-9.0, 7.5, 62.0);

float flash() {
	float beat = floor(uTime * 0.23);
	float when = fract(uTime * 0.23);
	float on = step(0.62, hash(vec2(beat, 7.0)));
	return on * exp(-when * 26.0) * (0.6 + 0.4 * sin(when * 260.0)) * uStorm;
}

vec3 sky(vec3 d) {
	float up = max(d.y, 0.0);
	vec2 p = d.xz / (up + 0.18);
	float c = clouds(p * 0.9 + vec2(uTime * 0.025, uTime * 0.01));
	vec3 base = mix(vec3(0.050, 0.080, 0.085), vec3(0.012, 0.022, 0.028), smoothstep(0.0, 0.5, up));
	base += vec3(0.030, 0.042, 0.042) * smoothstep(0.35, 0.8, c);
	base += vec3(0.55, 0.68, 0.72) * flash() * smoothstep(0.25, 0.85, c) * (0.35 + 0.65 * noise(p * 0.7 + 9.0));
	// The rig's glow in the haze behind it.
	vec3 toRig = normalize(RIG);
	base += lampColor * 0.20 * pow(max(dot(d, toRig), 0.0), 90.0);
	return base;
}

float box(vec2 p, vec2 c, vec2 h) {
	vec2 d = abs(p - c) - h;
	return max(d.x, d.y);
}
float bar(vec2 p, vec2 a, vec2 b, float r) {
	vec2 pa = p - a, ba = b - a;
	return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}

// The rig is drawn flat on a plane far behind the first waves. rgb is light, a is cover.
vec4 rig(vec2 p) {
	float d = 1e3;
	for (int i = 0; i < 4; i++) {
		float x = -9.0 + float(i) * 6.0;
		d = min(d, box(p, vec2(x, -3.0), vec2(0.45, 7.0)));
		if (i < 3) {
			d = min(d, bar(p, vec2(x, -4.0), vec2(x + 6.0, 3.0), 0.16));
			d = min(d, bar(p, vec2(x, 3.0), vec2(x + 6.0, -4.0), 0.16));
		}
	}
	d = min(d, box(p, vec2(0, 4.4), vec2(12.5, 0.7)));
	d = min(d, box(p, vec2(-1.0, 6.4), vec2(8.5, 1.6)));
	d = min(d, box(p, vec2(-7.5, 8.6), vec2(3.0, 1.2)));
	d = min(d, box(p, vec2(6.5, 7.6), vec2(3.2, 0.5)));
	// Derrick.
	float w = mix(1.7, 0.45, clamp((p.y - 8.0) / 10.0, 0.0, 1.0));
	float lattice = min(abs(abs(p.x - 1.0) - w) - 0.13, max(abs(abs(fract(p.y * 0.55) - 0.5) - abs(p.x - 1.0) / w * 0.5) - 0.07, abs(p.x - 1.0) - w));
	d = min(d, max(lattice, box(p, vec2(1.0, 13.0), vec2(2.0, 5.2))));
	d = min(d, bar(p, vec2(8.5, 8.0), vec2(15.5, 14.0), 0.16));
	d = min(d, bar(p, vec2(-9.5, 9.0), vec2(-14.5, 13.0), 0.13));
	float cover = smoothstep(0.06, -0.06, d);
	vec3 light = vec3(0.010, 0.013, 0.013) * cover;
	// Lamps, in rows on the decks and up the derrick.
	for (int i = 0; i < 26; i++) {
		float f = float(i);
		vec2 at = i < 12 ? vec2(-11.5 + f * 2.05, 5.4) : i < 20 ? vec2(-8.6 + (f - 12.0) * 2.1, 7.4) : vec2(1.0 + (mod(f, 2.0) - 0.5) * 1.6, 9.0 + (f - 20.0) * 1.7);
		float r = length(p - at);
		vec3 tint = i == 25 ? vec3(1.0, 0.12, 0.06) * (0.4 + 0.6 * step(0.5, fract(uTime * 0.6))) : mix(lampColor, vec3(1.0, 0.93, 0.8), hash(vec2(f, 2.0)));
		light += tint * (0.020 / (r * r + 0.012) + 0.055 / (r + 0.25)) * (0.55 + 0.45 * hash(vec2(f, 5.0)));
	}
	return vec4(light, cover);
}

float rain(vec2 uv, float t) {
	float r = 0.0;
	for (int i = 0; i < 3; i++) {
		float s = 9.0 + float(i) * 9.0;
		vec2 p = uv * vec2(s * 2.2, s * 0.35);
		p.x += p.y * 0.9;
		p.y += t * (9.0 + float(i) * 2.0);
		vec2 cell = floor(p);
		float h = hash(cell + float(i) * 17.0);
		vec2 f = fract(p) - vec2(0.2 + 0.6 * h, 0.5);
		r += smoothstep(0.05, 0.0, abs(f.x)) * smoothstep(0.5, 0.1, abs(f.y)) * step(0.55, h) * (0.5 - float(i) * 0.12);
	}
	return r;
}

void main() {
	vec2 uv = (gl_FragCoord.xy * 2.0 - uSize) / uSize.y;
	float bob = sin(uTime * 0.55) * 0.35 * uStorm;
	vec3 eye = vec3(uLook.x * 3.0, 4.6 + bob + uLook.y * 0.8, uTime * 0.0);
	float roll = sin(uTime * 0.41) * 0.035 * uStorm;
	uv = mat2(cos(roll), -sin(roll), sin(roll), cos(roll)) * uv;
	vec3 dir = normalize(vec3(uv.x + uLook.x * 0.25, uv.y - 0.02 + uLook.y * 0.08, 2.1));

	// March to the water. Steps shrink near the surface and grow with distance.
	float t = 0.0, hit = -1.0;
	if (dir.y < 0.12) {
		t = 0.5;
		for (int i = 0; i < 90; i++) {
			vec3 p = eye + dir * t;
			float gap = p.y - sea(p.xz, 3);
			if (gap < 0.004 * t) { hit = t; break; }
			t += gap * 0.55 + 0.002 * t;
			if (t > 140.0) break;
		}
	}

	// Where the ray meets the plane the rig stands on.
	float tr = RIG.z / dir.z;
	vec2 onRig = (eye + dir * tr).xy - RIG.xy + vec2(0.0, 5.0);
	vec4 platform = rig(onRig);
	vec3 col = sky(dir);
	col = mix(col, vec3(0.0), platform.a) + platform.rgb;

	if (hit > 0.0 && hit < tr) {
		vec3 p = eye + dir * hit;
		float e = max(0.012, hit * 0.0022);
		float h = sea(p.xz, uDetail);
		vec3 n = normalize(vec3(h - sea(p.xz + vec2(e, 0), uDetail), e, h - sea(p.xz + vec2(0, e), uDetail)));
		vec3 r = reflect(dir, n);
		r.y = abs(r.y);
		float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(n, -dir), 0.0), 5.0);
		vec3 deep = vec3(0.004, 0.022, 0.024);
		// Thin crests let light through, which is what makes waves look wet and not plastic.
		float crest = smoothstep(0.6, 3.4, p.y) * uStorm;
		vec3 water = deep + vec3(0.020, 0.105, 0.092) * crest * (0.5 + 0.5 * n.y);
		water = mix(water, sky(r), min(fresnel, 0.75));
		// Lamps smeared down the water towards the eye.
		vec3 toRig = normalize(RIG - p);
		float streak = pow(max(dot(r, toRig), 0.0), 42.0);
		water += lampColor * streak * 0.9;
		// Foam: on high, steep water, torn up by noise.
		float steep = 1.0 - n.y;
		float torn = noise(p.xz * 3.1 + uTime * 0.4) * noise(p.xz * 7.7 - uTime * 0.2);
		float foam = smoothstep(0.10, 0.42, torn * (steep * 1.5 + crest * 0.8)) * uStorm;
		water = mix(water, vec3(0.20, 0.25, 0.245) + lampColor * streak * 0.5, foam * 0.8);
		float fog = 1.0 - exp(-hit * 0.016);
		col = mix(water, sky(normalize(vec3(dir.x, 0.02, dir.z))), fog);
	}
	col += vec3(0.30, 0.38, 0.38) * rain(uv, uTime) * 0.16 * uStorm;
	col *= 1.0 - 0.28 * dot(uv * vec2(0.4, 0.6), uv * vec2(0.4, 0.6));
	col = col / (col + 0.42) * 1.42;             // roll off the lamps
	col = pow(col, vec3(1.0 / 2.2));
	col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 128.0;  // hides banding
	color = vec4(col, 1.0);
}
