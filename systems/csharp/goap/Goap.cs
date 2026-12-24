// Goal-oriented action planning: NPCs that work out for themselves how to get what they want.
//
// You describe actions (what must be true first, what becomes true after, what it costs) and
// goals. Nobody scripts "get the key, open the locker, take the gun". The planner finds that
// chain, and finds a different one when the locker is empty.
//
// The world is a set of up to 64 facts packed into one ulong, so checking a precondition is
// an AND, applying an effect is an AND and an OR, and a state is its own hash key. The search
// is A* backwards from the goal, which ignores everything that has nothing to do with it.
//
// Drop Goap.cs into Unity or Godot as it is. No engine types, no allocation once warm.
namespace Goap;

/// <summary>Some facts that must be true and some that must be false.</summary>
public readonly record struct Facts(ulong Mask, ulong Values)
{
    public static readonly Facts None = new(0, 0);

    public Facts With(int fact, bool value)
    {
        ulong bit = 1UL << fact;
        return new Facts(Mask | bit, value ? Values | bit : Values & ~bit);
    }

    public bool HoldIn(ulong world) => (world & Mask) == Values;
    public ulong ApplyTo(ulong world) => (world & ~Mask) | Values;
    public int Unmet(ulong world) => System.Numerics.BitOperations.PopCount((world & Mask) ^ Values);
}

public sealed class GoapAction(string name, Facts needs, Facts does, Func<float> cost)
{
    public string Name { get; } = name;
    public Facts Needs { get; } = needs;
    public Facts Does { get; } = does;

    /// <summary>Asked again for every plan, so it can depend on distance, danger or ammo.</summary>
    public Func<float> Cost { get; } = cost;
}

public sealed record Goal(string Name, Facts Wants, Func<ulong, float> Priority);

/// <summary>Names for facts, so nobody has to remember bit numbers.</summary>
public sealed class Domain
{
    private readonly List<string> _facts = [];
    public List<GoapAction> Actions { get; } = [];
    public List<Goal> Goals { get; } = [];
    public IReadOnlyList<string> FactNames => _facts;

    public int Fact(string name)
    {
        int at = _facts.IndexOf(name);
        if (at >= 0) return at;
        if (_facts.Count == 64) throw new InvalidOperationException("a domain can have at most 64 facts");
        _facts.Add(name);
        return _facts.Count - 1;
    }

    /// <summary>Reads "HasKey !DoorOpen" as HasKey true, DoorOpen false.</summary>
    public Facts Parse(string text)
    {
        Facts facts = Facts.None;
        foreach (string word in text.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            facts = facts.With(Fact(word.TrimStart('!')), word[0] != '!');
        return facts;
    }

    public Domain Action(string name, string needs, string does, Func<float> cost)
    {
        Actions.Add(new GoapAction(name, Parse(needs), Parse(does), cost));
        return this;
    }

    public Domain Goal(string name, string wants, Func<ulong, float> priority)
    {
        Goals.Add(new Goal(name, Parse(wants), priority));
        return this;
    }
}

public sealed class Planner(Domain domain)
{
    // A node is "what still has to be true". The start is the goal, and it's solved when the
    // real world already satisfies the node.
    private readonly record struct Node(Facts Open, int Parent, int Action, float Spent);

    private readonly List<Node> _nodes = [];
    private readonly PriorityQueue<int, float> _open = new();
    private readonly Dictionary<Facts, float> _best = [];
    private float[] _costs = [];

    public int Explored { get; private set; }

    /// <summary>The cheapest chain of actions from this world to the goal, or null.</summary>
    public List<GoapAction>? Plan(ulong world, Facts goal, int limit = 4000)
    {
        _nodes.Clear();
        _open.Clear();
        _best.Clear();
        Explored = 0;
        List<GoapAction> actions = domain.Actions;
        if (_costs.Length < actions.Count) _costs = new float[actions.Count];
        float cheapest = float.MaxValue;
        int mostFixed = 1;
        for (int i = 0; i < actions.Count; i++)
        {
            _costs[i] = MathF.Max(actions[i].Cost(), 0.01f);
            cheapest = MathF.Min(cheapest, _costs[i]);
            mostFixed = Math.Max(mostFixed, System.Numerics.BitOperations.PopCount(actions[i].Does.Mask));
        }
        // Never more than the truth: even the best action fixes at most `mostFixed` facts.
        float Guess(Facts open) => MathF.Ceiling(open.Unmet(world) / (float)mostFixed) * cheapest;

        _nodes.Add(new Node(goal, -1, -1, 0));
        _best[goal] = 0;
        _open.Enqueue(0, Guess(goal));
        while (_open.TryDequeue(out int at, out _) && Explored < limit)
        {
            Node node = _nodes[at];
            if (node.Spent > _best[node.Open]) continue;
            Explored++;
            if (node.Open.HoldIn(world))
            {
                var plan = new List<GoapAction>();
                for (int i = at; _nodes[i].Parent >= 0; i = _nodes[i].Parent) plan.Add(actions[_nodes[i].Action]);
                return plan;
            }
            for (int i = 0; i < actions.Count; i++)
            {
                GoapAction action = actions[i];
                ulong shared = action.Does.Mask & node.Open.Mask;
                // Must help with something still open, and not break anything else.
                if (shared == 0 || ((action.Does.Values ^ node.Open.Values) & shared) != 0) continue;
                ulong leftMask = node.Open.Mask & ~action.Does.Mask;
                ulong leftValues = node.Open.Values & leftMask;
                // Its own needs must agree with what's left.
                ulong both = leftMask & action.Needs.Mask;
                if (((leftValues ^ action.Needs.Values) & both) != 0) continue;
                var before = new Facts(leftMask | action.Needs.Mask, leftValues | action.Needs.Values);
                float spent = node.Spent + _costs[i];
                if (_best.TryGetValue(before, out float known) && known <= spent) continue;
                _best[before] = spent;
                _nodes.Add(new Node(before, at, i, spent));
                _open.Enqueue(_nodes.Count - 1, spent + Guess(before));
            }
        }
        return null;
    }

    /// <summary>The most important goal that can be reached, and how.</summary>
    public (Goal Goal, List<GoapAction> Plan)? Decide(ulong world)
    {
        foreach (Goal goal in domain.Goals.Where(g => !g.Wants.HoldIn(world) && g.Priority(world) > 0).OrderByDescending(g => g.Priority(world)))
            if (Plan(world, goal.Wants) is { } plan) return (goal, plan);
        return null;
    }
}
