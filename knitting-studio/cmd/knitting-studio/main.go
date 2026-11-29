package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/slchumak75-sketch/knitting-studio/internal/desktop"
	"github.com/slchumak75-sketch/knitting-studio/internal/server"
)

func main() {
	var (
		serverMode bool
		noBrowser  bool
		listenAddr string
		dataDir    string
	)

	flag.BoolVar(&serverMode, "server", false, "Серверный режим (без автозакрытия окна)")
	flag.BoolVar(&noBrowser, "no-browser", false, "Не открывать окно браузера автоматически")
	flag.StringVar(&listenAddr, "addr", "", "Адрес HTTP-сервера (по умолчанию 127.0.0.1:0 в десктоп-режиме или 0.0.0.0:8080 в -server)")
	flag.StringVar(&dataDir, "data-dir", "", "Каталог для сохранения проектов схем вязания")
	flag.Parse()

	desktopMode := !serverMode
	if listenAddr == "" {
		if desktopMode {
			listenAddr = "127.0.0.1:0"
		} else {
			listenAddr = "0.0.0.0:8080"
		}
	}

	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		log.Fatalf("Не удалось запустить HTTP-сервер на %s: %v", listenAddr, err)
	}
	actualAddr := ln.Addr().String()
	url := fmt.Sprintf("http://%s", actualAddr)

	app := server.New(desktopMode, dataDir)
	srv := &http.Server{
		Handler:           app.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Printf("HTTP server error: %v", err)
		}
	}()

	if desktopMode && !noBrowser {
		desktop.HideConsole()
		if err := desktop.OpenAppWindow(url); err != nil {
			log.Printf("Не удалось открыть окно приложения (%s): %v", url, err)
		}
	} else {
		log.Printf("Вязальный Конструктор запущен: %s", url)
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)

	select {
	case <-sigCh:
	case <-app.ShutdownChan():
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
