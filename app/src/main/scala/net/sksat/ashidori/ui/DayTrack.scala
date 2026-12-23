package net.sksat.ashidori.ui

import java.time.LocalDate
import net.sksat.ashidori.*
import ashidori.core.*

/** One day drawn on a map: its legs in the modes' colours, its stays and
  * check-ins, and on today the live tail up to the current position. The
  * map tab (today) and 「1日の記録」 share it. Tapping a stay opens its place;
  * `edited` runs when something was changed there.
  */
final class DayTrack(act: MainActivity, map: TrackMap, edited: () => Unit):
  private var day: Option[DayTimeline] = None
  /** Time of the last point drawn by the latest [[show]]. */
  private var drawnUntil = Long.MaxValue
  private var lastLive = 0L

  /** The day drawn now. */
  def shown: Option[DayTimeline] = day
  def stays: Vector[Visit] = day.toVector.flatMap(_.segments.collect { case v: Visit => v })
  private def today: Boolean = day.exists(_.date == DayTrack.today)

  map.onMarkerClick = (layer, key) =>
    if layer == "visit" then
      for
        tl <- day
        v <- stays.find(_.start.toString == key)
        p <- v.placeId.flatMap(tl.places.get)
      do PlaceSheet(act, p, Some(v), edited).show()

  /** Draws `tl`; `fit` moves the camera to all of it. Returns the day's items. */
  def show(tl: DayTimeline, fit: Boolean): Vector[DayItem] =
    day = Some(tl)
    // The live tail starts where this render's route ends.
    drawnUntil = tl.segments.collect { case t: Trip => t.path.lastOption.map(_.time) }.flatten.maxOption
      .orElse(tl.segments.lastOption.map(_.end)).getOrElse(Long.MaxValue)
    updateTail()
    val items = DayItem.of(tl)
    map.setData(
      // One line per leg, colored by transport mode; grey dots where there is no record.
      items.flatMap(_.path).filter(_.points.size >= 2),
      stays.map(v => MapMarker(v.latLng, v.start.toString)),
      tl.checkIns.map(c => MapMarker(LatLng(c.lat, c.lon), c.id.toString, c.venueName)),
      fit
    )
    items

  /** Between full redraws, extends the line from the drawn route to the
    * current position right away, so it does not lag behind the dot.
    */
  private def updateTail(): Unit =
    if today && drawnUntil != Long.MaxValue then
      // End exactly where the position marker is, so line and dot move together.
      val end = LoggerState.lastFix.map(_.time).getOrElse(Long.MaxValue)
      val tail = LoggerState.recentFixes.filter(f => f.time >= drawnUntil && f.time <= end && (!f.hasAccuracy || f.accuracy < 100))
      map.setLive(if tail.size >= 2 then tail else Nil)
    else map.setLive(Nil)

  private var unobserve: () => Unit = () => ()
  private var midnight: Option[Runnable] = None

  /** While on screen with the app in the foreground: `reload` as today's
    * record grows (every 20 s at most) and when the next day starts.
    */
  def follow(reload: () => Unit): Unit =
    unfollow()
    var date = DayTrack.today
    def turn(): Unit =
      if act.inForeground && DayTrack.today != date then
        date = DayTrack.today
        reload()
    unobserve = LoggerState.observe { () =>
      // In the background nothing is drawn; onShow loads the day again.
      if act.inForeground then
        turn()
        updateTail()
        val now = System.currentTimeMillis()
        if today && now - lastLive > 20_000 && LoggerState.lastFix.exists(_.time > lastLive) then
          lastLive = now
          reload()
    }
    def schedule(): Unit =
      val r: Runnable = () => { turn(); schedule() }
      midnight = Some(r)
      map.view.postDelayed(r, DayNav.untilNextDay(System.currentTimeMillis(), AshidoriApp.zone) + 200)
    schedule()

  def unfollow(): Unit =
    unobserve()
    unobserve = () => ()
    midnight.foreach(map.view.removeCallbacks)
    midnight = None

object DayTrack:
  def today: LocalDate = LocalDate.now(AshidoriApp.zone)
