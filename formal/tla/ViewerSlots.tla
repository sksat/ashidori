---------------------------- MODULE ViewerSlots ----------------------------
(***************************************************************************)
(* The viewer cap and the replacement of a browser tab's earlier           *)
(* registration (server/src/viewer-pairings.ts `activation`, migration     *)
(* 0009; docs/design/browser-pairing-v1.md 「同じタブの再登録」).              *)
(*                                                                         *)
(* A viewer (a browser's read-only device) has a user and a slot hash (0:  *)
(* NULL, a viewer of the Worker of migration 0008). An attempt names its   *)
(* user (by the claim), its own slot, and the slot it replaces (0: none).  *)
(* Its activation is one D1 transaction (Atomic = TRUE, the code):         *)
(*   INSERT the viewer if the approving device and the user are valid and  *)
(*     the user's COUNTED viewers are fewer than Max, where COUNTED leaves *)
(*     out the live viewers of the same user whose slot is the one the     *)
(*     attempt replaces (a NULL on either side counts);                    *)
(*   UPDATE the attempt to active if the INSERT happened;                  *)
(*   UPDATE the replaced viewers (same user, live, slot = replaces) to     *)
(*     revoked if the attempt is active with this viewer.                  *)
(* Concurrently: viewers expire or are revoked (by the app, by themselves  *)
(* on unload, by an admin), attempts are aborted, and the approving device *)
(* is revoked (the cascade of migration 0008: its unfinished attempts are  *)
(* aborted and the viewers it approved revoked, in one statement).         *)
(*                                                                         *)
(* Scenario: user 1 has a viewer with slot 1 and a viewer without a slot.  *)
(* Attempts 1 and 2 of user 1 both replace slot 1 (a duplicated tab, or a  *)
(* retry); attempt 3 belongs to user 2 and names user 1's slot 1; attempt  *)
(* 4 of user 1 replaces nothing.                                          *)
(*                                                                         *)
(* Mutations, each expected to break the property it names:               *)
(*   Atomic = FALSE      the replaced viewer is revoked in a later step   *)
(*                       (Cap).                                            *)
(*   SameUser = FALSE    the revocation does not check the user            *)
(*                       (ReplacedBySuccessor).                            *)
(*   NullCounts = FALSE  COUNTED as `slot <> replaces` in SQL, where a     *)
(*                       NULL slot drops out of the count (Cap).           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Max, Atomic, SameUser, NullCounts

Attempts == 1..4
AUser(a) == IF a = 3 THEN 2 ELSE 1
ASlot(a) == 10 + a
AReplaces(a) == CASE a \in {1, 2, 3} -> 1 [] OTHER -> 0
\* Viewers 1, 2 exist at the start (user 1); attempt a creates viewer 100 + a.
VNew(a) == 100 + a
Viewers == {1, 2} \cup {VNew(a) : a \in Attempts}

VARIABLES
  vuser,     \* vuser[v]: its user (0: does not exist)
  vslot,     \* vslot[v]: its slot hash (0: NULL)
  live,      \* live[v]: exists, not revoked, not expired
  revokedBy, \* revokedBy[v]: the attempt whose activation revoked it, 0 otherwise
  att,       \* att[a] \in {"pending", "active", "aborted"}
  approver,  \* the approving device of every attempt is valid
  owed       \* Atomic = FALSE: attempts whose replaced viewers are still to be revoked

vars == <<vuser, vslot, live, revokedBy, att, approver, owed>>

Init ==
  /\ vuser = [v \in Viewers |-> IF v \in {1, 2} THEN 1 ELSE 0]
  /\ vslot = [v \in Viewers |-> IF v = 1 THEN 1 ELSE 0]
  /\ live = [v \in Viewers |-> v \in {1, 2}]
  /\ revokedBy = [v \in Viewers |-> 0]
  /\ att = [a \in Attempts |-> "pending"]
  /\ approver = TRUE
  /\ owed = {}

LiveOf(u) == {v \in Viewers : live[v] /\ vuser[v] = u}

\* COUNTED: the code; with NullCounts = FALSE, SQL's `v.slot_hash <> p.replaces_hash`
\* alone, which is NULL (not true) for a NULL slot, so such a viewer drops out.
Counted(a) ==
  {v \in LiveOf(AUser(a)) :
     IF NullCounts
       THEN AReplaces(a) = 0 \/ vslot[v] = 0 \/ vslot[v] # AReplaces(a)
       ELSE AReplaces(a) = 0 \/ (vslot[v] # 0 /\ vslot[v] # AReplaces(a))}

\* The viewers the activation of a revokes.
Replaced(a) ==
  {v \in Viewers : live[v] /\ AReplaces(a) # 0 /\ vslot[v] = AReplaces(a)
                   /\ (SameUser => vuser[v] = AUser(a)) /\ v # VNew(a)}

\* `new` becomes live, the viewers in S are revoked by attempt a.
Revoke(S, a, new) ==
  /\ live' = [v \in Viewers |-> IF v = new THEN TRUE ELSE IF v \in S THEN FALSE ELSE live[v]]
  /\ revokedBy' = [v \in Viewers |-> IF v \in S THEN a ELSE revokedBy[v]]

Activate(a) ==
  /\ att[a] = "pending" /\ approver
  /\ Cardinality(Counted(a)) < Max
  /\ att' = [att EXCEPT ![a] = "active"]
  /\ vuser' = [vuser EXCEPT ![VNew(a)] = AUser(a)]
  /\ vslot' = [vslot EXCEPT ![VNew(a)] = ASlot(a)]
  /\ IF Atomic
       THEN /\ Revoke(Replaced(a), a, VNew(a))
            /\ UNCHANGED <<approver, owed>>
       ELSE /\ Revoke({}, a, VNew(a))
            /\ owed' = owed \cup {a}
            /\ UNCHANGED approver

\* Atomic = FALSE only: the revocation, in a later transaction.
RevokeLater(a) ==
  /\ a \in owed
  /\ Revoke(Replaced(a), a, 0)
  /\ owed' = owed \ {a}
  /\ UNCHANGED <<vuser, vslot, att, approver>>

\* A viewer expires, or is revoked by the app, an admin, or itself (on unload).
End(v) ==
  /\ live[v]
  /\ live' = [live EXCEPT ![v] = FALSE]
  /\ UNCHANGED <<vuser, vslot, revokedBy, att, approver, owed>>

Abort(a) ==
  /\ att[a] = "pending"
  /\ att' = [att EXCEPT ![a] = "aborted"]
  /\ UNCHANGED <<vuser, vslot, live, revokedBy, approver, owed>>

\* The approving device (all attempts share one here) is revoked: the
\* cascade aborts the unfinished attempts and revokes the viewers it approved.
RevokeApprover ==
  /\ approver
  /\ approver' = FALSE
  /\ att' = [a \in Attempts |-> IF att[a] = "pending" THEN "aborted" ELSE att[a]]
  /\ live' = [v \in Viewers |-> IF v \in {VNew(a) : a \in Attempts} THEN FALSE ELSE live[v]]
  /\ UNCHANGED <<vuser, vslot, revokedBy, owed>>

Next ==
  \/ \E a \in Attempts : Activate(a) \/ RevokeLater(a) \/ Abort(a)
  \/ \E v \in Viewers : End(v)
  \/ RevokeApprover

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* Once a transaction committed, no user has more than Max live viewers.
Cap == \A u \in {1, 2} : Cardinality(LiveOf(u)) <= Max

\* A viewer revoked by a replacement was revoked by the activation of an
\* attempt of the same user that names its slot: the successor exists.
ReplacedBySuccessor ==
  \A v \in Viewers : revokedBy[v] # 0 =>
    /\ att[revokedBy[v]] = "active"
    /\ vuser[VNew(revokedBy[v])] = vuser[v]
    /\ AReplaces(revokedBy[v]) = vslot[v]

\* An attempt is active exactly when its viewer was created.
ActiveIffViewer == \A a \in Attempts : (att[a] = "active") <=> (vuser[VNew(a)] # 0)

\* Reachability: the replacement happens (not vacuous).
Unreached_Replaced == \A v \in Viewers : revokedBy[v] = 0
=============================================================================
