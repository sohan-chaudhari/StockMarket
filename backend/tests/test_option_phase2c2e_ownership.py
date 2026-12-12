"""Phase 2C.2E -- single-flight OWNERSHIP correction.

Phase 2C.2D reclamation could hand a key to a newer leader while the old leader
was still running. The old leader's `_inflight_finish()` then popped whatever
entry occupied the key -- i.e. the NEW leader's -- published its own (older)
outcome and signalled the new leader's event. That let followers receive the
stale payload and let a third caller become a leader alongside the still-running
one (a duplicate provider fetch).

The correction: `_inflight_finish(key, entry, ...)` requires
`_INFLIGHT.get(key) is entry` under the registry lock. Only the owner may remove
the entry, publish the outcome or set the event.

All tests here are deterministic: reclamation eligibility is produced by moving
`entry.started_at` into the past instead of sleeping, and every wait is bounded.
No network, no broker, no database.
"""

import threading

import option_live_service as live
import option_provider as prov

KEY = "live:NIFTY:2026-12-29:20"


def _fresh():
    live.reset_inflight()


def _reclaimable(entry):
    """Make an entry eligible for reclamation without sleeping."""
    entry.started_at -= 3600.0
    return entry


class _Waiter(threading.Thread):
    """Simulates the follower body: wait for the event, then read the outcome."""

    def __init__(self, entry, key):
        super().__init__(daemon=True)
        self.entry = entry
        self.key = key
        self.outcome = None
        self.started = threading.Event()

    def run(self):
        self.started.set()
        live._inflight_wait(self.entry)
        self.outcome = live._inflight_outcome(self.key)


# ===========================================================================
# A. The original ownership race
# ===========================================================================

def test_old_leader_cannot_disturb_the_new_leader():
    _fresh()
    is_a, A = live._inflight_begin(KEY, 0.05)
    assert is_a

    _reclaimable(A)                                  # A is now reclaimable
    is_b, B = live._inflight_begin(KEY, 5.0)
    assert is_b and B is not A, "B must reclaim the abandoned key"

    published = live._inflight_finish(KEY, A, payload={"who": "A-late"})
    assert published is False, "a non-owner must publish nothing"

    with live._INFLIGHT_LOCK:
        assert live._INFLIGHT.get(KEY) is B, "B's entry must survive A's late finish"
    assert B.event.is_set() is False, "A must not signal B's event"
    assert live._inflight_outcome(KEY) is None, "A must not publish into B's outcome slot"

    # and a third caller still cannot become a leader while B is active
    is_c, C = live._inflight_begin(KEY, 5.0)
    assert is_c is False and C is B
    _fresh()


def test_followers_of_the_new_leader_do_not_receive_the_old_outcome():
    _fresh()
    _is_a, A = live._inflight_begin(KEY, 0.05)
    _reclaimable(A)
    _is_b, B = live._inflight_begin(KEY, 5.0)

    waiter = _Waiter(B, KEY)
    waiter.start()
    assert waiter.started.wait(2)

    live._inflight_finish(KEY, A, payload={"who": "A-late"})
    assert waiter.is_alive(), "A's finish must not wake B's followers"
    assert waiter.outcome is None

    live._inflight_finish(KEY, B, payload={"who": "B"})
    waiter.join(5)
    assert waiter.outcome == ("ok", {"who": "B"}), waiter.outcome
    _fresh()


def test_late_leader_cannot_start_a_third_concurrent_fetch():
    """The original bug let a third caller lead while B was still fetching."""
    _fresh()
    _is_a, A = live._inflight_begin(KEY, 0.05)
    _reclaimable(A)
    _is_b, B = live._inflight_begin(KEY, 5.0)

    live._inflight_finish(KEY, A, payload={"who": "A-late"})   # previously popped B

    # B is still the registered leader, so any caller is a follower
    is_third, entry = live._inflight_begin(KEY, 5.0)
    assert is_third is False, "a third caller must not become a leader"
    assert entry is B
    _fresh()


