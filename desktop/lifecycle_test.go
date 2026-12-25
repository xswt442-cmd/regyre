package main

import "testing"

func TestLifecycleCloseBehavior(t *testing.T) {
	lc := NewLifecycle()
	lc.SetTrayAvailable(true)

	if got := lc.OnMainWindowClose(CloseBehaviorMinimizeToTray); got != CloseActionHide {
		t.Fatalf("tray available + minimize_to_tray = %v, want CloseActionHide", got)
	}
	if got := lc.OnMainWindowClose(CloseBehaviorQuit); got != CloseActionQuit {
		t.Fatalf("tray available + quit = %v, want CloseActionQuit", got)
	}

	lc.SetTrayAvailable(false)
	if got := lc.OnMainWindowClose(CloseBehaviorMinimizeToTray); got != CloseActionQuit {
		t.Fatalf("tray unavailable + minimize_to_tray = %v, want CloseActionQuit", got)
	}

	lc.SetTrayAvailable(true)
	lc.BeginQuit(false)
	if !lc.IsQuitting() {
		t.Fatalf("expected IsQuitting() == true after BeginQuit")
	}
	if got := lc.OnMainWindowClose(CloseBehaviorMinimizeToTray); got != CloseActionAllow {
		t.Fatalf("quitting + minimize_to_tray = %v, want CloseActionAllow", got)
	}

	lc.CancelQuit()
	if lc.IsQuitting() {
		t.Fatalf("expected IsQuitting() == false after CancelQuit")
	}
	if got := lc.OnMainWindowClose(CloseBehaviorMinimizeToTray); got != CloseActionHide {
		t.Fatalf("after CancelQuit + minimize_to_tray = %v, want CloseActionHide", got)
	}

	lc.BeginQuit(true)
	if got := lc.OnMainWindowClose(CloseBehaviorMinimizeToTray); got != CloseActionAllow {
		t.Fatalf("session ending + minimize_to_tray = %v, want CloseActionAllow", got)
	}
}
