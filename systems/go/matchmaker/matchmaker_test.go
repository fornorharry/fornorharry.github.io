package matchmaker

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

var regions = []string{"eu", "us", "asia"}

func party(r *rand.Rand, id int, now time.Time) *Ticket {
	size := 1
	if n := r.Float64(); n > 0.9 {
		size = 3 + r.Intn(2)
	} else if n > 0.7 {
		size = 2
	}
	t := &Ticket{ID: fmt.Sprint("t", id), Rating: 1500 + r.NormFloat64()*300, Joined: now, Ping: map[string]int{}}
	home := r.Intn(3)
	for i, name := range regions {
		if i == home {
			t.Ping[name] = 15 + r.Intn(50)
		} else {
			t.Ping[name] = 95 + r.Intn(120)
		}
	}
	for i := 0; i < size; i++ {
		t.Players = append(t.Players, int64(id*10+i))
	}
	return t
}

// Twenty minutes of players arriving, about 90 parties a minute.
func TestTwentyMinutesOfTraffic(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	cfg := Default()
	q := New(cfg)
	now := time.Unix(0, 0)
	placed := map[int64]bool{}
	var waits, gaps []float64
	id := 0
	for second := 0; second < 1200; second++ {
		now = now.Add(time.Second)
		for n := r.Intn(4); n > 0; n-- {
			id++
			if err := q.Join(party(r, id, now)); err != nil {
				t.Fatal(err)
			}
		}
		for _, m := range q.Tick(now) {
			for _, team := range m.Teams {
				count := 0
				for _, ticket := range team {
					count += len(ticket.Players)
					waits = append(waits, now.Sub(ticket.Joined).Seconds())
					if ticket.Ping[m.Region] > cfg.MaxPing {
						t.Fatalf("%s was sent to a region it can't play", ticket.ID)
					}
					for _, p := range ticket.Players {
						if placed[p] {
							t.Fatalf("player %d is in two matches", p)
						}
						placed[p] = true
					}
				}
				if count != cfg.TeamSize {
					t.Fatalf("a team has %d players", count)
				}
			}
			gaps = append(gaps, m.Gap)
		}
	}
	sort.Float64s(waits)
	sort.Float64s(gaps)
	t.Logf("%d matches, %d parties in, %d left waiting", len(gaps), id, q.Len())
	t.Logf("wait: median %.0f s, 95%% under %.0f s", waits[len(waits)/2], waits[len(waits)*95/100])
	t.Logf("team rating gap: median %.1f, 95%% under %.1f", gaps[len(gaps)/2], gaps[len(gaps)*95/100])
	if waits[len(waits)/2] > 30 || gaps[len(gaps)/2] > 30 || q.Len() > id/8 {
		t.Fatal("too slow or too unfair")
	}
}

func TestBadTicketsAreRefused(t *testing.T) {
	q := New(Default())
	ping := map[string]int{"eu": 20}
	good := &Ticket{ID: "a", Players: []int64{1, 2}, Rating: 1500, Ping: ping}
	if err := q.Join(good); err != nil {
		t.Fatal(err)
	}
	for name, bad := range map[string]*Ticket{
		"empty":      {ID: "b", Rating: 1500, Ping: ping},
		"too big":    {ID: "b", Players: []int64{3, 4, 5, 6, 7}, Rating: 1500, Ping: ping},
		"NaN":        {ID: "b", Players: []int64{3}, Rating: math.NaN(), Ping: ping},
		"twice":      {ID: "b", Players: []int64{2}, Rating: 1500, Ping: ping},
		"same twice": {ID: "b", Players: []int64{3, 3}, Rating: 1500, Ping: ping},
		"no region":  {ID: "b", Players: []int64{3}, Rating: 1500, Ping: map[string]int{"eu": 900}},
	} {
		if q.Join(bad) == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if q.Len() != 1 || !q.Leave("a") || q.Leave("a") {
		t.Error("the queue is wrong after refusals")
	}
}

func TestManyServersAtOnce(t *testing.T) {
	s := NewServer(New(Default()), "secret")
	web := httptest.NewServer(s.Handler())
	defer web.Close()
	send := func(method, path, key, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, web.URL+path, strings.NewReader(body))
		req.Header.Set("X-Key", key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Error(err)
			return 0, nil
		}
		defer res.Body.Close()
		out := map[string]any{}
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	if code, _ := send("POST", "/tickets", "wrong", "{}"); code != http.StatusUnauthorized {
		t.Fatalf("a wrong key got %d", code)
	}
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			body := fmt.Sprintf(`{"id":"p%d","players":[%d],"rating":%d,"ping":{"eu":30}}`, i, i+1, 1500+i%8)
			if code, _ := send("POST", "/tickets", "secret", body); code != http.StatusCreated {
				t.Errorf("join got %d", code)
			}
		}()
	}
	wg.Wait()
	s.tick()
	matched := 0
	for i := 0; i < 64; i++ {
		if _, out := send("GET", fmt.Sprint("/tickets/p", i), "secret", ""); out["state"] == "matched" {
			matched++
		}
	}
	if matched != 64 {
		t.Fatalf("%d of 64 were matched", matched)
	}
}
