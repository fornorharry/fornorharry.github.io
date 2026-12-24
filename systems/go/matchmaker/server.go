package matchmaker

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// Server is the HTTP side, called from Roblox with HttpService:RequestAsync.
//
//	POST   /tickets        join the queue
//	GET    /tickets/{id}   waiting, or the match it was put in
//	DELETE /tickets/{id}   leave
type Server struct {
	queue *Queue
	key   string
	mu    sync.Mutex
	done  map[string]result
	now   func() time.Time
}

type result struct {
	match Match
	at    time.Time
}

// NewServer needs a shared secret, which every request sends in the X-Key header. Keep it in
// a Roblox secret, never in a script.
func NewServer(q *Queue, key string) *Server {
	return &Server{queue: q, key: key, done: map[string]result{}, now: time.Now}
}

// Run forms matches until the context ends.
func (s *Server) Run(ctx context.Context, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.tick()
		}
	}
}

func (s *Server) tick() {
	now := s.now()
	matches := s.queue.Tick(now)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, m := range matches {
		for _, team := range m.Teams {
			for _, t := range team {
				s.done[t.ID] = result{m, now}
			}
		}
	}
	for id, r := range s.done {
		if now.Sub(r.at) > 2*time.Minute {
			delete(s.done, id)
		}
	}
}

// Handler returns the routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /tickets", func(w http.ResponseWriter, r *http.Request) {
		var t Ticket
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&t); err != nil {
			reply(w, http.StatusBadRequest, map[string]string{"error": "that isn't a ticket"})
			return
		}
		t.Joined = s.now() // Never trust a clock that isn't ours.
		if err := s.queue.Join(&t); err != nil {
			reply(w, http.StatusConflict, map[string]string{"error": err.Error()})
			return
		}
		reply(w, http.StatusCreated, map[string]string{"state": "waiting"})
	})
	mux.HandleFunc("GET /tickets/{id}", func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		found, ok := s.done[r.PathValue("id")]
		s.mu.Unlock()
		if !ok {
			reply(w, http.StatusOK, map[string]string{"state": "waiting"})
			return
		}
		reply(w, http.StatusOK, map[string]any{"state": "matched", "match": found.match})
	})
	mux.HandleFunc("DELETE /tickets/{id}", func(w http.ResponseWriter, r *http.Request) {
		reply(w, http.StatusOK, map[string]bool{"left": s.queue.Leave(r.PathValue("id"))})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Key")), []byte(s.key)) != 1 {
			reply(w, http.StatusUnauthorized, map[string]string{"error": "wrong key"})
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func reply(w http.ResponseWriter, code int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}
