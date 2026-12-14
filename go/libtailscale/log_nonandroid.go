// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

//go:build !android

package libtailscale

import (
	"log"
	"os"
	"path/filepath"
)

const logLineLimit = 1024

var ID = filepath.Base(os.Args[0])

func initLogging(appCtx AppContext) {
	log.SetFlags(log.Flags() &^ log.LstdFlags)
	if appCtx != nil {
		log.SetOutput(&androidLogWriter{
			appCtx: appCtx,
		})
	}
}

type androidLogWriter struct {
	appCtx AppContext
}

func (w *androidLogWriter) Write(data []byte) (int, error) {
	n := 0
	for len(data) > 0 {
		msg := data
		if len(msg) > logLineLimit {
			msg = msg[:logLineLimit]
		}
		w.appCtx.Log(ID, string(msg))
		n += len(msg)
		data = data[len(msg):]
	}
	return n, nil
}
