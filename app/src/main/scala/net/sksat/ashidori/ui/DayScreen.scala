package net.sksat.ashidori.ui

import android.view.{GestureDetector, Gravity, MotionEvent, View, ViewGroup}
import android.widget.LinearLayout
import androidx.coordinatorlayout.widget.CoordinatorLayout
import com.google.android.material.bottomsheet.BottomSheetBehavior
import java.time.LocalDate
import net.sksat.ashidori.*
import ashidori.core.*
import Ui.*

/** 「1日の記録」: one day on a map with a bottom sheet over it, like Google
  * Maps. It is pushed over the screen it was opened from, and back returns
  * there.
  *
  * The top bar has the date (「‹ 11月17日（月） ▾ ›」: the arrows move a day,
  * the date opens a calendar). The sheet has three heights: lowered, one
  * line of totals per mode and one whole row of the list; half and full,
  * the day's stays and trips on a rail ([[DayRows]]), the map kept above.
  * Tapping an item draws it thicker on the map and fits the camera to it.
  *
  * `from`: the day it opens at; one of a recreated activity also has its
  * sheet's height, selected item and camera.
  */
final class DayScreen(act: MainActivity, from: PushedScreen.Day) extends Screen:
  private given Ctx = act
  override def title: String = "1日の記録"
  private var date = from.date
  def shows(d: LocalDate): Boolean = date == d

  // The map tab's surface: an online map chosen on one is shown on the other.
  private val map = TrackMap(act, MapStyle.SurfaceMap, controlsOnTop = true)
  private val track = DayTrack(act, map, () => edited())
  private lazy val rows = DayRows(act, _ => edited(), it => { view.post(() => showOnMap(it)); venueCard.refresh() })

  private val header = DayParts.DateHeader(act, shift, () => DayParts.pickDay(act, date, go))
  override val bar: Option[View] = Some(header)
  private val summary = DayParts.SummaryRow(act)
  private val order = DayParts.OrderButton(act, () => reorder())
  /** The totals scroll sideways beside the order of the list. */
  private val summaryRow =
    summary.setLayoutParams(LinearLayout.LayoutParams(0, dp(40), 1f))
    order.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)))
    hbox(summary, order)
  private val list = vbox()
  // Fully raised, the sheet's end lies below the screen by its offset.
  private val end = spacer(DayScreen.TopStripDp + 24)
  private val scroller =
    val s = androidx.core.widget.NestedScrollView(act)
    s.addView(vbox(list, end))
    s.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    // A sideways fling on the list moves a day.
    val detector = GestureDetector(act, new GestureDetector.SimpleOnGestureListener:
      override def onFling(e1: MotionEvent, e2: MotionEvent, vx: Float, vy: Float): Boolean =
        if DayParts.sideways(e1, e2, vx, vy) then { shift(if vx < 0 then 1 else -1); true }
        else false)
    s.setOnTouchListener((_, e) => { detector.onTouchEvent(e); false })
    s

  private val behavior = BottomSheetBehavior[LinearLayout]()
  private val handle = DayParts.dragHandle(act, Some(() => behavior))
  private val sheet =
    val v = vbox(handle, summaryRow, scroller)
    v.setBackground(MapSheet.background)
    v.setElevation(dp(6).toFloat)
    v

  private lazy val venueCard: VenueCard = VenueCard(act,
    () => VenueCard.Context(selectedStay, track.stays, date == DayTrack.today),
    onClose = () => { map.pickVenue(None); map.overlaysChanged() },
    onChanged = () => edited(),
    openDay = d => if shows(d) then venueCard.hide() else act.openDay(d))
  map.onVenue = {
    case Some(p) => venueCard.show(p)
    case None    => venueCard.hide()
  }

  private val coord =
    val c = CoordinatorLayout(act)
    val fill = ViewGroup.LayoutParams.MATCH_PARENT
    c.addView(map.view, CoordinatorLayout.LayoutParams(fill, fill))
    val slp = CoordinatorLayout.LayoutParams(fill, fill)
    slp.setBehavior(behavior)
    c.addView(sheet, slp)
    // A venue picked on the map: its sheet over the day's sheet.
    val vlp = CoordinatorLayout.LayoutParams(fill, ViewGroup.LayoutParams.WRAP_CONTENT)
    vlp.gravity = Gravity.BOTTOM
    c.addView(venueCard.view, vlp)
    behavior.setHideable(false)
    behavior.setFitToContents(false)
    behavior.setHalfExpandedRatio(0.5f)
    // Fully raised, a strip of the map stays above.
    behavior.setExpandedOffset(dp(DayScreen.TopStripDp))
    behavior.setPeekHeight(dp(48 + 40 + 64))
    behavior.setState(MapSheet.state(from.sheet))
    // Fit the route into the part of the map the sheet does not cover.
    def covered(): Unit =
      map.bottomInset = math.max(0, c.getHeight - sheet.getTop)
      map.overlaysChanged()
    c.addOnLayoutChangeListener((_, _, _, _, _, _, _, _, _) => covered())
    sheet.addOnLayoutChangeListener((_, _, _, _, _, _, _, _, _) => settleLowered())
    scroller.setOnScrollChangeListener((_: androidx.core.widget.NestedScrollView, _, _, _, _) => settleLowered())
    c.addOnLayoutChangeListener((_, _, _, _, _, _, _, _, _) => roomBelow(behavior.getState))
    behavior.addBottomSheetCallback(new BottomSheetBehavior.BottomSheetCallback:
      override def onStateChanged(v: View, state: Int): Unit =
        covered()
        roomBelow(state)
        settleLowered()
      // The sheet moved: what of the map is covered changed.
      override def onSlide(v: View, offset: Float): Unit = map.overlaysChanged()
    )
    c

  val view: View =
    val f = frame(coord)
    f.setBackgroundColor(color(attr.surface))
    // Above the system's navigation bar, so that a lowered sheet's row is not under it.
    f.setOnApplyWindowInsetsListener { (v, insets) =>
      v.setPadding(0, 0, 0, insets.getInsets(android.view.WindowInsets.Type.systemBars()).bottom)
      insets
    }
    f.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener:
      override def onViewAttachedToWindow(v: View): Unit = v.requestApplyInsets()
      override def onViewDetachedFromWindow(v: View): Unit = ())
    androidx.core.view.ViewCompat.setAccessibilityPaneTitle(f, title)
    f

  /** Half raised, the lower part of the list lies below the screen: as much
    * room after it, so that its last items can be scrolled into sight too.
    */
  private def roomBelow(state: Int): Unit =
    import BottomSheetBehavior.{STATE_COLLAPSED, STATE_EXPANDED, STATE_HALF_EXPANDED}
    if state == STATE_HALF_EXPANDED || state == STATE_EXPANDED || state == STATE_COLLAPSED then
      val below = if state == STATE_HALF_EXPANDED then math.max(0, coord.getHeight / 2 - behavior.getExpandedOffset) else 0
      val h = dp(DayScreen.TopStripDp + 24) + below
      val lp = end.getLayoutParams
      if lp.height != h then
        lp.height = h
        end.post(() => end.requestLayout())

  /** Lowered, the sheet shows the totals and one whole row: the list at the
    * top of that row, and the sheet as high as it ([[LoweredSheet]]).
    */
  private def settleLowered(): Unit =
    val lowered = behavior.getState == BottomSheetBehavior.STATE_COLLAPSED
    if handle.getHeight > 0 && list.getChildCount > 0 && list.getHeight > 0 then
      val views = (0 until list.getChildCount).map(list.getChildAt)
      val maxScroll = math.max(0, scroller.getChildAt(0).getHeight - scroller.getHeight)
      val selected = rows.selection.flatMap(rows.viewOf).map(list.indexOfChild).filter(_ >= 0)
      for s <- LoweredSheet.of(views.map(v => (v.getTop, v.getHeight)), scroller.getScrollY, maxScroll, selected) do
        val peek = handle.getHeight + summaryRow.getHeight + views(s.row).getHeight
        val half = coord.getHeight / 2
        if peek < half then
          if peek != behavior.getPeekHeight then sheet.post(() => behavior.setPeekHeight(peek))
          if lowered && s.scroll != scroller.getScrollY then scroller.post(() => scroller.scrollTo(0, s.scroll))
        // A row taller than that (the modes to pick from): half.
        else if lowered then sheet.post(() => behavior.setState(BottomSheetBehavior.STATE_HALF_EXPANDED))

  /** The selected item of the day, on the map: its line thicker, or a ring at
    * the stay, with the camera fitted to it. A sheet raised to full height
    * comes down to half so the map shows it.
    */
  private def showOnMap(item: Option[DayItem]): Unit = item match
    case None => map.clearHighlight()
    case Some(it) =>
      if behavior.getState == BottomSheetBehavior.STATE_EXPANDED then
        behavior.setState(BottomSheetBehavior.STATE_HALF_EXPANDED)
        map.bottomInset = (coord.getHeight * 0.5).toInt
        roomBelow(BottomSheetBehavior.STATE_HALF_EXPANDED)
        // Keep the tapped item (and its actions) in the lowered sheet's sight.
        rows.viewOf(it.key).foreach(v => scroller.postDelayed(() => scroller.smoothScrollTo(0, math.max(0, v.getTop - dp(8))), 300))
      highlight(it, fit = true)

  private def highlight(it: DayItem, fit: Boolean): Unit = it match
    case DayItem.Stay(v) => map.highlightPlace(v.latLng, fit)
    case other           => other.path.filter(_.points.size >= 2).foreach(map.highlight(_, fit))

  /** The selected item of the day shown, if a stay. */
  private def selectedStay: Option[Visit] =
    for tl <- track.shown; k <- rows.selection; v <- DayItem.of(tl).find(_.key == k).collect { case DayItem.Stay(v) => v } yield v

  /** The day the camera was fitted to: moved only for another day, not on live refreshes. */
  private var fitted: Option[LocalDate] = None

  // Recreated: the camera where it was, that day not fitted again; its item
  // is drawn again once the day has loaded (render).
  for c <- from.camera do
    fitted = Some(date)
    map.moveTo(LatLng(c.lat, c.lon), c.zoom)
  from.selected.foreach(rows.restoreSelection)

  override def saved: Option[PushedScreen] =
    Some(PushedScreen.Day(date, MapSheet.height(behavior), rows.selection,
      map.camera.filter(_ => fitted.contains(date)).map((p, z) => MapCamera(p.lat, p.lon, z))))

  private var destroyed = false

  override def onShow(): Unit =
    map.onScreen()
    venueCard.resume()
    load()
    track.follow(() => load())

  override def onHide(): Unit =
    track.unfollow()
    venueCard.suspend()
    map.offScreen()

  override def onDestroy(): Unit =
    destroyed = true
    venueCard.destroy()
    map.onDestroy()

  /** Something of the day was changed, here or (取り消し) after leaving. */
  private def edited(): Unit = if act.showing(this) then load() else act.recordEdited()

  private def shift(n: Int): Unit = DayNav.move(date, n, DayTrack.today).foreach(go)

  /** Another day: its own totals and list from the top, nothing selected. */
  private def go(d: LocalDate): Unit =
    if d != date then
      date = d
      venueCard.hide()
      rows.clearSelection()
      toReveal = None
      map.clearHighlight()
      summary.clear()
      scroller.scrollTo(0, 0)
    load()

  private def load(): Unit =
    val d = date
    header.show(d, DayTrack.today)
    AshidoriApp.io.execute { () =>
      val tl = TimelineRepo.day(d)
      act.runOnUiThread(() => if date == d && !destroyed then render(tl))
    }

  private def render(tl: DayTimeline): Unit =
    val fit = !fitted.contains(tl.date)
    fitted = Some(tl.date)
    summary.show(tl.summary)
    // The selection survives a refresh (today, after an edit) while its item is there.
    val selected = rows.selection.flatMap(k => DayItem.of(tl).find(_.key == k))
    val items = track.show(tl, fit && selected.isEmpty)
    selected match
      // The camera stays, only the highlight is drawn again; a day opened
      // with an item selected goes to that item.
      case Some(it) => highlight(it, fit)
      case None     => rows.clearSelection()

    if fit then toReveal = selected.map(_.key)
    fillList(tl)
    // The stays and the selection may have changed.
    venueCard.refresh()

  private def fillList(tl: DayTimeline): Unit =
    list.removeAllViews()
    val views = rows.rows(tl, Settings.rowOrder)
    order.refresh()
    // An order needs something to order.
    order.setVisibility(if views.sizeIs > 1 then View.VISIBLE else View.GONE)
    if views.isEmpty then list.addView(DayParts.emptyDay(act, tl.date))
    else views.foreach(list.addView)

  /** The order was switched: the selected item stays in sight, else from the top. */
  private def reorder(): Unit =
    for tl <- track.shown if tl.date == date do
      toReveal = rows.selection
      fillList(tl)
      if toReveal.isEmpty then scroller.scrollTo(0, 0)

  /** An item to scroll the list to once it is laid out, with the room below
    * it ([[roomBelow]]); kept if the list is filled again before that.
    */
  private var toReveal: Option[String] = None
  scroller.getChildAt(0).addOnLayoutChangeListener((_, _, _, _, _, _, _, _, _) =>
    if toReveal.isDefined then scroller.post { () =>
      for v <- toReveal.flatMap(rows.viewOf) if v.getHeight > 0 && end.getHeight == end.getLayoutParams.height do
        toReveal = None
        scroller.scrollTo(0, math.max(0, v.getTop - dp(8)))
    })

object DayScreen:
  /** Of the map, above the fully raised sheet (dp). */
  private val TopStripDp = 72
