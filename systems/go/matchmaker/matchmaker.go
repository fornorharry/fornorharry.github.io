// Package matchmaker builds fair team matches from a live queue, across many Roblox servers.
//
// A Roblox server can only see its own players. This runs outside and is called with
// HttpService, so everyone who presses Play, on any server, lands in one queue.
//
// Players start by accepting only close opponents, and accept a wider gap the longer they
// wait. Parties always stay together. When enough compatible tickets exist, the split into
// two teams is searched exhaustively for the smallest difference in strength.
package matchmaker

import (
	"errors"
	"math"
	"sort"
	"sync"
	"time"
)

// Ticket is one party waiting for a match.
type Ticket struct {
	ID      string         `json:"id"`
	Players []int64        `json:"players"` // Roblox user ids
	Rating  float64        `json:"rating"`  // the party's average
	Ping    map[string]int `json:"ping"`    // region name to milliseconds
	Joined  time.Time      `json:"joined"`
}

// Match is two teams and where they should play.
type Match struct {
	Teams  [2][]*Ticket `json:"teams"`
	Region string       `json:"region"`
	Gap    float64      `json:"gap"` // difference between the teams' average ratings
	Spread float64      `json:"spread"`
}

// Config tunes the trade between waiting and fairness.
type Config struct {
	TeamSize  int
	StartGap  float64 // rating difference accepted straight away
	GapPerSec float64 // how much wider that gets each second
	MaxGap    float64
	StartPing int
	PingPerS  float64
	MaxPing   int
}

// Default suits a 4v4 with ratings around 1500.
func Default() Config {
	return Config{TeamSize: 4, StartGap: 60, GapPerSec: 12, MaxGap: 600, StartPing: 80, PingPerS: 4, MaxPing: 220}
}

// Errors returned by Join.
var (
	ErrBadParty = errors.New("a party needs between 1 and TeamSize players")
	ErrQueued   = errors.New("one of these players is already in the queue")
	ErrRating   = errors.New("rating must be a real number")
	ErrNoRegion = errors.New("no region has a usable ping")
)

// Queue is safe to use from many goroutines.
type Queue struct {
	cfg     Config
	mu      sync.Mutex
	tickets map[string]*Ticket
	players map[int64]string
}

// New returns an empty queue.
func New(cfg Config) *Queue {
	return &Queue{cfg: cfg, tickets: map[string]*Ticket{}, players: map[int64]string{}}
}

// Join adds a party. Nothing changes if it returns an error.
func (q *Queue) Join(t *Ticket) error {
	if len(t.Players) == 0 || len(t.Players) > q.cfg.TeamSize || t.ID == "" {
		return ErrBadParty
	}
	if math.IsNaN(t.Rating) || math.IsInf(t.Rating, 0) {
		return ErrRating
	}
	usable := false
	for _, ms := range t.Ping {
		usable = usable || (ms >= 0 && ms <= q.cfg.MaxPing)
	}
	if !usable {
		return ErrNoRegion
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if _, taken := q.tickets[t.ID]; taken {
		return ErrQueued
	}
	seen := map[int64]bool{}
	for _, p := range t.Players {
		if _, taken := q.players[p]; taken || seen[p] {
			return ErrQueued
		}
		seen[p] = true
	}
	q.tickets[t.ID] = t
	for _, p := range t.Players {
		q.players[p] = t.ID
	}
	return nil
}

// Leave removes a party, and reports whether it was still waiting.
func (q *Queue) Leave(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	t, ok := q.tickets[id]
	if ok {
		q.remove(t)
	}
	return ok
}

// Len is the number of parties waiting.
func (q *Queue) Len() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.tickets)
}

func (q *Queue) remove(t *Ticket) {
	delete(q.tickets, t.ID)
	for _, p := range t.Players {
		delete(q.players, p)
	}
}

func (q *Queue) gap(t *Ticket, now time.Time) float64 {
	return math.Min(q.cfg.StartGap+now.Sub(t.Joined).Seconds()*q.cfg.GapPerSec, q.cfg.MaxGap)
}

func (q *Queue) pingLimit(t *Ticket, now time.Time) int {
	limit := float64(q.cfg.StartPing) + now.Sub(t.Joined).Seconds()*q.cfg.PingPerS
	return int(math.Min(limit, float64(q.cfg.MaxPing)))
}

