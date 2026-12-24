// Made from storm.frag by convert.mjs. The same shader for Direct3D, Unity and Unreal.
//   fxc /T ps_5_0 /E main storm.hlsl
cbuffer Storm : register(b0) {
	float2 uSize;
	float uTime;
	float2 uLook;    // -1..1, from the pointer
	float uStorm;  // 0 calm .. 1 gale
	int uDetail;   // octaves for shading
};

static const float PI = 3.14159265;
static const float2x2 TURN = float2x2(1.6, -1.2, 1.2, 1.6);

float hash(float2 p) {
	p = frac(p * float2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return frac(p.x * p.y);
}
float noise(float2 p) {
	float2 i = floor(p), f = frac(p);
	f = f * f * (3.0 - 2.0 * f);
	return lerp(lerp(hash(i), hash(i + float2(1, 0)), f.x), lerp(hash(i + float2(0, 1)), hash(i + 1.0), f.x), f.y);
}
float clouds(float2 p) {
	float v = 0.0, a = 0.5;
	for (int i = 0; i < 5; i++) { v += a * noise(p); p = mul(TURN, p) + 3.1; a *= 0.5; }
	return v;
}

// One octave: two crossed waves bent by noise, then sharpened. `choppy` sets how peaked.
float wave(float2 p, float choppy) {
	p += noise(p) * 2.0 - 1.0;
	float2 w = 1.0 - abs(sin(p));
	float2 s = abs(cos(p));
	w = lerp(w, s, w);
	return pow(1.0 - pow(w.x * w.y, 0.65), choppy);
}
float sea(float2 p, int octaves) {
	float freq = 0.16, amp = lerp(0.35, 1.05, uStorm), choppy = lerp(2.4, 4.2, uStorm), h = 0.0;
	float t = uTime * lerp(0.6, 1.15, uStorm);
	// A long swell under everything.
	h += sin(p.x * 0.11 + p.y * 0.05 + t * 0.7) * amp * 0.7;
	p.x *= 0.75;
	for (int i = 0; i < octaves; i++) {
		h += (wave((p + t) * freq, choppy) + wave((p - t) * freq, choppy)) * amp;
		p = mul(TURN, p);
		freq *= 1.0;
		amp *= 0.24;
		choppy = lerp(choppy, 1.0, 0.2);
		freq *= 0.95;
	}
	return h;
}

static const float3 lampColor = float3(1.0, 0.72, 0.36);
static const float3 RIG = float3(-9.0, 7.5, 62.0);

float flash() {
	float beat = floor(uTime * 0.23);
	float when = frac(uTime * 0.23);
	float on = step(0.62, hash(float2(beat, 7.0)));
	return on * exp(-when * 26.0) * (0.6 + 0.4 * sin(when * 260.0)) * uStorm;
}

float3 sky(float3 d) {
	float up = max(d.y, 0.0);
	float2 p = d.xz / (up + 0.18);
	float c = clouds(p * 0.9 + float2(uTime * 0.025, uTime * 0.01));
	float3 base = lerp(float3(0.050, 0.080, 0.085), float3(0.012, 0.022, 0.028), smoothstep(0.0, 0.5, up));
	base += float3(0.030, 0.042, 0.042) * smoothstep(0.35, 0.8, c);
	base += float3(0.55, 0.68, 0.72) * flash() * smoothstep(0.25, 0.85, c) * (0.35 + 0.65 * noise(p * 0.7 + 9.0));
	// The rig's glow in the haze behind it.
	float3 toRig = normalize(RIG);
	base += lampColor * 0.20 * pow(max(dot(d, toRig), 0.0), 90.0);
	return base;
}

float box(float2 p, float2 c, float2 h) {
	float2 d = abs(p - c) - h;
	return max(d.x, d.y);
}
float bar(float2 p, float2 a, float2 b, float r) {
	float2 pa = p - a, ba = b - a;
	return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}

// The rig is drawn flat on a plane far behind the first waves. rgb is light, a is cover.
float4 rig(float2 p) {
	float d = 1e3;
	for (int i = 0; i < 4; i++) {
		float x = -9.0 + float(i) * 6.0;
		d = min(d, box(p, float2(x, -3.0), float2(0.45, 7.0)));
		if (i < 3) {
			d = min(d, bar(p, float2(x, -4.0), float2(x + 6.0, 3.0), 0.16));
			d = min(d, bar(p, float2(x, 3.0), float2(x + 6.0, -4.0), 0.16));
		}
	}
	d = min(d, box(p, float2(0, 4.4), float2(12.5, 0.7)));
	d = min(d, box(p, float2(-1.0, 6.4), float2(8.5, 1.6)));
	d = min(d, box(p, float2(-7.5, 8.6), float2(3.0, 1.2)));
	d = min(d, box(p, float2(6.5, 7.6), float2(3.2, 0.5)));
	// Derrick.
	float w = lerp(1.7, 0.45, clamp((p.y - 8.0) / 10.0, 0.0, 1.0));
	float lattice = min(abs(abs(p.x - 1.0) - w) - 0.13, max(abs(abs(frac(p.y * 0.55) - 0.5) - abs(p.x - 1.0) / w * 0.5) - 0.07, abs(p.x - 1.0) - w));
	d = min(d, max(lattice, box(p, float2(1.0, 13.0), float2(2.0, 5.2))));
	d = min(d, bar(p, float2(8.5, 8.0), float2(15.5, 14.0), 0.16));
	d = min(d, bar(p, float2(-9.5, 9.0), float2(-14.5, 13.0), 0.13));
	float cover = smoothstep(0.06, -0.06, d);
	float3 light = float3(0.010, 0.013, 0.013) * cover;
	// Lamps, in rows on the decks and up the derrick.
	for (int i = 0; i < 26; i++) {
		float f = float(i);
		float2 at = i < 12 ? float2(-11.5 + f * 2.05, 5.4) : i < 20 ? float2(-8.6 + (f - 12.0) * 2.1, 7.4) : float2(1.0 + (fmod(f, 2.0) - 0.5) * 1.6, 9.0 + (f - 20.0) * 1.7);
		float r = length(p - at);
		float3 tint = i == 25 ? float3(1.0, 0.12, 0.06) * (0.4 + 0.6 * step(0.5, frac(uTime * 0.6))) : lerp(lampColor, float3(1.0, 0.93, 0.8), hash(float2(f, 2.0)));
		light += tint * (0.020 / (r * r + 0.012) + 0.055 / (r + 0.25)) * (0.55 + 0.45 * hash(float2(f, 5.0)));
	}
	return float4(light, cover);
}

float rain(float2 uv, float t) {
	float r = 0.0;
	for (int i = 0; i < 3; i++) {
		float s = 9.0 + float(i) * 9.0;
		float2 p = uv * float2(s * 2.2, s * 0.35);
		p.x += p.y * 0.9;
		p.y += t * (9.0 + float(i) * 2.0);
		float2 cell = floor(p);
		float h = hash(cell + float(i) * 17.0);
		float2 f = frac(p) - float2(0.2 + 0.6 * h, 0.5);
		r += smoothstep(0.05, 0.0, abs(f.x)) * smoothstep(0.5, 0.1, abs(f.y)) * step(0.55, h) * (0.5 - float(i) * 0.12);
	}
	return r;
}

float4 main(float4 pixel : SV_Position) : SV_Target {
	float2 frag = float2(pixel.x, uSize.y - pixel.y);
	float2 uv = (frag * 2.0 - uSize) / uSize.y;
	float bob = sin(uTime * 0.55) * 0.35 * uStorm;
	float3 eye = float3(uLook.x * 3.0, 4.6 + bob + uLook.y * 0.8, uTime * 0.0);
	float roll = sin(uTime * 0.41) * 0.035 * uStorm;
	uv = mul(float2x2(cos(roll), sin(roll), -sin(roll), cos(roll)), uv);
	float3 dir = normalize(float3(uv.x + uLook.x * 0.25, uv.y - 0.02 + uLook.y * 0.08, 2.1));

	// March to the water. Steps shrink near the surface and grow with distance.
	float t = 0.0, hit = -1.0;
	if (dir.y < 0.12) {
		t = 0.5;
		for (int i = 0; i < 90; i++) {
			float3 p = eye + dir * t;
			float gap = p.y - sea(p.xz, 3);
			if (gap < 0.004 * t) { hit = t; break; }
			t += gap * 0.55 + 0.002 * t;
			if (t > 140.0) break;
		}
	}

	// Where the ray meets the plane the rig stands on.
	float tr = RIG.z / dir.z;
	float2 onRig = (eye + dir * tr).xy - RIG.xy + float2(0.0, 5.0);
	float4 platform = rig(onRig);
	float3 col = sky(dir);
	col = lerp(col, (float3)(0.0), platform.a) + platform.rgb;

	if (hit > 0.0 && hit < tr) {
		float3 p = eye + dir * hit;
		float e = max(0.012, hit * 0.0022);
		float h = sea(p.xz, uDetail);
		float3 n = normalize(float3(h - sea(p.xz + float2(e, 0), uDetail), e, h - sea(p.xz + float2(0, e), uDetail)));
		float3 r = reflect(dir, n);
		r.y = abs(r.y);
		float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(n, -dir), 0.0), 5.0);
		float3 deep = float3(0.004, 0.022, 0.024);
		// Thin crests let light through, which is what makes waves look wet and not plastic.
		float crest = smoothstep(0.6, 3.4, p.y) * uStorm;
		float3 water = deep + float3(0.020, 0.105, 0.092) * crest * (0.5 + 0.5 * n.y);
		water = lerp(water, sky(r), min(fresnel, 0.75));
		// Lamps smeared down the water towards the eye.
		float3 toRig = normalize(RIG - p);
		float streak = pow(max(dot(r, toRig), 0.0), 42.0);
		water += lampColor * streak * 0.9;
		// Foam: on high, steep water, torn up by noise.
		float steep = 1.0 - n.y;
		float torn = noise(p.xz * 3.1 + uTime * 0.4) * noise(p.xz * 7.7 - uTime * 0.2);
		float foam = smoothstep(0.10, 0.42, torn * (steep * 1.5 + crest * 0.8)) * uStorm;
		water = lerp(water, float3(0.20, 0.25, 0.245) + lampColor * streak * 0.5, foam * 0.8);
		float fog = 1.0 - exp(-hit * 0.016);
		col = lerp(water, sky(normalize(float3(dir.x, 0.02, dir.z))), fog);
	}
	col += float3(0.30, 0.38, 0.38) * rain(uv, uTime) * 0.16 * uStorm;
	col *= 1.0 - 0.28 * dot(uv * float2(0.4, 0.6), uv * float2(0.4, 0.6));
	col = col / (col + 0.42) * 1.42;             // roll off the lamps
	col = pow(col, (float3)(1.0 / 2.2));
	col += (hash(frag + frac(uTime)) - 0.5) / 128.0;  // hides banding
	return float4(col, 1.0);
}
