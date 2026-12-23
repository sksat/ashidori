package net.sksat.ashidori.ui

import android.content.Context
import android.graphics.{Canvas, Paint, Path, RectF}
import android.graphics.drawable.GradientDrawable
import android.view.{Gravity, View, ViewGroup}
import android.widget.LinearLayout
import java.time.{DayOfWeek, LocalDate}
import java.time.format.DateTimeFormatter
import com.google.android.material.button.{MaterialButton, MaterialButtonToggleGroup}
import java.util.Locale
import net.sksat.ashidori.*
import ashidori.core.*
import Ui.*

/** The day's route drawn without a map: legs in transport mode colors and
  * stays as dots, fitted to the view. Cheap enough for every card in a feed
  * and works offline. With [[grid]] it is drawn on a faint square grid:
  * the picture stands for a map that is missing, not one still loading.
  */
final class RouteSketchView(c: Context, legs: Seq[(Seq[LatLng], Int)], stays: Seq[LatLng],
                            gaps: Seq[(LatLng, LatLng)] = Nil) extends View(c):
  private var gridOn = false
  def grid: Boolean = gridOn
  def grid_=(on: Boolean): Unit =
    if on != gridOn then
      gridOn = on
      invalidate()
  private val gridPaint = MapGrid.paint(c)
  private given Context = c
  private val line = Paint(Paint.ANTI_ALIAS_FLAG)
  line.setStyle(Paint.Style.STROKE)
  line.setStrokeWidth(Ui.dp(3).toFloat)
  line.setStrokeCap(Paint.Cap.ROUND)
  line.setStrokeJoin(Paint.Join.ROUND)
  private val dot = Paint(Paint.ANTI_ALIAS_FLAG)
  /** 記録なし: grey dots between where the record stopped and resumed. */
  private val gapLine = Paint(Paint.ANTI_ALIAS_FLAG)
  gapLine.setStyle(Paint.Style.STROKE)
  gapLine.setStrokeWidth(Ui.dp(3).toFloat)
  gapLine.setStrokeCap(Paint.Cap.ROUND)
  gapLine.setColor(android.graphics.Color.parseColor(Palette.Unrecorded))
  gapLine.setPathEffect(android.graphics.DashPathEffect(Array(0.1f, Ui.dp(7).toFloat), 0))
  private val bg = Paint(Paint.ANTI_ALIAS_FLAG)
  bg.setColor(Ui.color(Ui.attr.surfaceContainerHigh))

  override def onDraw(canvas: Canvas): Unit =
    val w = getWidth.toFloat
    val h = getHeight.toFloat
    val r = Ui.dp(12).toFloat
    canvas.drawRoundRect(RectF(0, 0, w, h), r, r, bg)
    if gridOn then MapGrid.draw(canvas, w, h, gridPaint)
    val pts = legs.flatMap(_._1) ++ stays ++ gaps.flatMap((a, b) => Seq(a, b))
    if pts.isEmpty then return
    // Equirectangular projection around the day's mean latitude.
    val k = math.cos(math.toRadians(pts.map(_.lat).sum / pts.size))
    val xs = pts.map(_.lon * k)
    val ys = pts.map(_.lat)
    val (x0, x1, y0, y1) = (xs.min, xs.max, ys.min, ys.max)
    val pad = Ui.dp(14).toFloat
    // At least ~300 m across so a day at home is not blown up to noise.
    val span = math.max(math.max(x1 - x0, y1 - y0), 0.003)
    val scale = math.min((w - 2 * pad) / span, (h - 2 * pad) / span).toFloat
    val cx = (x0 + x1) / 2
    val cy = (y0 + y1) / 2
    def px(p: LatLng) = (w / 2 + ((p.lon * k - cx) * scale).toFloat, h / 2 - ((p.lat - cy) * scale).toFloat)
    for (ps, col) <- legs if ps.size >= 2 do
      val path = Path()
      val (sx, sy) = px(ps.head)
      path.moveTo(sx, sy)
      ps.tail.foreach { p =>
        val (x, y) = px(p)
        path.lineTo(x, y)
      }
      line.setColor(col)
      canvas.drawPath(path, line)
    for (a, b) <- gaps do
      val (ax, ay) = px(a)
      val (bx, by) = px(b)
      canvas.drawLine(ax, ay, bx, by, gapLine)
    for s <- stays do
      val (x, y) = px(s)
      dot.setColor(Ui.color(Ui.attr.primary))
      canvas.drawCircle(x, y, Ui.dp(5).toFloat, dot)
      dot.setColor(Ui.color(Ui.attr.surface))
      canvas.drawCircle(x, y, Ui.dp(2).toFloat, dot)

