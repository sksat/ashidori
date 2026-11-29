package ashidori.core

import java.nio.file.{Files, Path}
import StorageUsage.*
import StorageUsage.Category.*

class StorageUsageSuite extends munit.FunSuite:
  private def write(p: Path, n: Int): Path =
    Files.createDirectories(p.getParent)
    Files.write(p, new Array[Byte](n))

  private val tmp = FunFixture[Path](
    _ => Files.createTempDirectory("usage"),
    d => Files.walk(d).sorted(java.util.Comparator.reverseOrder()).forEach(p => Files.deleteIfExists(p)))

  test("the deepest place wins: the quarantine inside the archive is not archive") {
    val root = Path.of("/data/app")
    val places = Seq(Place(Archive, root.resolve("files/archive")), Place(Quarantine, root.resolve("files/archive/quarantine")))
    assertEquals(classify(places, root.resolve("files/archive/fixes/2026-11-10.parquet")), Archive)
    assertEquals(classify(places, root.resolve("files/archive/quarantine/x/fixes/2026-11-10.parquet")), Quarantine)
    assertEquals(classify(places, root.resolve("files/archive2/a")), Other)
    assertEquals(classify(places, root.resolve("files/other")), Other)
  }

  test("a file place matches that file only, not a longer name") {
    val db = Path.of("/data/app/databases/ashidori.db")
    val places = Seq(Place(Database, db), Place(Database, Path.of(db.toString + "-wal")))
    assertEquals(classify(places, db), Database)
    assertEquals(classify(places, Path.of("/data/app/databases/ashidori.db-wal")), Database)
    assertEquals(classify(places, Path.of("/data/app/databases/ashidori.db-other")), Other)
  }

  test("nested roots are walked once; places outside the roots are added") {
    val files = Path.of("/d/files")
    val ext = Path.of("/ext/cache/mbgl-offline.db")
    val rs = walkRoots(Seq(files, Path.of("/d/files/archive"), Path.of("/d/cache"), files), Seq(Place(MapCache, ext), Place(Archive, files.resolve("archive"))))
    assertEquals(rs, Seq(files, Path.of("/d/cache"), ext))
  }

  tmp.test("every file is counted once, in its category; the rest is other") { d =>
    val files = d.resolve("files")
    val nb = d.resolve("no_backup")
    val dbs = d.resolve("databases")
    val cache = d.resolve("cache")
    write(dbs.resolve("ashidori.db"), 1000)
    write(dbs.resolve("ashidori.db-wal"), 200)
    write(dbs.resolve("ashidori.db-shm"), 30)
    write(dbs.resolve("unrelated.db"), 4)
    write(files.resolve("archive/fixes/2026-11-10.parquet"), 500)
    write(files.resolve("archive/fixes/2026-10.parquet"), 600)
    write(files.resolve("archive/quarantine/r1/fixes/2026-11-09.parquet"), 70)
    write(files.resolve("overflow/raw-1.done"), 8)
    write(files.resolve("basemap/v1/tiles.pmtiles"), 900)
    write(files.resolve("regions/state.json"), 2)
    write(files.resolve("venues/v1/venues.aven"), 300)
    write(files.resolve("mbgl-offline.db"), 400)
    write(files.resolve("emergency-reserve"), 5000)
    write(files.resolve("lifecycle.log"), 16)
    write(nb.resolve("visit_index.db"), 32)
    write(cache.resolve("export/x.zip"), 64)
    val places = Seq(
      Place(Database, dbs.resolve("ashidori.db")), Place(Database, dbs.resolve("ashidori.db-wal")), Place(Database, dbs.resolve("ashidori.db-shm")),
      Place(Archive, files.resolve("archive")), Place(Quarantine, files.resolve("archive/quarantine")),
      Place(Overflow, files.resolve("overflow")), Place(Basemap, files.resolve("basemap")),
      Place(Regions, files.resolve("regions")), Place(Venues, files.resolve("venues")),
      Place(MapCache, files.resolve("mbgl-offline.db")), Place(Reserve, files.resolve("emergency-reserve")),
      // Absent places count nothing.
      Place(Reserve, files.resolve("emergency-state")))
    // The databases directory is given twice, files also as its parent's child.
    val m = measure(Seq(files, nb, cache, dbs, dbs, files.resolve("archive")), places)
    assertEquals(m, Map(
      Database -> 1230L, Archive -> 1100L, Quarantine -> 70L, Overflow -> 8L, Basemap -> 900L,
      Regions -> 2L, Venues -> 300L, MapCache -> 400L, Reserve -> 5000L, Other -> (4L + 16 + 32 + 64)))
    val u = Usage(m, 123)
    assertEquals(u.total, m.values.sum)
    assertEquals(u.rows.map(_._1), Seq(Database, Archive, Overflow, Quarantine, Basemap, Regions, Venues, MapCache, Reserve, Other))
  }

  tmp.test("missing roots and files that disappear mid-walk are skipped") { d =>
    val files = d.resolve("files")
    val a = write(files.resolve("a"), 10)
    val b = write(files.resolve("b"), 20)
    // The size function stands for the time between listing and reading: one file goes.
    val m = measure(Seq(files, d.resolve("absent")), Nil, (p, attrs) =>
      if p == a then Files.deleteIfExists(b)
      attrs.size)
    assert(m(Other) == 10L || m(Other) == 30L, m)
    // A directory removed before the walk reaches it.
    val dir = files.resolve("gone")
    write(dir.resolve("x"), 5)
    val m2 = measure(Seq(files), Nil, (p, attrs) =>
      if p == a then Files.walk(dir).sorted(java.util.Comparator.reverseOrder()).forEach(q => Files.deleteIfExists(q))
      attrs.size)
    assert(m2(Other) == 10L || m2(Other) == 15L, m2)
  }

  tmp.test("symbolic links are not followed") { d =>
    val files = d.resolve("files")
    write(d.resolve("outside/big"), 1000)
    write(files.resolve("a"), 10)
    Files.createSymbolicLink(files.resolve("link"), d.resolve("outside"))
    Files.createSymbolicLink(files.resolve("filelink"), d.resolve("outside/big"))
    assertEquals(measure(Seq(files), Nil), Map(Other -> 10L))
  }

  test("rows leave out empty categories; the report line carries total and free") {
    val u = Usage(Map(Archive -> 5L, Basemap -> 0L, Database -> 7L), 99)
    assertEquals(u.rows, Seq(Database -> 7L, Archive -> 5L))
    assertEquals(u.describe, "database=7 archive=5 total=12 free=99")
  }

  test("sizes: MB with one decimal under 10 MB, none above; GB with one decimal from 1 GB") {
    assertEquals(format(0), "0 MB")
    assertEquals(format(10_000), "0.1 MB 未満")
    assertEquals(format(50_000), "0.1 MB")
    assertEquals(format(1_234_567), "1.2 MB")
    assertEquals(format(9_949_999), "9.9 MB")
    assertEquals(format(9_950_000), "10 MB")
    assertEquals(format(12_345_678), "12 MB")
    assertEquals(format(999_499_999), "999 MB")
    assertEquals(format(999_500_000), "1.0 GB")
    assertEquals(format(1_000_000_000), "1.0 GB")
    assertEquals(format(12_345_678_901L), "12.3 GB")
  }
