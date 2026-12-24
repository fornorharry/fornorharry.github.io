--!strict
local Coaster = require("../src/Coaster")
local Layouts = require("../src/Layouts")
local Track = require("../src/Track")

local function check(name: string, ok: boolean)
	assert(ok, name)
	print(`ok   {name}`)
end

local track = Track.new(Layouts.NorthSea)
do
	local worstGap, worstFrame, worstTwist = 0, 0, 1
	for i = 1, track.Count do
		local j = i % track.Count + 1
		worstGap = math.max(worstGap, math.abs(vector.magnitude(track.Points[j] - track.Points[i]) - track.Spacing))
		worstFrame = math.max(worstFrame, math.abs(vector.dot(track.Tangents[i], track.Ups[i])))
		worstTwist = math.min(worstTwist, vector.dot(track.Ups[i], track.Ups[j]))
	end
	check(`samples are evenly spaced (worst error {string.format("%.3f", worstGap)} studs)`, worstGap < 0.12)
	check("up is always square to the track", worstFrame < 1e-3)
	check(`banking never snaps, even where the ends meet (worst {string.format("%.1f", math.deg(math.acos(worstTwist)))} deg/stud)`, worstTwist > 0.9)
	local inverted = 1
	for _, up in track.Ups do
		inverted = math.min(inverted, up.y)
	end
	check("the loop turns the train upside down", inverted < -0.8)
	local a = track:At(0)
	local b = track:At(track.Length)
	check("distances wrap", vector.magnitude(a - b) < 1e-2)
end

-- Two trains must never share a block or overlap, whatever happens.
local function audit(coaster: Coaster.Coaster)
	for _, train in coaster.Trains do
		assert(coaster.Owner[train.Block] == train.Id, `train {train.Id} is in a block it doesn't own`)
		assert(train.Distance == train.Distance and train.Speed == train.Speed, "NaN")
		for _, other in coaster.Trains do
			if other.Id ~= train.Id then
				local gap = (other.Distance - train.Distance) % coaster.Track.Length
				assert(gap > coaster.TrainLength, `trains {train.Id} and {other.Id} overlap`)
			end
		end
	end
end

do
	local coaster = Coaster.new(track, { Dwell = 2 })
	local fastest, heaviest, lightest, sideways = 0, 0, 9, 0
	for _ = 1, 60 * 300 do
		coaster:Step(1 / 60)
		audit(coaster)
		for _, train in coaster.Trains do
			assert(train.State ~= "Stuck", "a train got stuck")
			fastest = math.max(fastest, train.Speed)
			heaviest, lightest = math.max(heaviest, train.Vertical), math.min(lightest, train.Vertical)
			sideways = math.max(sideways, math.abs(train.Lateral))
		end
	end
	local laps = 0
	for _, train in coaster.Trains do
		laps += train.Laps
	end
	print(string.format("     top speed %.0f studs/s, vertical %.1f to %.1f g, lateral %.1f g, %d laps", fastest, lightest, heaviest, sideways, laps))
	check(`{#coaster.Trains} trains ran for 5 minutes without sharing a block`, laps >= 6)
	check("forces stay rideable", heaviest < 7 and lightest > -2.5 and sideways < 2.5)
end

do
	local coaster = Coaster.new(track, { Dwell = 1 })
	for _ = 1, 60 * 20 do
		coaster:Step(1 / 60)
	end
	coaster:EmergencyStop(true)
	for _ = 1, 60 * 60 do
		coaster:Step(1 / 60)
		audit(coaster)
	end
	local moving = 0
	for _, train in coaster.Trains do
		if math.abs(train.Speed) > 0.5 then
			moving += 1
		end
	end
	check("an emergency stop brings every train to rest", moving == 0)
	coaster:EmergencyStop(false)
	for _ = 1, 60 * 60 do
		coaster:Step(1 / 60)
		audit(coaster)
	end
	check("and they restart safely", true)
end

-- Random bad days: bent tracks, stops at random moments, uneven frame times.
do
	math.randomseed(91)
	local stuck = 0
	for run = 1, 12 do
		local coaster = Coaster.new(track, { Dwell = math.random() * 3, Friction = 0.005 + math.random() * 0.05 })
		for i = 1, 60 * 90 do
			if i % 900 == 450 then
				local nodes = table.clone(Layouts.NorthSea)
				for n, node in nodes do
					nodes[n] = {
						Position = node.Position + vector.create(math.random(-4, 4), math.random(-4, 4), math.random(-4, 4)),
						Kind = node.Kind,
						Roll = node.Roll,
					}
				end
				coaster:SetTrack(Track.new(nodes))
			end
			if math.random() < 0.002 then
				coaster:EmergencyStop(math.random() < 0.5)
			end
			coaster:Step(math.random() * 0.03)
			for _, train in coaster.Trains do
				assert(coaster.Owner[train.Block] == train.Id, "block entered without permission")
				if train.State == "Stuck" and coaster:Rescue(train) then
					stuck += 1
				end
			end
		end
	end
	check(`12 random bad days, {stuck} stuck trains rescued, no block shared`, true)
end
