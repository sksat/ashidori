package ashidori.core

import java.io.IOException
import java.nio.file.{FileVisitResult, Files, Path, SimpleFileVisitor}
import java.nio.file.attribute.BasicFileAttributes
import java.util.Locale

/** What the app's data takes on the device (端末診断「端末内のデータ」).
  *
  * The app's directories are walked once, read only: no file is opened,
  * moved or deleted, and no lock of the logger or of maintenance is taken.
  * Each regular file is counted once, in the category of the nearest
  * [[Place]] it lies in (the quarantine inside the archive counts as
  * quarantine, not archive), or in [[Category.Other]]. Files that appear or
  * disappear during the walk are counted or not; the walk goes on.
  */
object StorageUsage:
  enum Category(val label: String):
    case Database   extends Category("記録（データベース）")
    case Archive    extends Category("アーカイブ")
    case Overflow   extends Category("退避ファイル")
    case Quarantine extends Category("隔離したファイル")
    case Basemap    extends Category("オフライン地図")
    case Regions    extends Category("地域データ")
    case Venues     extends Category("施設データ")
    case MapCache   extends Category("地図のキャッシュ")
    case Reserve    extends Category("緊急の予備")
    case Other      extends Category("その他")

  /** A file of a category, or a directory with everything under it. */
  final case class Place(category: Category, path: Path)

  /** Bytes by category (only those found), and the free space of the device. */
  final case class Usage(bytes: Map[Category, Long], free: Long):
    def total: Long = bytes.values.sum
    /** The categories with data, in the order of [[Category]]. */
    def rows: Seq[(Category, Long)] =
      Category.values.toSeq.flatMap(c => bytes.get(c).filter(_ > 0).map(c -> _))
    /** One line for the copied report. */
    def describe: String =
      (rows.map((c, b) => s"${c.toString.toLowerCase(Locale.ROOT)}=$b") ++ Seq(s"total=$total", s"free=$free")).mkString(" ")

  private def norm(p: Path): Path = p.toAbsolutePath.normalize

  /** The category of `file`: its deepest place, or [[Category.Other]]. */
  def classify(places: Seq[Place], file: Path): Category =
    val f = norm(file)
    places.filter(p => f.startsWith(norm(p.path))).maxByOption(p => norm(p.path).getNameCount).fold(Category.Other)(_.category)

  /** The directories to walk: `roots`, and the places outside them (a cache
    * kept elsewhere), without any that lies in another, so that no file is
    * walked twice.
    */
  def walkRoots(roots: Seq[Path], places: Seq[Place]): Seq[Path] =
    val rs = roots.map(norm).distinct
    val all = (rs ++ places.map(p => norm(p.path)).filterNot(p => rs.exists(p.startsWith))).distinct
    all.filterNot(p => all.exists(q => q != p && p.startsWith(q)))

  /** Walks `roots` (and the places outside them) and sums each regular
    * file's `size` into its category. Symbolic links are not followed.
    */
  def measure(roots: Seq[Path], places: Seq[Place], size: (Path, BasicFileAttributes) => Long = (_, a) => a.size): Map[Category, Long] =
    val sums = scala.collection.mutable.Map.empty[Category, Long].withDefaultValue(0L)
    val visitor = new SimpleFileVisitor[Path]:
      override def visitFile(f: Path, a: BasicFileAttributes): FileVisitResult =
        if a.isRegularFile then
          val c = classify(places, f)
          sums(c) += math.max(0L, size(f, a))
        FileVisitResult.CONTINUE
      // Gone or unreadable (removed by the logger or maintenance meanwhile): skipped.
      override def visitFileFailed(f: Path, e: IOException): FileVisitResult = FileVisitResult.CONTINUE
      override def postVisitDirectory(d: Path, e: IOException): FileVisitResult = FileVisitResult.CONTINUE
    for r <- walkRoots(roots, places) do
      try Files.walkFileTree(r, visitor)
      catch
        case _: IOException => ()
        case _: java.io.UncheckedIOException => ()
    sums.toMap

  /** 「12 MB」: MB (10^6 bytes) with one decimal under 10 MB and none above;
    * GB (10^9 bytes) with one decimal from 1 GB. Bounds are by the rounded
    * value, so nothing reads 「10.0 MB」 or 「1000 MB」.
    */
  def format(bytes: Long): String =
    if bytes <= 0 then "0 MB"
    else if bytes < 50_000L then "0.1 MB 未満"
    else if bytes < 9_950_000L then String.format(Locale.ROOT, "%.1f MB", bytes / 1e6)
    else if bytes < 999_500_000L then String.format(Locale.ROOT, "%.0f MB", bytes / 1e6)
    else String.format(Locale.ROOT, "%.1f GB", bytes / 1e9)
