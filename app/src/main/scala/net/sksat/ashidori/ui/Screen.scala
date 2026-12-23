package net.sksat.ashidori.ui

import android.view.View
import ashidori.core.PushedScreen

/** One page of the app. Tab roots and pushed detail pages share this. */
trait Screen:
  def view: View
  /** Title shown in the top app bar (pushed screens). */
  def title: String = ""
  /** Shown in the top app bar in place of the title (pushed screens). */
  def bar: Option[View] = None
  def onShow(): Unit = ()
  /** Not on screen any more: another screen covers it, or it was closed. */
  def onHide(): Unit = ()
  /** Closed for good (a pushed screen left with back), or the activity ends. */
  def onDestroy(): Unit = ()
  /** Working on something the user must not leave (back is ignored meanwhile). */
  def holdsBack: Boolean = false
  /** What opens this screen again, as it is now, in a recreated activity
    * (None: it is not opened again).
    */
  def saved: Option[PushedScreen] = None