// Tick forms every match it can right now. Longest wait goes first, so nobody starves.
func (q *Queue) Tick(now time.Time) []Match {
	q.mu.Lock()
	defer q.mu.Unlock()
	waiting := make([]*Ticket, 0, len(q.tickets))
	for _, t := range q.tickets {
		waiting = append(waiting, t)
	}
	sort.Slice(waiting, func(i, j int) bool {
		if !waiting[i].Joined.Equal(waiting[j].Joined) {
			return waiting[i].Joined.Before(waiting[j].Joined)
		}
		return waiting[i].ID < waiting[j].ID
	})
	var matches []Match
	for _, anchor := range waiting {
		if _, still := q.tickets[anchor.ID]; !still {
			continue
		}
		if m, ok := q.build(anchor, waiting, now); ok {
			for _, team := range m.Teams {
				for _, t := range team {
					q.remove(t)
				}
			}
			matches = append(matches, m)
		}
	}
	return matches
}

// build tries to make a match around one ticket, in its best region first.
func (q *Queue) build(anchor *Ticket, waiting []*Ticket, now time.Time) (Match, bool) {
	regions := make([]string, 0, len(anchor.Ping))
	for r, ms := range anchor.Ping {
		if ms >= 0 && ms <= q.pingLimit(anchor, now) {
			regions = append(regions, r)
		}
	}
	sort.Slice(regions, func(i, j int) bool {
		if anchor.Ping[regions[i]] != anchor.Ping[regions[j]] {
			return anchor.Ping[regions[i]] < anchor.Ping[regions[j]]
		}
		return regions[i] < regions[j]
	})
	for _, region := range regions {
		var near []*Ticket
		for _, t := range waiting {
			if _, still := q.tickets[t.ID]; !still || t == anchor {
				continue
			}
			ms, plays := t.Ping[region]
			apart := math.Abs(t.Rating - anchor.Rating)
			// Both sides have to accept the gap, not just the one who has waited.
			if plays && ms >= 0 && ms <= q.pingLimit(t, now) && apart <= q.gap(anchor, now) && apart <= q.gap(t, now) {
				near = append(near, t)
			}
		}
		sort.SliceStable(near, func(i, j int) bool {
			return math.Abs(near[i].Rating-anchor.Rating) < math.Abs(near[j].Rating-anchor.Rating)
		})
		if len(near) > 24 {
			near = near[:24]
		}
		if m, ok := q.split(anchor, near, now); ok {
			m.Region = region
			return m, true
		}
	}
	return Match{}, false
}

// split searches every way of filling two teams and keeps the most even one.
func (q *Queue) split(anchor *Ticket, near []*Ticket, now time.Time) (Match, bool) {
	size := q.cfg.TeamSize
	limit := q.gap(anchor, now)
	best := Match{Gap: math.Inf(1)}
	found := false
	budget := 20000
	var teams [2][]*Ticket
	teams[0] = append(teams[0], anchor)
	counts := [2]int{len(anchor.Players), 0}
	sums := [2]float64{anchor.Rating * float64(len(anchor.Players)), 0}

	var search func(at int)
	search = func(at int) {
		if budget--; budget < 0 {
			return
		}
		if counts[0] == size && counts[1] == size {
			gap := math.Abs(sums[0]-sums[1]) / float64(size)
			if gap < best.Gap && gap <= limit/2 {
				found = true
				low, high := math.Inf(1), math.Inf(-1)
				best = Match{Gap: gap}
				for i := range teams {
					best.Teams[i] = append([]*Ticket(nil), teams[i]...)
					for _, t := range teams[i] {
						low, high = math.Min(low, t.Rating), math.Max(high, t.Rating)
					}
				}
				best.Spread = high - low
			}
			return
		}
		if at == len(near) || (found && best.Gap < 1) {
			return
		}
		t := near[at]
		n := len(t.Players)
		for side := range teams {
			if counts[side]+n > size {
				continue
			}
			teams[side] = append(teams[side], t)
			counts[side] += n
			sums[side] += t.Rating * float64(n)
			search(at + 1)
			teams[side] = teams[side][:len(teams[side])-1]
			counts[side] -= n
			sums[side] -= t.Rating * float64(n)
		}
		search(at + 1)
	}
	search(0)
	return best, found
}
