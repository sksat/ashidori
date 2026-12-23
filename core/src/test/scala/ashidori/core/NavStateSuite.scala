package ashidori.core

import java.time.{LocalDate, ZoneId, ZonedDateTime}
import NavState.Entry

class NavStateSuite extends munit.FunSuite:
  private val today = LocalDate.of(2026, 12, 23)
  private val day = Entry(PushedScreen.Day(today.minusDays(3), SheetHeight.Full, Some("m1763000000000"), Some(MapCamera(36.0826, 140.1114, 13.5))), 420)
  private val month = Entry(PushedScreen.Period("Month", LocalDate.of(2026, 11, 1), SheetHeight.Half, None), 1200)
  private val search = Entry(PushedScreen.Search("つくば \"駅\"\n"), 80)

  test("the stack is read back as it was saved") {
    for stack <- Seq(Vector.empty, Vector(day), Vector(month, day), Vector(search, day, day)) do
      assertEquals(NavState.decode(NavState.encode(stack), today), stack)
  }

  test("a screen that is not opened again takes those over it with it") {
    assertEquals(NavState.keep(Seq(Some(month), Some(day))), Vector(month, day))
    assertEquals(NavState.keep(Seq(Some(day), None, Some(day))), Vector(day))
    assertEquals(NavState.keep(Seq(None, Some(day))), Vector.empty)
  }

  test("a day after today is today") {
    val saved = NavState.encode(Seq(Entry(PushedScreen.Day(today.plusDays(1)))))
    assertEquals(NavState.decode(saved, today).map(_.screen), Vector(PushedScreen.Day(today)))
  }

  test("the stack ends before what cannot be read") {
    assertEquals(NavState.decode("", today), Vector.empty)
    assertEquals(NavState.decode("{}", today), Vector.empty)
    val broken = NavState.encode(Seq(month, search, day)).replace("\"search\"", "\"other\"")
    assertEquals(NavState.decode(broken, today), Vector(month))
  }

  test("the day moves back freely and not past today") {
    assertEquals(DayNav.move(today, -1, today), Some(today.minusDays(1)))
    assertEquals(DayNav.move(today.minusDays(1), 1, today), Some(today))
    assertEquals(DayNav.move(today, 1, today), None)
  }

  test("the next day starts at midnight of the zone, also on a day of 23 hours") {
    val tokyo = ZoneId.of("Asia/Tokyo")
    def ms(z: ZoneId, h: Int, m: Int, d: LocalDate) = ZonedDateTime.of(d, java.time.LocalTime.of(h, m), z).toInstant.toEpochMilli
    assertEquals(DayNav.untilNextDay(ms(tokyo, 23, 59, today), tokyo), 60_000L)
    assertEquals(DayNav.untilNextDay(ms(tokyo, 0, 0, today), tokyo), 24 * 3_600_000L)
    val berlin = ZoneId.of("Europe/Berlin")
    assertEquals(DayNav.untilNextDay(ms(berlin, 0, 0, LocalDate.of(2026, 3, 29)), berlin), 23 * 3_600_000L)
  }

  test("a lowered sheet shows one whole row") {
    val rows = Seq((0, 64), (64, 112), (176, 64), (240, 64))
    def shown(scroll: Int, selected: Option[Int] = None, max: Int = 1000) = LoweredSheet.of(rows, scroll, max, selected)
    assertEquals(shown(0), Some(LoweredSheet.Shown(0, 0)))
    // Part-way through a row: back to its top.
    assertEquals(shown(100), Some(LoweredSheet.Shown(1, 64)))
    assertEquals(shown(0, selected = Some(2)), Some(LoweredSheet.Shown(2, 176)))
    // The end of the list cannot be scrolled to the top: the last row that can.
    assertEquals(shown(70, selected = Some(3), max = 70), Some(LoweredSheet.Shown(1, 64)))
    assertEquals(shown(0, selected = Some(3), max = 0), Some(LoweredSheet.Shown(0, 0)))
    assertEquals(LoweredSheet.of(Nil, 0, 0, None), None)
  }
