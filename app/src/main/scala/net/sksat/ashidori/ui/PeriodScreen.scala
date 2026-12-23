package net.sksat.ashidori.ui

import android.view.{GestureDetector, Gravity, MotionEvent, View, ViewGroup}
import android.widget.LinearLayout
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.datepicker.{CalendarConstraints, DateValidatorPointBackward, MaterialDatePicker}
import java.time.{Instant, LocalDate, ZoneOffset}
import net.sksat.ashidori.*
import ashidori.core.*
import Ui.*

/** A week, a month or a year (pushed from the feed): the period's map and,
  * on a sheet over it, its summary ([[PeriodView]]). `from`: the period it
  * opens at; one of a recreated activity also has its sheet and camera.
  */
final class PeriodScreen(act: MainActivity, from: PushedScreen.Period) extends Screen:
  private given Ctx = act
  private val spans = Seq(Span.Week, Span.Month, Span.Year)
  private var span = spans.find(_.toString == from.span).getOrElse(Span.Month)
  private var anchor = from.date
  override def title: String = s"${span.period}の記録"

  /** A map surface of its own: an online map chosen here is not shown on the others. */
  private val map = TrackMap(act, MapStyle.SurfacePeriod, controlsOnTop = true)

  private val dateLabel = oneLine(text("", 18f, bold = true))
  private val summary = hbox()
  private val list = vbox()
  private lazy val period = PeriodView(act, map, summary, list, act.openDay)

  private def arrow(label: String)(f: => Unit) =
    val b = outlined(label)(f)
    b.setStrokeWidth(0)
    b.setMinWidth(dp(48))
    b

  private val header =
    val prev = arrow("◀")(shift(-1))
    val next = arrow("▶")(shift(1))
    prev.setContentDescription("前へ")
    next.setContentDescription("次へ")
    dateLabel.setGravity(Gravity.CENTER)
    dateLabel.setLayoutParams(weighted())
    dateLabel.setMinHeight(dp(48))
    dateLabel.setContentDescription("日付を選択")
    dateLabel.setOnClickListener(_ => pickDate())
    val chips = com.google.android.material.chip.ChipGroup(act)
    chips.setSingleSelection(true)
    chips.setSelectionRequired(true)
    for sp <- spans do
      val c = com.google.android.material.chip.Chip(act, null, com.google.android.material.R.attr.chipStyle)
      c.setText(sp.label)
      c.setCheckable(true)
      c.setChecked(sp == span)
      c.setOnCheckedChangeListener((_, on) => if on && span != sp then { span = sp; act.updateTitle(); load() })
      chips.addView(c)
    vbox(padded(chips, 16, 0), padded(hbox(prev, dateLabel, next), 12, 0))

  private val scroller =
    val s = androidx.core.widget.NestedScrollView(act)
    s.addView(vbox(summary, list, spacer(96)))
    s.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    val detector = GestureDetector(act, new GestureDetector.SimpleOnGestureListener:
      override def onFling(e1: MotionEvent, e2: MotionEvent, vx: Float, vy: Float): Boolean =
        if DayParts.sideways(e1, e2, vx, vy) then { shift(if vx < 0 then 1 else -1); true }
        else false)
    s.setOnTouchListener((_, e) => { detector.onTouchEvent(e); false })
    s

  private val sheet =
    val h = View(act)
    val d = android.graphics.drawable.GradientDrawable()
    d.setCornerRadius(dp(2).toFloat)
    d.setColor(color(attr.outlineVariant))
    h.setBackground(d)
    val hlp = LinearLayout.LayoutParams(dp(32), dp(4))
    hlp.gravity = Gravity.CENTER_HORIZONTAL
    hlp.setMargins(0, dp(10), 0, dp(6))
    h.setLayoutParams(hlp)
    val v = vbox(h, header, scroller)
    v.setBackground(MapSheet.background)
    v.setElevation(dp(6).toFloat)
    v
  private val behavior = BottomSheetBehavior[LinearLayout]()

  val view: View =
    val coord = androidx.coordinatorlayout.widget.CoordinatorLayout(act)
    coord.addView(map.view, androidx.coordinatorlayout.widget.CoordinatorLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    val slp = androidx.coordinatorlayout.widget.CoordinatorLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    slp.setBehavior(behavior)
    coord.addView(sheet, slp)
    behavior.setHideable(false)
    behavior.setFitToContents(false)
    behavior.setHalfExpandedRatio(0.5f)
    // Lowered sheet still shows the span chips and the date row.
    behavior.setPeekHeight(dp(150))
    behavior.setState(MapSheet.state(from.sheet))
    // Fit the route into the part of the map the sheet does not cover.
    def covered(): Unit =
      map.bottomInset = math.max(0, coord.getHeight - sheet.getTop)
      map.overlaysChanged()
    coord.addOnLayoutChangeListener((_, _, _, _, _, _, _, _, _) => covered())
    behavior.addBottomSheetCallback(new BottomSheetBehavior.BottomSheetCallback:
      override def onStateChanged(v: View, state: Int): Unit = covered()
      override def onSlide(v: View, offset: Float): Unit = map.overlaysChanged()
    )
    coord

  // Recreated: the camera where it was, the period not fitted again.
  from.camera.foreach(c => map.moveTo(LatLng(c.lat, c.lon), c.zoom))

  /** The day and the record's [[TimelineRepo.revision]] the period was read at (None: not yet). */
  private var read: Option[(LocalDate, Long)] = None

  override def onShow(): Unit =
    map.onScreen()
    // Back from one of its days: as it was left, read again only after an edit or on another day.
    if read.isEmpty then load(fit = from.camera.isEmpty)
    else if !read.contains((DayTrack.today, TimelineRepo.revision)) then load(again = true)

  override def onHide(): Unit = map.offScreen()
  override def onDestroy(): Unit = map.onDestroy()

  override def saved: Option[PushedScreen] =
    Some(PushedScreen.Period(span.toString, anchor, MapSheet.height(behavior), map.camera.map((p, z) => MapCamera(p.lat, p.lon, z))))

  private def shift(n: Int): Unit =
    val today = DayTrack.today
    val d = span.shift(anchor, n)
    if !span.range(d)._1.isAfter(today) then
      anchor = if d.isAfter(today) then today else d
      load()

  private def pickDate(): Unit =
    val picker = MaterialDatePicker.Builder.datePicker()
      .setTitleText("日付を選択")
      .setSelection(anchor.atStartOfDay(ZoneOffset.UTC).toInstant.toEpochMilli)
      .setCalendarConstraints(CalendarConstraints.Builder().setValidator(DateValidatorPointBackward.now()).build())
      .build()
    picker.addOnPositiveButtonClickListener(sel => {
      anchor = Instant.ofEpochMilli(sel).atZone(ZoneOffset.UTC).toLocalDate
      load()
    })
    picker.show(act.getSupportFragmentManager, "date")

  private def load(again: Boolean = false, fit: Boolean = true): Unit =
    val today = DayTrack.today
    read = Some((today, TimelineRepo.revision))
    dateLabel.setText(span.title(anchor, today))
    period.load(span, anchor, again, fit)