# ===========================================================================
# B. The new leader completing normally
# ===========================================================================

def test_new_leader_finishes_and_owns_its_cleanup():
    _fresh()
    _is_a, A = live._inflight_begin(KEY, 0.05)
    _reclaimable(A)
    _is_b, B = live._inflight_begin(KEY, 5.0)
    live._inflight_finish(KEY, A, payload={"who": "A-late"})   # ignored

    published = live._inflight_finish(KEY, B, payload={"who": "B"})
    assert published is True
    with live._INFLIGHT_LOCK:
        assert KEY not in live._INFLIGHT, "B must remove its own entry"
    assert B.event.is_set()
    assert live._inflight_outcome(KEY) == ("ok", {"who": "B"})
    assert live.inflight_info()["in_flight"] == 0
    _fresh()


# ===========================================================================
# C. The old leader failing after reclamation
# ===========================================================================

def test_old_leader_failure_cannot_poison_the_new_leader():
    _fresh()
    _is_a, A = live._inflight_begin(KEY, 0.05)
    _reclaimable(A)
    _is_b, B = live._inflight_begin(KEY, 5.0)

    published = live._inflight_finish(KEY, A, error=prov.ProviderThrottled("stale failure"))
    assert published is False
    with live._INFLIGHT_LOCK:
        assert live._INFLIGHT.get(KEY) is B
    assert B.event.is_set() is False
    assert live._inflight_outcome(KEY) is None, "A's error must not become B's outcome"

    # B still succeeds and publishes its own result
    assert live._inflight_finish(KEY, B, payload={"who": "B"}) is True
    assert live._inflight_outcome(KEY) == ("ok", {"who": "B"})
    _fresh()


# ===========================================================================
# D. Normal behaviour preserved
# ===========================================================================

def test_owner_success_publishes_and_signals():
    _fresh()
    _is, entry = live._inflight_begin(KEY, 5.0)
    waiter = _Waiter(entry, KEY)
    waiter.start()
    assert waiter.started.wait(2)

    assert live._inflight_finish(KEY, entry, payload={"ok": 1}) is True
    waiter.join(5)
    assert waiter.outcome == ("ok", {"ok": 1})
    _fresh()


def test_owner_failure_releases_followers():
    _fresh()
    _is, entry = live._inflight_begin(KEY, 5.0)
    waiter = _Waiter(entry, KEY)
    waiter.start()
    assert waiter.started.wait(2)

    err = prov.ProviderThrottled("slow down")
    assert live._inflight_finish(KEY, entry, error=err) is True
    waiter.join(5)
    assert waiter.outcome == ("err", err)
    _fresh()


def test_abandoned_entry_is_still_reclaimable():
    _fresh()
    _is_a, A = live._inflight_begin(KEY, 0.05)
    _reclaimable(A)
    is_b, B = live._inflight_begin(KEY, 5.0)
    assert is_b and B is not A, "reclamation must remain available"
    assert live._inflight_finish(KEY, B, payload={"ok": 1}) is True
    _fresh()


def test_reset_wakes_waiters_and_blocks_a_late_publish():
    _fresh()
    _is, entry = live._inflight_begin(KEY, 5.0)
    waiter = _Waiter(entry, KEY)
    waiter.start()
    assert waiter.started.wait(2)

    live.reset_inflight()
    waiter.join(5)
    assert waiter.outcome is None, "reset wakes the waiter; no outcome exists"

    # the entry is gone, so the late leader no longer owns it
    assert live._inflight_finish(KEY, entry, payload={"late": True}) is False
    assert live._inflight_outcome(KEY) is None
    _fresh()


def test_finish_of_an_unknown_entry_is_a_no_op():
    _fresh()
    orphan = live._InFlight(5.0)                     # never registered
    assert live._inflight_finish(KEY, orphan, payload={"x": 1}) is False
    assert live._inflight_outcome(KEY) is None
    assert orphan.event.is_set() is False
    _fresh()
