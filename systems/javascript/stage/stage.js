// A small 3D renderer on raw WebGL2, with no library. It draws one thing, a box, thousands of
// times in a single call, and gets everything else from light: a key light with soft
// shadows, up to 24 lamps, depth fog, a moving sea and additive glows.
//
//   const stage = new Stage(canvas);
//   stage.statics((s) => s.beam(a, b, 0.4, 0.4, RED));       // rebuilt only when it changes
//   stage.frame({ eye, target }, (s) => s.box(at, x, y, z, YELLOW)); // every frame
//
// Colours are linear [r, g, b]. Vectors are plain arrays.
const FLOATS = 16; // per box: centre, three half-axes, colour, glow

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => mul(a, 1 / (len(a) || 1));
export const mix = (a, b, t) => add(a, mul(sub(b, a), t));
export const hex = (h) => [16, 8, 0].map((s) => (((parseInt(h.slice(1), 16) >> s) & 255) / 255) ** 2.2);

function matMul(a, b) {
	const out = new Float32Array(16);
	for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
	return out;
}
function lookAt(eye, target, up = [0, 1, 0]) {
	const f = unit(sub(target, eye));
	const r = unit(cross(f, up));
	const u = cross(r, f);
	return new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]);
}
function perspective(fov, aspect, near, far) {
	const f = 1 / Math.tan(fov / 2);
	return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}
function ortho(size, near, far) {
	return new Float32Array([1 / size, 0, 0, 0, 0, 1 / size, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1]);
}

