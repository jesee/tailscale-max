package tsmaxcore

import (
	"context"
	"errors"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	defaultKeepaliveIntervalSec = 15
	minKeepaliveIntervalSec     = 5
	defaultKeepaliveReqTimeout  = 10 * time.Second
	maxKeepaliveMisses          = 3
)

func normalizeKeepaliveInterval(sec int32) time.Duration {
	if sec <= 0 {
		return 0
	}
	if sec < minKeepaliveIntervalSec {
		sec = minKeepaliveIntervalSec
	}
	return time.Duration(sec) * time.Second
}

// sendKeepAliveProbe sends keepalive@openssh.com and enforces timeout without
// stacking duplicate SendRequest calls on mux.globalSentMu if a prior call is
// still blocked waiting on a half-open TCP socket.
func sendKeepAliveProbe(
	ctx context.Context,
	client *ssh.Client,
	timeout time.Duration,
	inflight *<-chan error,
) error {
	if client == nil {
		return errors.New("nil ssh client")
	}

	if *inflight == nil {
		ch := make(chan error, 1)
		*inflight = ch
		go func() {
			_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
			ch <- err
		}()
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case err := <-(*inflight):
		*inflight = nil
		return err
	case <-timer.C:
		return context.DeadlineExceeded
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (m *sshManager) runKeepAliveLoop(
	connCtx context.Context,
	s *sshSession,
	client *ssh.Client,
	connGen uint64,
	interval time.Duration,
) {
	if interval <= 0 {
		return
	}
	reqTimeout := m.getKeepaliveReqTimeout()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	var inflight <-chan error

	for {
		select {
		case <-connCtx.Done():
			return
		case <-ticker.C:
			if connCtx.Err() != nil {
				return
			}
			err := sendKeepAliveProbe(connCtx, client, reqTimeout, &inflight)
			if connCtx.Err() != nil {
				return
			}
			if err == nil {
				s.resetMissedKeepalives(connGen)
				continue
			}

			misses := s.incMissedKeepalives(connGen)
			if misses >= maxKeepaliveMisses {
				s.handleKeepaliveTimeout(connGen)
				return
			}
		}
	}
}
