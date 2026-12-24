# Littleball91

Roblox systems and Blender films. The site is live at **https://fornorharry.github.io/**, and most of the systems run in it.

![The rig rendered by the Java path tracer](assets/img/lantern-rig.jpg)

## For Roblox (Luau)

| System | What it does |
| --- | --- |
| [Coaster](systems/luau/coaster) | Track from a few nodes, banking worked out from the forces, and several trains kept apart by block signals |
| [Walker](systems/luau/walker) | A legged creature with no animations: gait, inverse kinematics and balance |
| [Horde](systems/luau/horde) | Pathfinding for hundreds of NPCs with one flow field |
| [Packet](systems/luau/packet) | Remotes packed bit by bit into buffers, with everything malformed refused |
| [Lag compensation](systems/luau/combat), [change tracking](systems/luau/data), [trading](systems/luau/economy) | Parts of the larger combat, saving and economy systems |

Coaster, Walker, Horde and Packet are plain simulation code that never touches an Instance. Drop the `src` files in as ModuleScripts, step them from `RunService`, and move your own parts to the positions they give you:

```lua
local Walker = require(ReplicatedStorage.Walker)

local function ground(x, z)
	local hit = workspace:Raycast(Vector3.new(x, 200, z), Vector3.new(0, -400, 0))
	return if hit then hit.Position.Y else 0
end

local walker = Walker.new(vector.create(0, 10, 0), ground)
RunService.Heartbeat:Connect(function(dt)
	walker:Step(dt, target.Position, ground)
	-- walker.Position, walker.Up and walker.Legs[i].Joints say where everything goes
end)
```

## In other languages

| Language | System |
| --- | --- |
| TypeScript | [Luau to JavaScript compiler](systems/typescript/luau-js), which runs the demos on the site |
| JavaScript | [WebGL renderer](systems/javascript/stage) with shadows, lamps, fog and sea, no libraries |
| Rust | [Rollback netcode](systems/rust/rollback) on a fixed-point game, tested on a simulated bad network |
| C++ | [Soft bodies](systems/cpp/softbody) in 6 KB of WebAssembly |
| GLSL and HLSL | [A storm at sea](systems/glsl-hlsl/storm) in one fragment shader |
| Java | [Voxel path tracer](systems/java/lantern) with fog and hundreds of lamps |
| Python | [Hydraulic erosion](systems/python/erosion), exported for Studio's terrain importer |
| C# | [Goal-oriented action planner](systems/csharp/goap) for Unity or Godot NPCs |
| Go | [Matchmaker](systems/go/matchmaker) that Roblox servers share over HTTP |
| Lua | [Dungeon generator](systems/lua/dungeon) whose locks and keys always work out |
| HTML and CSS | [Skill tree](systems/html-css/skill-tree) with no JavaScript |
| SQL | [Retention, inflation and dupe detection](systems/sql/telemetry) in SQLite |
| Bash | [Test runner](systems/verify.sh) for all of the above |

## Running the tests

```bash
bash systems/verify.sh          # everything your machine has the tools for
bash systems/verify.sh rust go  # just these
```

[GitHub Actions](.github/workflows/systems.yml) runs all of them, and also runs the Luau specs on Roblox's own Luau.

After changing the compiler, rebuild the copy the site uses with `node systems/typescript/luau-js/build.mjs`. To see the site locally, serve this folder with any static server.

## Films

Perihelion, North Sea and The End of a World are in [films](films). The End of a World is an unofficial fan production, not affiliated with or endorsed by Marvel Studios. Music: "The End of the World" by Sienna Spiro. Earth imagery: NASA.

Code is under the [MIT license](LICENSE). The films are not.
