# Littleball91

Hey, I make Roblox game systems and Blender films. Most of my code is in here and you can use it in your own games.

You can try most of it on my site: **https://fornorharry.github.io/**

![Oil rig rendered with my path tracer](assets/img/lantern-rig.jpg)

## Roblox stuff

- [Coaster](systems/luau/coaster): I give it a few points and it builds the track, does the banking and runs 3 trains that can't crash into each other
- [Walker](systems/luau/walker): a spider thing with 8 legs and zero animations, it works out where to step on its own
- [Horde](systems/luau/horde): 400 NPCs chasing one spot without lagging, because they all share one path
- [Packet](systems/luau/packet): makes remotes tiny and throws away the broken data exploiters send
- [Lag compensation](systems/luau/combat), [data change tracking](systems/luau/data) and [trading](systems/luau/economy): one file each from my bigger combat, saving and economy systems

The first four only do the maths. They don't make any parts, so you hook them up to your own. I've tested the code but I haven't put these four in a Studio place yet.

To use one, put the files from its `src` folder in as ModuleScripts and step it every frame. This is the walker:

```lua
local Walker = require(ReplicatedStorage.Walker)

local function ground(x, z)
	local hit = workspace:Raycast(Vector3.new(x, 200, z), Vector3.new(0, -400, 0))
	return if hit then hit.Position.Y else 0
end

local walker = Walker.new(vector.create(0, 10, 0), ground)
RunService.Heartbeat:Connect(function(dt)
	walker:Step(dt, target.Position, ground)
	-- move your parts to walker.Position and walker.Legs[i].Joints
end)
```

## Other languages

- TypeScript: [a compiler that turns Luau into JavaScript](systems/typescript/luau-js), it's what runs the Roblox demos on my site
- JavaScript: [the 3D renderer](systems/javascript/stage) for the coaster and walker
- Rust: [rollback netcode](systems/rust/rollback), like fighting games use
- C++: [squishy soft bodies](systems/cpp/softbody)
- GLSL and HLSL: [a storm at sea](systems/glsl-hlsl/storm) in one shader
- Java: [a path tracer for blocks](systems/java/lantern), it made the picture up top
- Python: [mountains cut by rain](systems/python/erosion), you can import them as Studio terrain
- C#: [NPCs that plan what to do](systems/csharp/goap), for Unity or Godot
- Go: [a matchmaker](systems/go/matchmaker) that works across all your Roblox servers
- Lua: [dungeons with locks and keys](systems/lua/dungeon) you can always finish
- HTML and CSS: [a skill tree](systems/html-css/skill-tree) with no JavaScript
- SQL: [finding dupers and seeing who comes back](systems/sql/telemetry), I'm still learning this one
- Bash: [one script that runs all the tests](systems/verify.sh)

## Running the tests

```bash
bash systems/verify.sh
```

It skips anything you don't have installed. Add names to only run some, like `bash systems/verify.sh rust go`.

If you change the compiler, run `node systems/typescript/luau-js/build.mjs` after so the site gets the new version.

## My films

Perihelion, North Sea and The End of a World are all in [films](films).

The End of a World is a fan film. It's not affiliated with or endorsed by Marvel Studios. The music is "The End of the World" by Sienna Spiro and the Earth images are from NASA.

You can use the code for anything ([MIT license](LICENSE)), just not the films.