/** タイムライン: the newest day, week or month first, scrolling back without
  * end, to find a record. 日 has each day's stays and trips on a rail under a
  * date heading; 週 and 月 show one card per period. Tapping opens the day
  * (「1日の記録」, with the tapped item selected) or the period; nothing is
  * edited here.
  */
final class FeedScreen(act: MainActivity, saved: android.os.Bundle = null) extends Screen:
  private given Ctx = act
  private val dayFmt = DateTimeFormatter.ofPattern("M月d日 (E)", Locale.JAPANESE)
  private val shortFmt = DateTimeFormatter.ofPattern("M/d", Locale.JAPANESE)
  private val timeFmt = DateTimeFormatter.ofPattern("H:mm")

  private val prefs = act.getSharedPreferences("ui", android.content.Context.MODE_PRIVATE)
  private var unit: Span =
    Span.values.find(_.toString == prefs.getString("feedUnit", "Day")).filter(_ != Span.Year).getOrElse(Span.Day)

  // 日 / 週 / 月 switch, pinned above the feed.
  private val toggle = MaterialButtonToggleGroup(act)
  toggle.setSingleSelection(true)
  toggle.setSelectionRequired(true)
  private val unitButtons = Seq(Span.Day, Span.Week, Span.Month).map { sp =>
    val b = MaterialButton(act, null, com.google.android.material.R.attr.materialButtonOutlinedStyle)
    b.setId(View.generateViewId())
    b.setText(sp.label)
    b.setLayoutParams(weighted())
    // Room for what is beside it.
    b.setMinWidth(0)
    b.setMinimumWidth(0)
    b.setPadding(dp(4), b.getPaddingTop, dp(4), b.getPaddingBottom)
    toggle.addView(b)
    sp -> b
  }.toMap
  toggle.check(unitButtons(unit).getId)
  toggle.addOnButtonCheckedListener { (_, id, checked) =>
    if checked then
      unitButtons.find(_._2.getId == id).foreach { (sp, _) =>
        if sp != unit then
          unit = sp
          prefs.edit().putString("feedUnit", sp.toString).apply()
          restoreTarget = None
          reload()
      }
  }

  private val items = vbox()
  private val footer = padded(caption("読み込み中…"), 16, 16)
  private val scroller =
    val s = androidx.core.widget.NestedScrollView(act)
    s.addView(vbox(items, footer, spacer(24)))
    s.setOnScrollChangeListener((v: androidx.core.widget.NestedScrollView, _, y, _, _) =>
      if y + v.getHeight > items.getHeight - dp(1200) then loadMore()
    )
    s.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    // The user scrolling first ends a pending restore.
    s.setOnTouchListener((_, e) => { if e.getActionMasked == android.view.MotionEvent.ACTION_DOWN then restoreTarget = None; false })
    s
  /** 古い順 / 新しい順 within each day; a week or a month has no such list. */
  private val order = DayParts.OrderButton(act, () => reorder())
  order.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
  private def showOrder(): Unit =
    order.refresh()
    order.setVisibility(if unit == Span.Day then View.VISIBLE else View.INVISIBLE)

  lazy val view: View =
    val buttons = hbox(order,
      iconButton(R.drawable.ic_calendar, "日付を選択")(DayParts.pickDay(act, LocalDate.now(AshidoriApp.zone), act.openDay(_))),
      iconButton(R.drawable.ic_search, "記録を探す")(act.openSearch()))
    buttons.setGravity(Gravity.CENTER_VERTICAL | Gravity.END)
    // One line; two where large text leaves the switch too little of it.
    val cfg = act.getResources.getConfiguration
    val top =
      if cfg.screenWidthDp / cfg.fontScale >= 300 then
        toggle.setLayoutParams(weighted())
        hbox(toggle, buttons)
      else vbox(toggle, buttons)
    top.setPadding(dp(16), dp(8), dp(8), dp(8))
    vbox(top, scroller)

  /** Start of the next period to load (going back in time). */
  private var cursor: LocalDate = LocalDate.MIN
  private var oldest: Option[LocalDate] = None
  private var loading = false
  private var done = false
  /** Bumped on reload so late batches from a previous load are dropped. */
  private var generation = 0
  private var loadedAt = 0L
  /** Consecutive empty days not yet shown, newest first (日). */
  private var emptyRun = Vector.empty[LocalDate]
  /** Each shown day's views, so an edit redraws only that day. */
  private val dayBoxes = scala.collection.mutable.Map.empty[LocalDate, LinearLayout]
  /** Each shown period card (週 / 月) by its first day, so one can be redrawn in place. */
  private val periodBoxes = scala.collection.mutable.Map.empty[LocalDate, View]
  /** What each shown day or period card was drawn from ([[look]]). */
  private val looks = scala.collection.mutable.Map.empty[LocalDate, Any]
  /** The record's [[TimelineRepo.revision]] the whole feed was drawn from. */
  private var drawnRevision = TimelineRepo.revision
  private lazy val rows = DayRows(act, _ => (), open = Some((tl, it) => act.openDay(tl.date, it.key)))
  /** Each shown day's rows, all in [[drawnOrder]]. */
  private val rails = scala.collection.mutable.Map.empty[LocalDate, LinearLayout]
  private var drawnOrder = Settings.rowOrder

  /** The day the feed was loaded on: "今日" and "昨日" depend on it. */
  private var loadedOn: Option[LocalDate] = None

  // Recreated after the process was killed: where it was scrolled to. The
  // position is applied only once the content has loaded down to it
  // ([[continueRestore]]).
  private var restoreTarget: Option[Int] = None
  for b <- Option(saved) do
    restoreTarget = Some(b.getInt(FeedScreen.KeyScroll, 0)).filter(_ > 0)

  /** The scroll position, for a recreated activity. */
  def saveState(out: android.os.Bundle): Unit =
    val y = restoreTarget.getOrElse(scroller.getScrollY)
    if y > 0 then out.putInt(FeedScreen.KeyScroll, y)

  /** After a batch, once it is laid out: if the whole scroll content (days,
    * footer and padding) now reaches the saved position, scroll there; else
    * load on. If the history ends first, stay at the top rather than put the
    * position on other content.
    */
  private def continueRestore(): Unit =
    for y <- restoreTarget do
      val obs = scroller.getViewTreeObserver
      lazy val once: android.view.ViewTreeObserver.OnGlobalLayoutListener = () =>
        scroller.getViewTreeObserver.removeOnGlobalLayoutListener(once)
        if restoreTarget.contains(y) then
          val range = scroller.getChildAt(0).getHeight - (scroller.getHeight - scroller.getPaddingTop - scroller.getPaddingBottom)
          if range >= y then
            restoreTarget = None
            scroller.scrollTo(0, y)
          else if done then restoreTarget = None
          else loadMore()
      obs.addOnGlobalLayoutListener(once)
      scroller.requestLayout()

  override def onShow(): Unit =
    // Day maps start again (held while the feed was away).
    DayMap.release()
    val today = LocalDate.now(AshidoriApp.zone)
    // Coming back keeps where the user was (scroll, 日 / 週 / 月). Only a
    // new day starts over.
    // The first load keeps a position restored after the app was recreated.
    if loadedOn.isEmpty then reload()
    else if !loadedOn.contains(today) then
      restoreTarget = None
      reload()
    // After a while, today's records grew: redraw just today, or the
    // current week / month card, in place (the scroll position stays).
    else if System.currentTimeMillis() - loadedAt > 60_000 then
      loadedAt = System.currentTimeMillis()
      if unit == Span.Day then { if dayBoxes.contains(today) then refreshDay(today) }
      else refreshPeriod(unit.range(today)._1)
    // The order may have been switched on 「1日の記録」.
    order.refresh()
    reorder()
    // Something was edited on another screen (「1日の記録」 opened from here).
    if drawnRevision != TimelineRepo.revision then catchUp()

  /** Leaving (before its views detach): no day map starts until it is shown again. */
  override def onHide(): Unit = DayMap.hold()

  def reload(): Unit =
    // Content starts over: never the generic restore of an older position
    // (a recreated feed restores its own, see continueRestore).
    act.forgetScroll(this)
    generation += 1
    // Before the cards leave: none of them starts a day map while they detach one by one.
    DayMap.hold()
    items.removeAllViews()
    footer.setText("読み込み中…")
    emptyRun = Vector.empty
    done = false
    loading = false
    dayBoxes.clear()
    rails.clear()
    drawnOrder = Settings.rowOrder
    showOrder()
    looks.clear()
    drawnRevision = TimelineRepo.revision
    periodBoxes.clear()
    if act.showing(this) then DayMap.release()
    cursor = unit.range(LocalDate.now(AshidoriApp.zone))._1
    loadedAt = System.currentTimeMillis()
    loadedOn = Some(LocalDate.now(AshidoriApp.zone))
    scroller.scrollTo(0, 0)
    val gen = generation
    AshidoriApp.io.execute { () =>
      val first = AshidoriApp.db.firstDataDate()
      act.runOnUiThread { () =>
        if gen == generation then
          oldest = first
          loadMore()
      }
    }

  private def loadMore(): Unit =
    if loading || done then return
    loading = true
    val gen = generation
    val today = LocalDate.now(AshidoriApp.zone)
    // A batch: a week of days, or a few weeks / months.
    val starts = unit match
      case Span.Day   => Seq(cursor)
      case Span.Week  => (0 until 4).map(i => cursor.minusWeeks(i))
      case _          => (0 until 2).map(i => cursor.minusMonths(i))
    cursor = if unit == Span.Day then cursor.minusDays(7) else unit.shift(starts.last, -1)
    val sp = unit
    AshidoriApp.io.execute { () =>
      val periods = starts.map { a =>
        val (from, to0) = (if sp == Span.Day then (a.minusDays(6), a) else sp.range(a))
        val to = if to0.isAfter(today) then today else to0
        a -> Iterator.iterate(to)(_.minusDays(1)).takeWhile(!_.isBefore(from)).map(TimelineRepo.day).toVector
      }
      act.runOnUiThread { () =>
        if gen == generation then
          loading = false
          if sp == Span.Day then periods.foreach((_, tls) => appendDays(tls, today))
          else periods.foreach { (a, tls) =>
            val card = periodCard(sp, a, tls, today)
            periodBoxes(a) = card
            looks(a) = tls.map(look)
            items.addView(card)
          }
          val reachedEnd = oldest.forall(o => cursor.isBefore(unit.range(o)._1))
          if reachedEnd then
            flushEmpty()
            done = true
            footer.setText(if oldest.isEmpty then "まだ記録がありません" else "これより前の記録はありません")
          // Fill the screen even when the first batch is short.
          else scroller.post(() => if items.getHeight < scroller.getHeight + dp(1200) then loadMore())
          continueRestore()
      }
    }

  // --- 日: one continuous rail ------------------------------------------------------

  private def appendDays(tls: Seq[DayTimeline], today: LocalDate): Unit =
    for tl <- tls do
      if tl.segments.isEmpty && tl.checkIns.isEmpty && tl.date != today then emptyRun :+= tl.date
      else
        flushEmpty()
        val box = vbox()
        dayBoxes(tl.date) = box
        fillDay(box, tl, today, first = items.getChildCount == 0)
        items.addView(box)

  private def fillDay(box: LinearLayout, tl: DayTimeline, today: LocalDate, first: Boolean): Unit =
    box.removeAllViews()
    looks(tl.date) = look(tl)
    if !first then box.addView(divider())
    box.addView(dayHeading(tl, today))
    DayMap.view(act, tl).foreach { m =>
      m.setOnClickListener(_ => act.openDay(tl.date))
      m.setContentDescription("この日の地図。タップで1日の記録を開く")
      box.addView(m)
    }
    val rs = rows.rows(tl, drawnOrder)
    val rail = vbox(rs*)
    rails(tl.date) = rail
    box.addView(rail)
    if rs.isEmpty then
      // Today tells the recorder's state; a past day only that nothing was recorded.
      box.addView(padded(caption(
        if tl.date != today then "記録なし" else if LoggerState.running then "記録中・データなし" else "記録停止中"), 52, 8))

  /** The shown days in the order chosen now, in place: a day is as high as
    * before, so the scroll position stays.
    */
  private def reorder(): Unit =
    if drawnOrder != Settings.rowOrder then
      drawnOrder = Settings.rowOrder
      rails.values.foreach(rows.reverse)

  /** Redraws the shown card of the period starting `a` (週 / 月) in place. */
  private def refreshPeriod(a: LocalDate): Unit =
    if periodBoxes.contains(a) then
      val gen = generation
      val sp = unit
      AshidoriApp.io.execute { () =>
        val today = LocalDate.now(AshidoriApp.zone)
        val (from, to0) = sp.range(a)
        val to = if to0.isAfter(today) then today else to0
        val tls = Iterator.iterate(to)(_.minusDays(1)).takeWhile(!_.isBefore(from)).map(TimelineRepo.day).toVector
        act.runOnUiThread { () =>
          if gen == generation then
            for old <- periodBoxes.get(a); i = items.indexOfChild(old) if i >= 0 do
              val card = periodCard(sp, a, tls, today)
              items.removeViewAt(i)
              items.addView(card, i)
              periodBoxes(a) = card
              looks(a) = tls.map(look)
        }
      }

  /** What a day's rows and totals say, to tell whether an edit changed it. */
  private def look(tl: DayTimeline): Any =
    val rows = tl.segments.map {
      case v: Visit => (v.start, v.end, v.placeId.flatMap(id => tl.places.get(id).map(p => (p.displayName, p.kind, p.area, tl.suggestions.get(id)))))
      case t: Trip => t.legs.map(l => (l.start, l.end, l.mode, l.corrected, l.steps))
      case u: Unrecorded => (u.start, u.end)
    }
    (tl.summary, rows, tl.checkIns.map(c => (c.id, c.time, c.venueName)))

  /** Reads the shown days (or periods) again, those in sight first, and
    * redraws in place the ones an edit changed; the scroll position stays.
    * Ends when the feed is left (the next show starts over).
    */
  private def catchUp(): Unit =
    val gen = generation
    val revision = TimelineRepo.revision
    val sp = unit
    def live = gen == generation && revision == TimelineRepo.revision && act.showing(this)
    val boxes: collection.Map[LocalDate, View] = if sp == Span.Day then dayBoxes else periodBoxes
    val y = scroller.getScrollY
    def next(rest: List[LocalDate]): Unit = rest match
      case Nil => drawnRevision = revision
      case a :: more =>
        AshidoriApp.io.execute { () =>
          val today = LocalDate.now(AshidoriApp.zone)
          val to = Seq(sp.range(a)._2, today).min
          val tls = Iterator.iterate(to)(_.minusDays(1)).takeWhile(!_.isBefore(a)).map(TimelineRepo.day).toVector
          act.runOnUiThread { () =>
            if live then
              if sp == Span.Day then { if !tls.headOption.map(look).exists(looks.get(a).contains) then refreshDay(a) }
              else if !looks.get(a).contains(tls.map(look)) then refreshPeriod(a)
              next(more)
          }
        }
    next(boxes.toList.sortBy((_, v) => math.max(v.getTop - y, y - v.getBottom)).map(_._1))

  /** Rebuilds just that day. */
  private def refreshDay(d: LocalDate): Unit =
    val gen = generation
    AshidoriApp.io.execute { () =>
      val tl = TimelineRepo.day(d)
      act.runOnUiThread { () =>
        if gen == generation then
          dayBoxes.get(d).foreach(box => fillDay(box, tl, LocalDate.now(AshidoriApp.zone), first = items.indexOfChild(box) == 0))
      }
    }

  /** A run of days without records, as one quiet line. */
  private def flushEmpty(): Unit =
    if emptyRun.nonEmpty then
      val (newest, oldestDay) = (emptyRun.head, emptyRun.last)
      val label =
        if newest == oldestDay then s"${newest.format(dayFmt)}　記録なし"
        else s"${oldestDay.format(shortFmt)}〜${newest.format(shortFmt)}　記録なし"
      items.addView(padded(caption(label), 24, 10))
      emptyRun = Vector.empty

  private def dayHeading(tl: DayTimeline, today: LocalDate): View =
    val d = tl.date
    val title = oneLine(text(
      (if d == today then "今日　" else if d == today.minusDays(1) then "昨日　" else "") + d.format(dayFmt), 16f, bold = true))
    title.setLayoutParams(weighted())
    val s = tl.summary
    val stats = tabular(caption(Seq(
      if s.steps > 0 then f"${s.steps}%,d歩" else "",
      if s.totalDistanceM > 0 then fmtDistance(s.totalDistanceM) else ""
    ).filter(_.nonEmpty).mkString("・")))
    val row = hbox(title, stats)
    row.setPadding(dp(16), dp(18), dp(16), dp(6))
    row.setMinimumHeight(dp(48))
    row.setBackgroundResource(android.R.drawable.list_selector_background)
    // The heading opens the day.
    row.setContentDescription(s"${d.format(dayFmt)}。タップで1日の記録を開く")
    row.setOnClickListener(_ => act.openDay(d))
    row

  private def divider(): View =
    val v = View(act)
    v.setBackgroundColor(color(attr.outlineVariant))
    val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
    lp.setMargins(dp(16), dp(8), dp(16), 0)
    v.setLayoutParams(lp)
    v

  // --- 週 / 月: one card per period --------------------------------------------------

  private def modeLine(byMode: Map[TransportMode, Double]): String =
    byMode.toSeq.filter((m, d) => m != TransportMode.Still && d >= 50).sortBy(-_._2)
      // No line break inside one item ("🚶 2.1 km").
      .map((m, d) => s"${m.emoji} ${fmtDistance(d)}".replace(' ', ' ')).mkString("　")

  /** Mode shares of distance as one stacked bar. */
  private def modeBar(byMode: Map[TransportMode, Double]): View =
    val bar = LinearLayout(act)
    val total = byMode.values.sum
    for (m, d) <- byMode.toSeq.filter(_._1 != TransportMode.Still).sortBy(-_._2) if total > 0 do
      val v = View(act)
      v.setBackgroundColor(android.graphics.Color.parseColor(m.color))
      v.setLayoutParams(LinearLayout.LayoutParams(0, dp(8), (d / total).toFloat))
      bar.addView(v)
    bar.setClipToOutline(true)
    val bg = GradientDrawable()
    bg.setCornerRadius(dp(4).toFloat)
    bar.setBackground(bg)
    val lp = matchWrap
    lp.setMargins(0, dp(8), 0, dp(6))
    bar.setLayoutParams(lp)
    bar

  private def periodCard(sp: Span, start: LocalDate, tls: Vector[DayTimeline], today: LocalDate): View =
    val (a, b) = sp.range(start)
    val current = !today.isBefore(a) && !today.isAfter(b)
    val label = sp match
      case Span.Week => (if current then "今週　" else "") + s"${a.format(shortFmt)}〜${b.format(shortFmt)}"
      case _         => (if current then "今月　" else "") + s"${a.getYear}年${a.getMonthValue}月"
    val box = vbox(text(label, 16f, bold = true))
    val active = tls.count(_.segments.nonEmpty)
    if active == 0 then box.addView(caption("記録なし"))
    else
      val trips = tls.flatMap(_.segments.collect { case t: Trip => t })
      val visits = tls.flatMap(_.segments.collect { case v: Visit => v })
      val tolerance = if sp == Span.Week then 40.0 else 150.0
      val legs = trips.flatMap(t => t.legs.filter(_.mode != TransportMode.Still).map { l =>
        (Geo.simplify(t.path.filter(f => f.time >= l.start && f.time <= l.end), tolerance).map(_.latLng),
          android.graphics.Color.parseColor(l.mode.color))
      })
      // A real map like the days; the plain sketch stays when offline.
      DayMap.view(act, tls, s"${sp}-$a", heightDp = 190, toleranceM = tolerance, insetDp = 56, marginDp = 0) match
        case Some(m) => box.addView(m)
        case None =>
          val sketch = RouteSketchView(act, legs, visits.map(_.latLng).distinct.take(200))
          val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(170))
          lp.setMargins(0, dp(10), 0, dp(8))
          sketch.setLayoutParams(lp)
          box.addView(sketch)
      val byMode = tls.flatMap(_.summary.distanceByMode).groupMapReduce(_._1)(_._2)(_ + _)
      val steps = tls.map(_.summary.steps).sum
      val places = visits.flatMap(_.placeId).distinct.size
      box.addView(tabular(text(f"${fmtDistance(byMode.values.sum)}・$steps%,d歩・${places}か所・記録日数 ${active}日", 14f)))
      box.addView(modeBar(byMode))
      val m = modeLine(byMode)
      if m.nonEmpty then box.addView(caption(m))
      val top = tls.flatMap(tl => tl.segments.collect { case v: Visit => v }.flatMap(v => v.placeId.flatMap(tl.places.get)))
        .filter(_.named).groupMapReduce(_.displayName)(_ => 1)(_ + _).toSeq.sortBy(-_._2).take(3).map(_._1)
      if top.nonEmpty then
        val t = caption("よく行った場所: " + top.mkString("・"))
        t.setPadding(0, dp(4), 0, 0)
        box.addView(t)
    box.setPadding(dp(16), dp(14), dp(16), dp(14))
    val bg = GradientDrawable()
    bg.setCornerRadius(dp(16).toFloat)
    bg.setColor(color(attr.surfaceContainer))
    box.setBackground(bg)
    box.setClickable(true)
    box.setForeground(act.getDrawable(android.R.drawable.list_selector_background))
    box.setOnClickListener(_ => act.openPeriod(sp, a))
    val lp = matchWrap
    lp.setMargins(dp(12), dp(6), dp(12), dp(6))
    box.setLayoutParams(lp)
    box

object FeedScreen:
  private val KeyScroll = "feed.scroll"
