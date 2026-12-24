// A night guard on the rig. `dotnet run` plays the shift, `dotnet run test` checks the planner.
using System.Diagnostics;
using Goap;

var ammoFar = 6f;
var domain = new Domain()
    .Action("Patrol", "!Alarm", "Patrolled", () => 2)
    .Action("Pick up keycard", "KeycardOnDesk", "HasKeycard !KeycardOnDesk", () => 2)
    .Action("Open armoury", "HasKeycard", "ArmouryOpen", () => 1)
    .Action("Force armoury door", "HasCrowbar", "ArmouryOpen", () => 5)
    .Action("Grab crowbar", "", "HasCrowbar", () => 4)
    .Action("Take rifle", "ArmouryOpen RifleInRack", "HasRifle !RifleInRack", () => 1)
    .Action("Load rifle", "HasRifle HasAmmo", "RifleLoaded", () => 1)
    .Action("Fetch ammo", "", "HasAmmo", () => ammoFar)
    .Action("Shoot intruder", "RifleLoaded SeesIntruder", "!Intruder !RifleLoaded !HasAmmo", () => 2)
    .Action("Tackle intruder", "SeesIntruder !Hurt", "!Intruder Hurt", () => 14)
    .Action("Search deck", "Intruder", "SeesIntruder", () => 3)
    .Action("Restart generator", "", "PowerOn", () => 4)
    .Action("Use medkit", "PowerOn", "!Hurt", () => 3)
    .Action("Silence alarm", "!Intruder PowerOn", "!Alarm", () => 1)
    .Goal("Stop the intruder", "!Intruder", w => 10)
    .Goal("Get patched up", "!Hurt", w => 8)
    .Goal("Quiet the alarm", "!Alarm", w => 6)
    .Goal("Walk the deck", "Patrolled", w => 1);
var planner = new Planner(domain);

if (args is ["test"]) return Test();

ulong world = domain.Parse("KeycardOnDesk RifleInRack PowerOn").ApplyTo(0);
Tell("22:00  Quiet night.");
Shift();
Change("23:14  Someone is on the lower deck. The alarm goes.", "Intruder Alarm !SeesIntruder !Patrolled");
Shift();
Change("01:40  Another one. This one took the keycard, and there's no time to walk for ammo.", "Intruder Alarm !SeesIntruder !KeycardOnDesk !HasKeycard !HasRifle RifleInRack !ArmouryOpen !Patrolled");
ammoFar = 20;
Shift();
Change("03:05  A wave takes out the generator, and he slips.", "!PowerOn Hurt Alarm !Patrolled");
Shift();
return 0;

void Tell(string text) => Console.WriteLine(text);
void Change(string text, string facts)
{
    Tell("");
    Tell(text);
    world = domain.Parse(facts).ApplyTo(world);
}
void Shift()
{
    while (planner.Decide(world) is var (goal, plan))
    {
        Tell($"       {goal.Name}: {string.Join(" > ", plan.Select(a => a.Name))}   ({planner.Explored} states looked at)");
        foreach (GoapAction action in plan) world = action.Does.ApplyTo(world);
    }
}

int Test()
{
    void Check(string name, bool ok)
    {
        Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}");
        if (!ok) Environment.Exit(1);
    }

    // Against Dijkstra forwards over every reachable state, on random small worlds.
    var random = new Random(3);
    int solved = 0, impossible = 0;
    for (int round = 0; round < 3000; round++)
    {
        var small = new Domain();
        for (int i = 0; i < 6; i++) small.Fact($"F{i}");
        Facts Some(int count)
        {
            Facts facts = Facts.None;
            for (int i = 0; i < count; i++) facts = facts.With(random.Next(6), random.Next(2) == 0);
            return facts;
        }
        for (int i = 0; i < 7; i++)
        {
            float cost = random.Next(1, 9);
            small.Actions.Add(new GoapAction($"A{i}", Some(random.Next(0, 3)), Some(random.Next(1, 3)), () => cost));
        }
        ulong start = (ulong)random.Next(64);
        Facts wants = Some(2);
        var best = new Dictionary<ulong, float> { [start] = 0 };
        var queue = new PriorityQueue<ulong, float>();
        queue.Enqueue(start, 0);
        float? truth = null;
        while (queue.TryDequeue(out ulong state, out float spent))
        {
            if (spent > best[state]) continue;
            if (wants.HoldIn(state)) { truth = spent; break; }
            foreach (GoapAction action in small.Actions)
            {
                if (!action.Needs.HoldIn(state)) continue;
                ulong next = action.Does.ApplyTo(state);
                float total = spent + action.Cost();
                if (best.TryGetValue(next, out float known) && known <= total) continue;
                best[next] = total;
                queue.Enqueue(next, total);
            }
        }
        List<GoapAction>? plan = new Planner(small).Plan(start, wants);
        if (truth is null)
        {
            if (plan is not null) Check($"round {round}: planned the impossible", false);
            impossible++;
            continue;
        }
        if (plan is null) Check($"round {round}: missed a plan", false);
        ulong now = start;
        float paid = 0;
        foreach (GoapAction action in plan!)
        {
            if (!action.Needs.HoldIn(now)) Check($"round {round}: {action.Name} wasn't possible", false);
            now = action.Does.ApplyTo(now);
            paid += action.Cost();
        }
        if (!wants.HoldIn(now) || MathF.Abs(paid - truth.Value) > 0.001f) Check($"round {round}: paid {paid}, best is {truth}", false);
        solved++;
    }
    Check($"{solved} random plans all valid and as cheap as brute force, {impossible} impossible ones spotted", solved > 1000);

    ulong world0 = domain.Parse("KeycardOnDesk RifleInRack PowerOn Intruder Alarm").ApplyTo(0);
    for (int i = 0; i < 2000; i++) planner.Decide(world0);
    var clock = Stopwatch.StartNew();
    for (int i = 0; i < 20000; i++) planner.Decide(world0);
    Check($"{clock.Elapsed.TotalMicroseconds / 20000:F0} microseconds a decision with {domain.Actions.Count} actions", clock.Elapsed.TotalSeconds < 20);
    return 0;
}
