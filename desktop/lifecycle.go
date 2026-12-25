package main

import "sync"

type CloseAction int

const (
	CloseActionHide CloseAction = iota
	CloseActionQuit
	CloseActionAllow
)

type Lifecycle struct {
	mu            sync.Mutex
	quitting      bool
	trayAvailable bool
}

func NewLifecycle() *Lifecycle {
	return &Lifecycle{}
}

func (l *Lifecycle) SetTrayAvailable(available bool) {
	l.mu.Lock()
	l.trayAvailable = available
	l.mu.Unlock()
}

func (l *Lifecycle) TrayAvailable() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.trayAvailable
}

func (l *Lifecycle) BeginQuit(_ bool) {
	l.mu.Lock()
	l.quitting = true
	l.mu.Unlock()
}

func (l *Lifecycle) CancelQuit() {
	l.mu.Lock()
	l.quitting = false
	l.mu.Unlock()
}

func (l *Lifecycle) IsQuitting() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.quitting
}

func (l *Lifecycle) OnMainWindowClose(closeBehavior string) CloseAction {
	l.mu.Lock()
	quitting := l.quitting
	trayOK := l.trayAvailable
	l.mu.Unlock()

	if quitting {
		return CloseActionAllow
	}
	if closeBehavior == CloseBehaviorMinimizeToTray && trayOK {
		return CloseActionHide
	}
	return CloseActionQuit
}