const COMMON = `#version 300 es
precision highp float;
uniform float uTime; uniform float uSwell;
float waves(vec2 p) {
	float t = uTime;
	return uSwell * (sin(p.x*.060 + p.y*.021 + t*.80)*1.05 + sin(p.y*.083 - p.x*.031 + t*1.05)*.72
		+ sin(p.x*.171 + p.y*.143 - t*1.45)*.30 + sin(p.y*.312 - p.x*.227 + t*2.1)*.13);
}`;
const BOX_VERT = `${COMMON}
layout(location=0) in vec3 aCorner; layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 iCentre; layout(location=3) in vec3 iX; layout(location=4) in vec3 iY; layout(location=5) in vec3 iZ;
layout(location=6) in vec4 iColor;
uniform mat4 uView;
out vec3 vPos; out vec3 vNormal; out vec4 vColor;
void main() {
	vPos = iCentre + iX*aCorner.x + iY*aCorner.y + iZ*aCorner.z;
	vNormal = normalize(aNormal.x*iX/max(dot(iX,iX),1e-6) + aNormal.y*iY/max(dot(iY,iY),1e-6) + aNormal.z*iZ/max(dot(iZ,iZ),1e-6));
	vColor = iColor;
	gl_Position = uView * vec4(vPos, 1.0);
}`;
const GROUND_VERT = `${COMMON}
layout(location=0) in vec3 aCorner; layout(location=1) in vec3 aNormal;
uniform mat4 uView; uniform vec3 uCentre;
out vec3 vPos; out vec3 vNormal; out vec4 vColor;
void main() {
	vPos = aCorner; vNormal = aNormal; vColor = vec4(0.0);
	if (uSwell > 0.0) {
		vPos.xz += floor(uCentre.xz / 6.0) * 6.0;
		vPos.y += waves(vPos.xz);
	}
	gl_Position = uView * vec4(vPos, 1.0);
}`;
const FRAG = `${COMMON}
precision highp sampler2DShadow;
in vec3 vPos; in vec3 vNormal; in vec4 vColor;
uniform vec3 uEye, uSun, uSunColor, uSky, uFog, uGround; uniform float uFogDensity, uSurface;
uniform mat4 uLight; uniform sampler2DShadow uShadow;
uniform vec4 uLamp[24]; uniform vec3 uLampColor[24]; uniform int uLamps;
out vec4 color;
float hash(vec2 p) {
	p = fract(p * vec2(123.34, 456.21));
	p += dot(p, p + 45.32);
	return fract(p.x * p.y);
}
// The slope of smooth noise: small ripples with no pattern to them.
vec2 ripple(vec2 p) {
	vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f), d = 6.0 * f * (1.0 - f);
	float a = hash(i), b = hash(i + vec2(1, 0)), c = hash(i + vec2(0, 1)), e = hash(i + 1.0);
	float k = a - b - c + e;
	return d * vec2(b - a + k * u.y, c - a + k * u.x);
}
float shadow(vec3 p, vec3 n) {
	vec4 l = uLight * vec4(p + n * 0.35, 1.0);
	vec3 s = l.xyz * 0.5 + 0.5;
	if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) return 1.0;
	float sum = 0.0;
	for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) sum += texture(uShadow, vec3(s.xy + vec2(x, y) / 2048.0, s.z - 0.0012));
	return sum / 9.0;
}
void main() {
	vec3 n = normalize(vNormal), toEye = normalize(uEye - vPos), base = vColor.rgb;
	float shine = 24.0, gloss = 0.10;
	bool sea = uSurface > 0.5 && uSwell > 0.0;
	if (uSurface > 0.5) {
		base = uGround;
		if (sea) {
			// Finer ripples than the mesh can carry, fading out before they shimmer.
			float e = 0.35, near = exp(-length(uEye - vPos) * 0.006);
			vec2 p = vPos.xz;
			float h = waves(p);
			n = vec3(h - waves(p + vec2(e, 0)), e, h - waves(p + vec2(0, e)));
			n.xz += near * 0.16 * (ripple(p * 0.55 + uTime * vec2(.35, .2)) + 0.6 * ripple(p.yx * 1.4 - uTime * vec2(.5, .3)));
			n = normalize(n);
			shine = 90.0; gloss = 1.0;
		} else {
			float grain = fract(sin(dot(floor(vPos.xz * 3.0), vec2(12.98, 78.23))) * 43758.5);
			base *= 0.85 + 0.25 * grain;
		}
	}
	float lit = max(dot(n, uSun), 0.0) * shadow(vPos, n);
	vec3 light = uSunColor * lit + uSky * (0.55 + 0.45 * n.y);
	vec3 spec = uSunColor * pow(max(dot(reflect(-uSun, n), toEye), 0.0), shine) * lit;
	for (int i = 0; i < uLamps; i++) {
		vec3 d = uLamp[i].xyz - vPos;
		float far = dot(d, d);
		d *= inversesqrt(far);
		float fall = uLamp[i].w / (far + 6.0);
		light += uLampColor[i] * max(dot(n, d), 0.0) * fall;
		spec += uLampColor[i] * pow(max(dot(reflect(-d, n), toEye), 0.0), shine) * fall * (sea ? 5.0 : 1.0);
	}
	vec3 c = base * light + spec * gloss + vColor.rgb * vColor.a;
	if (sea) {
		float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, toEye), 0.0), 5.0);
		c = mix(c, uFog * 1.5, fresnel * 0.7);
		c += vec3(0.10, 0.13, 0.13) * smoothstep(1.35, 2.3, vPos.y / max(uSwell, 0.01)) * (uSky + 0.3);
	}
	float away = length(uEye - vPos);
	c = mix(uFog, c, exp(-pow(away * uFogDensity, 1.35)));
	c = c * (2.51 * c + .03) / (c * (2.43 * c + .59) + .14);
	color = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;
const GLOW_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner; layout(location=1) in vec4 iAt; layout(location=2) in vec4 iColor;
uniform mat4 uView; uniform vec2 uAspect; uniform float uFogDensity; uniform vec3 uEye;
out vec2 vUv; out vec4 vColor;
void main() {
	vec4 p = uView * vec4(iAt.xyz, 1.0);
	p.z -= 0.02 * p.w * 0.1;
	vUv = aCorner; vColor = iColor;
	vColor.a *= exp(-pow(length(uEye - iAt.xyz) * uFogDensity * 0.75, 1.35));
	gl_Position = p + vec4(aCorner * iAt.w * uAspect, 0.0, 0.0);
}`;
const GLOW_FRAG = `#version 300 es
precision highp float;
in vec2 vUv; in vec4 vColor; out vec4 color;
void main() {
	float r = length(vUv);
	float g = pow(max(1.0 - r, 0.0), 2.6) * 0.55 + smoothstep(0.16, 0.05, r);
	color = vec4(vColor.rgb * vColor.a * g, 0.0);
}`;
const SHADOW_FRAG = `#version 300 es
precision mediump float; void main() {}`;

