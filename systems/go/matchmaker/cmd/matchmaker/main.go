// Command matchmaker serves the queue on PORT, with MATCHMAKER_KEY as the shared secret.
package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"time"

	"github.com/fornorharry/fornorharry.github.io/systems/go/matchmaker"
)

func main() {
	key, port := os.Getenv("MATCHMAKER_KEY"), os.Getenv("PORT")
	if key == "" {
		log.Fatal("set MATCHMAKER_KEY first")
	}
	if port == "" {
		port = "8080"
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	server := matchmaker.NewServer(matchmaker.New(matchmaker.Default()), key)
	go server.Run(ctx, time.Second)
	web := &http.Server{Addr: ":" + port, Handler: server.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		_ = web.Close()
	}()
	log.Printf("matchmaker on :%s", port)
	log.Print(web.ListenAndServe())
}
