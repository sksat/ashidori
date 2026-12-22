package ashidori.core

import java.time.{Instant, LocalDate, ZoneId}
import scala.util.Try

/** A bottom sheet with three heights. */
enum SheetHeight:
  case Lowered, Half, Full

/** Where a map's camera is. */
final case class MapCamera(lat: Double, lon: Double, zoom: Double)

/** A screen pushed over a tab that a recreated activity opens again, with
  * what it needs to look as it did.
  */
enum PushedScreen:
  /** 「1日の記録」: `selected` is the key of the item selected in its list. */
  case Day(date: LocalDate, sheet: SheetHeight = SheetHeight.Lowered, selected: Option[String] = None, camera: Option[MapCamera] = None)
  /** A week, a month or a year (`span`: the app's name of it) around `date`. */
  case Period(span: String, date: LocalDate, sheet: SheetHeight = SheetHeight.Half, camera: Option[MapCamera] = None)
  case Search(query: String)

/** The screens pushed over a tab, as saved for a recreated activity
  * (process killed in the background, configuration change).
  */
object NavState:
  /** `scroll`: of the screen's list. */
  final case class Entry(screen: PushedScreen, scroll: Int = 0)

  /** What is saved of the stack (bottom first; None: a screen that is not
    * opened again). Back must lead where it did, so nothing over such a
    * screen is kept either.
    */
  def keep(stack: Seq[Option[Entry]]): Vector[Entry] = stack.takeWhile(_.isDefined).flatten.toVector

  def encode(stack: Seq[Entry]): String =
    def camera(c: Option[MapCamera]) = c.fold[ujson.Value](ujson.Null)(c => ujson.Arr(c.lat, c.lon, c.zoom))
    ujson.write(ujson.Arr.from(stack.map { e =>
      val o = e.screen match
        case PushedScreen.Day(d, sheet, sel, cam) =>
          ujson.Obj("type" -> "day", "date" -> d.toString, "sheet" -> sheet.toString,
            "selected" -> sel.fold[ujson.Value](ujson.Null)(ujson.Str(_)), "camera" -> camera(cam))
        case PushedScreen.Period(span, d, sheet, cam) =>
          ujson.Obj("type" -> "period", "span" -> span, "date" -> d.toString, "sheet" -> sheet.toString, "camera" -> camera(cam))
        case PushedScreen.Search(q) => ujson.Obj("type" -> "search", "query" -> q)
      o("scroll") = e.scroll
      o
    }))

  /** The saved stack; it ends before the first entry that cannot be read. A
    * day after `today` (the clock was set back) is today.
    */
  def decode(json: String, today: LocalDate): Vector[Entry] =
    def date(o: ujson.Value) =
      val d = LocalDate.parse(o("date").str)
      if d.isAfter(today) then today else d
    def camera(o: ujson.Value) = o("camera") match
      case ujson.Arr(v) => Some(MapCamera(v(0).num, v(1).num, v(2).num))
      case _            => None
    def entry(o: ujson.Value): Entry =
      val s = o("type").str match
        case "day" =>
          PushedScreen.Day(date(o), SheetHeight.valueOf(o("sheet").str), o("selected").strOpt, camera(o))
        case "period" => PushedScreen.Period(o("span").str, date(o), SheetHeight.valueOf(o("sheet").str), camera(o))
        case "search" => PushedScreen.Search(o("query").str)
      Entry(s, o("scroll").num.toInt)
    Try(ujson.read(json).arr.toVector).getOrElse(Vector.empty)
      .iterator.map(o => Try(entry(o)).toOption).takeWhile(_.isDefined).flatten.toVector

/** The day a screen shows. */
object DayNav:
  /** `n` days from `date`; None past `today`, which has nothing after it. */
  def move(date: LocalDate, n: Int, today: LocalDate): Option[LocalDate] =
    Some(date.plusDays(n)).filterNot(_.isAfter(today))

  /** Milliseconds from `now` until the next day starts in `zone`. */
  def untilNextDay(now: Long, zone: ZoneId): Long =
    val next = Instant.ofEpochMilli(now).atZone(zone).toLocalDate.plusDays(1).atStartOfDay(zone)
    next.toInstant.toEpochMilli - now

/** A lowered sheet over a list shows one whole row, never a cut-off one. */
object LoweredSheet:
  /** `row`: which one; `scroll`: the list's position with it at the top. */
  final case class Shown(row: Int, scroll: Int)

  /** `rows`: top and height of each; `selected` goes first when the list can
    * be scrolled to it (`maxScroll`), else the row at the top of the list now.
    */
  def of(rows: Seq[(Int, Int)], scroll: Int, maxScroll: Int, selected: Option[Int]): Option[Shown] =
    def reachable(i: Int) = rows.indices.contains(i) && rows(i)._1 <= maxScroll
    selected.filter(reachable)
      .orElse(Option(rows.lastIndexWhere((top, _) => top <= math.min(scroll, maxScroll))).filter(_ >= 0))
      .orElse(Option.when(rows.nonEmpty)(0))
      .map(i => Shown(i, rows(i)._1))