class Batch {
	constructor(gl, buffers) {
		this.gl = gl;
		this.data = new Float32Array(FLOATS * 1024);
		this.count = 0;
		this.vao = gl.createVertexArray();
		this.buffer = gl.createBuffer();
		gl.bindVertexArray(this.vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, buffers.cube);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
		gl.enableVertexAttribArray(1);
		gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
		[[2, 3, 0], [3, 3, 12], [4, 3, 24], [5, 3, 36], [6, 4, 48]].forEach(([at, size, offset]) => {
			gl.enableVertexAttribArray(at);
			gl.vertexAttribPointer(at, size, gl.FLOAT, false, FLOATS * 4, offset);
			gl.vertexAttribDivisor(at, 1);
		});
		gl.bindVertexArray(null);
	}
	/** A box from its centre and three half-axes. */
	box(c, x, y, z, color, glow = 0) {
		if ((this.count + 1) * FLOATS > this.data.length) {
			const bigger = new Float32Array(this.data.length * 2);
			bigger.set(this.data);
			this.data = bigger;
		}
		const d = this.data;
		const i = this.count++ * FLOATS;
		d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2];
		d[i + 3] = x[0]; d[i + 4] = x[1]; d[i + 5] = x[2];
		d[i + 6] = y[0]; d[i + 7] = y[1]; d[i + 8] = y[2];
		d[i + 9] = z[0]; d[i + 10] = z[1]; d[i + 11] = z[2];
		d[i + 12] = color[0]; d[i + 13] = color[1]; d[i + 14] = color[2]; d[i + 15] = glow;
	}
	/** An upright box by size. */
	block(x, y, z, w, h, d, color, glow) {
		this.box([x, y, z], [w / 2, 0, 0], [0, h / 2, 0], [0, 0, d / 2], color, glow);
	}
	/** A bar from a to b. `up` sets which way its flat side faces. */
	beam(a, b, width, height, color, glow, up = [0, 1, 0]) {
		const along = sub(b, a);
		const f = unit(along);
		let r = cross(f, up);
		if (len(r) < 1e-3) r = cross(f, [1, 0, 0]);
		r = unit(r);
		this.box(mix(a, b, 0.5), mul(r, width / 2), mul(cross(r, f), height / 2), mul(along, 0.5), color, glow);
	}
	upload(usage) {
		const { gl } = this;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
		gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.count * FLOATS), usage);
	}
	draw() {
		if (!this.count) return;
		this.gl.bindVertexArray(this.vao);
		this.gl.drawArraysInstanced(this.gl.TRIANGLES, 0, 36, this.count);
	}
}

export class Stage {
	constructor(canvas, options = {}) {
		const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
		if (!gl) throw new Error("This demo needs WebGL 2");
		this.gl = gl;
		this.canvas = canvas;
		this.look = {
			sun: unit([-0.55, 0.62, -0.42]), sunColor: [0.75, 0.95, 1.0], sky: [0.16, 0.24, 0.25], fog: [0.007, 0.028, 0.031],
			fogDensity: 0.0042, ground: [0.004, 0.028, 0.03], swell: 1, fov: 0.85, reach: 190, ...options,
		};
		this.lamps = [];
		this.program = this.link(BOX_VERT, FRAG);
		this.groundProgram = this.link(GROUND_VERT, FRAG);
		this.shadowProgram = this.link(BOX_VERT, SHADOW_FRAG);
		this.glowProgram = this.link(GLOW_VERT, GLOW_FRAG);
		this.cube = this.makeCube();
		this.still = new Batch(gl, { cube: this.cube });
		this.moving = new Batch(gl, { cube: this.cube });
		this.makeGlow();
		this.makeShadow();
		this.setGround(options.height ?? null);
		gl.enable(gl.DEPTH_TEST);
		gl.enable(gl.CULL_FACE);
	}

	link(vert, frag) {
		const { gl } = this;
		const program = gl.createProgram();
		for (const [type, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
			const shader = gl.createShader(type);
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
			gl.attachShader(program, shader);
		}
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
		const at = {};
		for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
			const { name } = gl.getActiveUniform(program, i);
			at[name.replace("[0]", "")] = gl.getUniformLocation(program, name);
		}
		return { program, at };
	}

