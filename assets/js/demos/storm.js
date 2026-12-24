const VERT = "#version 300 es\nlayout(location=0) in vec2 p; void main() { gl_Position = vec4(p, 0, 1); }";

export default async function (root) {
	const canvas = root.querySelector("canvas");
	const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
	if (!gl) throw new Error("This demo needs WebGL 2");
	const source = await (await fetch("systems/glsl-hlsl/storm/storm.frag")).text();
	const program = gl.createProgram();
	for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, source]]) {
		const shader = gl.createShader(type);
		gl.shaderSource(shader, text);
		gl.compileShader(shader);
		if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
		gl.attachShader(program, shader);
	}
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
	gl.useProgram(program);
	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
	const at = Object.fromEntries(["uSize", "uTime", "uLook", "uStorm", "uDetail"].map((n) => [n, gl.getUniformLocation(program, n)]));
	const slider = root.querySelector("input");
	const look = [0, 0], want = [0, 0];
	canvas.addEventListener("pointermove", (e) => {
		const box = canvas.getBoundingClientRect();
		want[0] = ((e.clientX - box.left) / box.width) * 2 - 1;
		want[1] = 1 - ((e.clientY - box.top) / box.height) * 2;
	});
	// Draws at whatever size keeps up with this machine.
	let scale = 0.7, slow = 0, storm = +slider.value;
	return (dt, time) => {
		slow = slow * 0.95 + dt * 0.05;
		if (slow > 0.024 && scale > 0.3) { scale *= 0.93; slow = 0.017; }
		const w = Math.min(Math.round(canvas.clientWidth * scale), 1400), h = Math.round((w * canvas.clientHeight) / canvas.clientWidth);
		if (Math.abs(canvas.width - w) > 2 || Math.abs(canvas.height - h) > 2) [canvas.width, canvas.height] = [w, h];
		look.forEach((v, i) => { look[i] += (want[i] - v) * Math.min(dt * 2, 1); });
		storm += (+slider.value - storm) * Math.min(dt * 2, 1);
		gl.viewport(0, 0, canvas.width, canvas.height);
		gl.uniform2f(at.uSize, canvas.width, canvas.height);
		gl.uniform1f(at.uTime, time + 40);
		gl.uniform2f(at.uLook, ...look);
		gl.uniform1f(at.uStorm, storm);
		gl.uniform1i(at.uDetail, 6);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	};
}
