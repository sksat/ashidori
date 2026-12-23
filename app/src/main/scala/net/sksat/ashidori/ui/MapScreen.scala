package net.sksat.ashidori.ui

import android.os.Bundle
import android.view.{Gravity, View, ViewGroup}
import android.widget.FrameLayout
import com.google.android.material.floatingactionbutton.ExtendedFloatingActionButton
import java.time.LocalDate
import net.sksat.ashidori.*
import ashidori.core.*
import Ui.*

/** マップ: now, and the places around. The map over the whole tab with the
  * current position, today's track up to it and the venues; 「チェックイン」
  * for the present place, and the card of a venue tapped on the map in its
  * place. Always today: at midnight it moves to the new day. A past day is
  * 「1日の記録」 ([[DayScreen]]).
  */
final class MapScreen(act: MainActivity, saved: Bundle) extends Screen:
  private given Ctx = act
  private val map = TrackMap(act, MapStyle.SurfaceMap, controlsOnTop = true, keepHidden = true)
  private val track = DayTrack(act, map, () => edited())

  private val checkIn =
    val b = ExtendedFloatingActionButton(act)
    b.setText("チェックイン")
    b.setIconResource(R.drawable.ic_checkin)
    // Check-ins are purple everywhere (map dots, chips).
    b.setBackgroundTintList(android.content.res.ColorStateList.valueOf(color(attr.tertiaryContainer)))
    b.setTextColor(color(attr.onTertiaryContainer))
    b.setIconTint(android.content.res.ColorStateList.valueOf(color(attr.onTertiaryContainer)))
    b.setOnClickListener(_ => CheckInSheet(act, None, () => edited()).show())
    b

  // A venue here is for now: a past stay is checked in to from its day.
  private val venueCard: VenueCard = VenueCard(act, () => VenueCard.Context(None, Nil, today = true),
    onClose = () => { map.pickVenue(None); showCheckIn(true) }, onChanged = () => edited(), openDay = act.openDay)
  map.onVenue = {
    case Some(p) =>
      venueCard.show(p)
      showCheckIn(false)
      venueCard.view.post(() => if venueCard.isOpen then map.keepInSight(p.venue.latLng, venueCard.view.getHeight))
    case None => venueCard.hide()
  }
  // The venue stays in sight above its card, also as the card grows (訪れた日).
  venueCard.view.addOnLayoutChangeListener((_, _, top, _, bottom, _, oldTop, _, oldBottom) =>
    if bottom - top != oldBottom - oldTop then map.pickedVenue.foreach(p => map.keepInSight(p.venue.latLng, bottom - top)))

  private def showCheckIn(on: Boolean): Unit =
    checkIn.setVisibility(if on then View.VISIBLE else View.GONE)
    map.overlaysChanged()

  val view: View =
    val f = frame(map.view)
    val lp = FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.END)
    lp.setMargins(0, 0, dp(16), dp(16))
    f.addView(checkIn, lp)
    f.addView(venueCard.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    f

  /** The day the camera was fitted to: moved only for another day, not on live refreshes. */
  private var fitted: Option[LocalDate] = None

  // Recreated: the camera where it was, unless today is another day by now.
  for b <- Option(saved); d <- Option(b.getString(MapScreen.KeyDate)) if b.containsKey(MapScreen.KeyZoom) do
    fitted = Some(LocalDate.parse(d))
    map.moveTo(LatLng(b.getDouble(MapScreen.KeyLat), b.getDouble(MapScreen.KeyLon)), b.getDouble(MapScreen.KeyZoom))

  def saveState(out: Bundle): Unit =
    for d <- fitted; (p, zoom) <- map.camera do
      out.putString(MapScreen.KeyDate, d.toString)
      out.putDouble(MapScreen.KeyLat, p.lat)
      out.putDouble(MapScreen.KeyLon, p.lon)
      out.putDouble(MapScreen.KeyZoom, zoom)

  override def onShow(): Unit =
    map.onScreen()
    venueCard.resume()
    // First open: show where we last were right away, before the day loads.
    if fitted.isEmpty then
      LoggerState.lastFix match
        case Some(f) => map.focus(f.latLng, 15)
        case None =>
          AshidoriApp.io.execute { () =>
            AshidoriApp.db.lastFix().foreach(f => act.runOnUiThread(() => if fitted.isEmpty then map.focus(f.latLng, 15)))
          }
    load(fit = true)
    // Midnight with the map in use: the new day, the camera left alone.
    track.follow(() => load(fit = false))

  override def onHide(): Unit =
    track.unfollow()
    venueCard.suspend()
    // Leaving the screen ends the view's grant to use the network; the map
    // chosen here stays for when it is shown again.
    map.offScreen()

  private def edited(): Unit = if act.showing(this) then load(fit = false) else act.recordEdited()

  /** Draws today; `fit`: the camera to it if it was not on this day yet. */
  private def load(fit: Boolean): Unit =
    AshidoriApp.io.execute { () =>
      val tl = TimelineRepo.day(DayTrack.today)
      act.runOnUiThread { () =>
        // Read across midnight: the new day again.
        if tl.date != DayTrack.today then load(fit)
        else
          track.show(tl, fit = fit && !fitted.contains(tl.date))
          fitted = Some(tl.date)
          venueCard.refresh()
      }
    }

object MapScreen:
  private val KeyDate = "map.date"
  private val KeyLat = "map.lat"
  private val KeyLon = "map.lon"
  private val KeyZoom = "map.zoom"