	makeCube() {
		const { gl } = this;
		const v = [];
		for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
			const [u, w] = [(axis + 1) % 3, (axis + 2) % 3];
			const quad = side > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] : [[-1, -1], [1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]];
			for (const [a, b] of quad) {
				const p = [0, 0, 0], n = [0, 0, 0];
				p[axis] = side; p[u] = a; p[w] = b; n[axis] = side;
				v.push(...p, ...n);
			}
		}
		const buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
		return buffer;
	}

	makeGlow() {
		const { gl } = this;
		this.glowVao = gl.createVertexArray();
		this.glowBuffer = gl.createBuffer();
		gl.bindVertexArray(this.glowVao);
		const quad = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, quad);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.glowBuffer);
		for (const [at, offset] of [[1, 0], [2, 16]]) {
			gl.enableVertexAttribArray(at);
			gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 32, offset);
			gl.vertexAttribDivisor(at, 1);
		}
		gl.bindVertexArray(null);
	}

	makeShadow() {
		const { gl } = this;
		this.shadowMap = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 2048, 2048);
		for (const [k, v] of [["MIN_FILTER", "LINEAR"], ["MAG_FILTER", "LINEAR"], ["WRAP_S", "CLAMP_TO_EDGE"], ["WRAP_T", "CLAMP_TO_EDGE"], ["COMPARE_MODE", "COMPARE_REF_TO_TEXTURE"], ["COMPARE_FUNC", "LEQUAL"]]) {
			gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${k}`], gl[v]);
		}
		this.shadowTarget = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowMap, 0);
		gl.drawBuffers([gl.NONE]);
		gl.readBuffer(gl.NONE);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	/** A height function makes solid ground. Without one, it's open sea. */
	setGround(height) {
		const { gl } = this;
		const cells = height ? 200 : 150;
		const size = height ? 1.5 : 6;
		const stride = cells + 1;
		const v = new Float32Array(stride * stride * 6);
		const at = (i) => (i - cells / 2) * size;
		for (let z = 0; z <= cells; z++) for (let x = 0; x <= cells; x++) {
			const [px, pz] = [at(x), at(z)];
			const h = height ? height(px, pz) : 0;
			const n = height ? unit([h - height(px + 0.4, pz), 0.4, h - height(px, pz + 0.4)]) : [0, 1, 0];
			v.set([px, h, pz, ...n], (z * stride + x) * 6);
		}
		const index = new Uint32Array(cells * cells * 6);
		let k = 0;
		for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) {
			const a = z * stride + x;
			index.set([a, a + stride, a + 1, a + 1, a + stride, a + stride + 1], k);
			k += 6;
		}
		this.groundCount = index.length;
		this.solid = !!height;
		this.groundVao = gl.createVertexArray();
		gl.bindVertexArray(this.groundVao);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
		for (const [i, offset] of [[0, 0], [1, 12]]) {
			gl.enableVertexAttribArray(i);
			gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, offset);
		}
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
		gl.bindVertexArray(null);
	}

	/** Rebuilds the things that don't move. Lamps added here stay until the next call. */
	statics(build) {
		this.still.count = 0;
		this.stillLamps = [];
		this.lamps = this.stillLamps;
		build(this.still, this);
		this.still.upload(this.gl.STATIC_DRAW);
	}

	/** A light with a visible glow. `power` 0 glows without lighting anything. */
	lamp(at, color, power = 60, size = 5) {
		this.lamps.push({ at, color, power, size });
	}

	resize() {
		const { canvas } = this;
		const ratio = Math.min(devicePixelRatio || 1, 1.75);
		const [w, h] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
		if (w && h && (canvas.width !== w || canvas.height !== h)) {
			canvas.width = w;
			canvas.height = h;
		}
	}

	/** Where a point lands on the canvas, in CSS pixels. Null when it's behind the camera. */
	project(p) {
		const m = this.view;
		const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
		if (w <= 0.1) return null;
		const x = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w;
		const y = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w;
		return [((x + 1) / 2) * this.canvas.clientWidth, ((1 - y) / 2) * this.canvas.clientHeight];
	}

	/** The direction from the camera through a point on the canvas. */
	ray(x, y) {
		const { eye, target, up = [0, 1, 0] } = this.camera;
		const f = unit(sub(target, eye));
		const r = unit(cross(f, up));
		const u = cross(r, f);
		const t = Math.tan((this.camera.fov ?? this.look.fov) / 2);
		const [w, h] = [this.canvas.clientWidth, this.canvas.clientHeight];
		return unit(add(f, add(mul(r, ((x / w) * 2 - 1) * t * (w / h)), mul(u, (1 - (y / h) * 2) * t))));
	}

	setLook(program, view) {
		const { gl, look } = this;
		const { at } = program;
		gl.useProgram(program.program);
		gl.uniformMatrix4fv(at.uView, false, view);
		gl.uniform1f(at.uTime, this.time);
		if (at.uSwell) gl.uniform1f(at.uSwell, this.solid ? 0 : look.swell);
		if (at.uCentre) gl.uniform3fv(at.uCentre, this.camera.target);
		if (!at.uFog) return;
		gl.uniform3fv(at.uEye, this.camera.eye);
		gl.uniform3fv(at.uSun, look.sun);
		gl.uniform3fv(at.uSunColor, look.sunColor);
		gl.uniform3fv(at.uSky, look.sky);
		gl.uniform3fv(at.uFog, look.fog);
		gl.uniform3fv(at.uGround, look.ground);
		gl.uniform1f(at.uFogDensity, look.fogDensity);
		gl.uniformMatrix4fv(at.uLight, false, this.light);
		gl.uniform1i(at.uShadow, 0);
		// The lamps that matter most from here.
		const { target } = this.camera;
		const near = this.allLamps.filter((l) => l.power > 0)
			.sort((a, b) => len(sub(a.at, target)) / a.power - len(sub(b.at, target)) / b.power).slice(0, 24);
		gl.uniform1i(at.uLamps, near.length);
		if (near.length) {
			gl.uniform4fv(at.uLamp, near.flatMap((l) => [...l.at, l.power]));
			gl.uniform3fv(at.uLampColor, near.flatMap((l) => l.color));
		}
	}

	frame(camera, build, time) {
		const { gl, look, canvas } = this;
		this.resize();
		this.camera = camera;
		this.time = time;
		this.moving.count = 0;
		this.lamps = [];
		build(this.moving, this);
		this.moving.upload(gl.DYNAMIC_DRAW);
		this.allLamps = [...(this.stillLamps ?? []), ...this.lamps];

		const focus = camera.focus ?? camera.target;
		this.light = matMul(ortho(look.reach, 1, 700), lookAt(add(focus, mul(look.sun, 350)), focus));
		const aspect = canvas.width / canvas.height;
		this.view = matMul(perspective(camera.fov ?? look.fov, aspect, 0.3, 1400), lookAt(camera.eye, camera.target, camera.up));

		gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
		gl.viewport(0, 0, 2048, 2048);
		gl.clear(gl.DEPTH_BUFFER_BIT);
		this.setLook(this.shadowProgram, this.light);
		this.still.draw();
		this.moving.draw();

		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, canvas.width, canvas.height);
		const sky = look.fog.map((c) => ((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)) ** (1 / 2.2));
		gl.clearColor(...sky, 1);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
		this.setLook(this.program, this.view);
		gl.uniform1f(this.program.at.uSurface, 0);
		this.still.draw();
		this.moving.draw();
		this.setLook(this.groundProgram, this.view);
		gl.uniform1f(this.groundProgram.at.uSurface, 1);
		gl.bindVertexArray(this.groundVao);
		gl.drawElements(gl.TRIANGLES, this.groundCount, gl.UNSIGNED_INT, 0);

		const glows = new Float32Array(this.allLamps.length * 8);
		this.allLamps.forEach((l, i) => glows.set([...l.at, l.size, ...l.color, 1], i * 8));
		if (this.allLamps.length) {
			const { program, at } = this.glowProgram;
			gl.useProgram(program);
			gl.uniformMatrix4fv(at.uView, false, this.view);
			const zoom = 1 / Math.tan((camera.fov ?? look.fov) / 2);
			gl.uniform2f(at.uAspect, zoom / aspect, zoom);
			gl.uniform1f(at.uFogDensity, look.fogDensity);
			gl.uniform3fv(at.uEye, camera.eye);
			gl.bindVertexArray(this.glowVao);
			gl.bindBuffer(gl.ARRAY_BUFFER, this.glowBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, glows, gl.DYNAMIC_DRAW);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE);
			gl.depthMask(false);
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.allLamps.length);
			gl.depthMask(true);
			gl.disable(gl.BLEND);
		}
		gl.bindVertexArray(null);
	}
}
