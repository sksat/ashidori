// The viewer cap and the replacement of a browser tab's earlier registration
// (server/src/viewer-pairings.ts `activation`): formal/tla/ViewerSlots.tla in Quint, with the cap of the code.
// server/test/quint-viewer-slots.test.ts replays its action sequences against the code.
module ViewerSlots {
  const MAX: int
  const ATOMIC: bool
  const SAME_USER: bool
  const NULL_COUNTS: bool

  type AttState = Pending | Active | Aborted

  pure val ATTEMPTS = 1.to(4)
  pure def aUser(a: int): int = if (a == 3) 2 else 1
  pure def aSlot(a: int): int = 10 + a
  pure def aReplaces(a: int): int = if (a <= 3) 1 else 0
  pure def vNew(a: int): int = 100 + a
  pure val NEW = ATTEMPTS.map(a => vNew(a))
  // User 1 starts one below the cap: viewer 1 has slot 1, the others have none (0).
  pure val OLD = 1.to(MAX - 1)
  pure val VIEWERS = OLD.union(NEW)

  var vuser: int -> int
  var vslot: int -> int
  var live: int -> bool
  var revokedBy: int -> int
  var att: int -> AttState
  var approver: bool
  var owed: Set[int]

  action init = all {
    vuser' = VIEWERS.mapBy(v => if (OLD.contains(v)) 1 else 0),
    vslot' = VIEWERS.mapBy(v => if (v == 1) 1 else 0),
    live' = VIEWERS.mapBy(v => OLD.contains(v)),
    revokedBy' = VIEWERS.mapBy(_ => 0),
    att' = ATTEMPTS.mapBy(_ => Pending),
    approver' = true,
    owed' = Set(),
  }

  def liveOf(u: int): Set[int] = VIEWERS.filter(v => live.get(v) and vuser.get(v) == u)

  def counted(a: int): Set[int] = liveOf(aUser(a)).filter(v =>
    if (NULL_COUNTS) or { aReplaces(a) == 0, vslot.get(v) == 0, vslot.get(v) != aReplaces(a) }
    else aReplaces(a) == 0 or (vslot.get(v) != 0 and vslot.get(v) != aReplaces(a)))

  def replaced(a: int): Set[int] = VIEWERS.filter(v => and {
    live.get(v), aReplaces(a) != 0, vslot.get(v) == aReplaces(a),
    SAME_USER implies vuser.get(v) == aUser(a), v != vNew(a) })

  action revoke(vs: Set[int], a: int, created: int): bool = all {
    live' = VIEWERS.mapBy(v => if (v == created) true else if (vs.contains(v)) false else live.get(v)),
    revokedBy' = VIEWERS.mapBy(v => if (vs.contains(v)) a else revokedBy.get(v)),
  }

  action activate(a: int): bool = all {
    att.get(a) == Pending, approver,
    counted(a).size() < MAX,
    att' = att.set(a, Active),
    vuser' = vuser.set(vNew(a), aUser(a)),
    vslot' = vslot.set(vNew(a), aSlot(a)),
    revoke(if (ATOMIC) replaced(a) else Set(), a, vNew(a)),
    owed' = if (ATOMIC) owed else owed.union(Set(a)),
    approver' = approver,
  }

  // The cap refuses the activation: nothing changes. Not in the TLA+ model
  // (a stuttering step there); here so that the replay checks the refusal.
  action refuse(a: int): bool = all {
    att.get(a) == Pending, approver,
    counted(a).size() >= MAX,
    att' = att, vuser' = vuser, vslot' = vslot, live' = live,
    revokedBy' = revokedBy, owed' = owed, approver' = approver,
  }

  action revokeLater(a: int): bool = all {
    owed.contains(a),
    revoke(replaced(a), a, 0),
    owed' = owed.exclude(Set(a)),
    vuser' = vuser, vslot' = vslot, att' = att, approver' = approver,
  }

  action end(v: int): bool = all {
    live.get(v),
    live' = live.set(v, false),
    vuser' = vuser, vslot' = vslot, revokedBy' = revokedBy, att' = att, approver' = approver, owed' = owed,
  }

  action abort(a: int): bool = all {
    att.get(a) == Pending,
    att' = att.set(a, Aborted),
    vuser' = vuser, vslot' = vslot, live' = live, revokedBy' = revokedBy, approver' = approver, owed' = owed,
  }

  action revokeApprover: bool = all {
    approver,
    approver' = false,
    att' = ATTEMPTS.mapBy(a => if (att.get(a) == Pending) Aborted else att.get(a)),
    live' = VIEWERS.mapBy(v => if (NEW.contains(v)) false else live.get(v)),
    vuser' = vuser, vslot' = vslot, revokedBy' = revokedBy, owed' = owed,
  }

  action step = {
    nondet a = ATTEMPTS.oneOf()
    nondet v = VIEWERS.oneOf()
    any { activate(a), refuse(a), revokeLater(a), abort(a), end(v), revokeApprover }
  }

  val cap = Set(1, 2).forall(u => liveOf(u).size() <= MAX)
  val replacedBySuccessor = VIEWERS.forall(v => revokedBy.get(v) != 0 implies and {
    att.get(revokedBy.get(v)) == Active,
    vuser.get(vNew(revokedBy.get(v))) == vuser.get(v),
    aReplaces(revokedBy.get(v)) == vslot.get(v) })
  val activeIffViewer = ATTEMPTS.forall(a => (att.get(a) == Active) == (vuser.get(vNew(a)) != 0))
  val inv = and { cap, replacedBySuccessor, activeIffViewer }
}

module code { import ViewerSlots(MAX = 5, ATOMIC = true, SAME_USER = true, NULL_COUNTS = true).* }
module nonatomic { import ViewerSlots(MAX = 5, ATOMIC = false, SAME_USER = true, NULL_COUNTS = true).* }
module otheruser { import ViewerSlots(MAX = 5, ATOMIC = true, SAME_USER = false, NULL_COUNTS = true).* }
module nullslots { import ViewerSlots(MAX = 5, ATOMIC = true, SAME_USER = true, NULL_COUNTS = false).* }
