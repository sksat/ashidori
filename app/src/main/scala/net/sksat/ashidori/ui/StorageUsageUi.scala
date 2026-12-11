package net.sksat.ashidori.ui

import android.graphics.drawable.GradientDrawable
import android.view.{Gravity, View}
import android.widget.{LinearLayout, TextView}
import scala.util.chaining.*
import net.sksat.ashidori.*
import ashidori.core.StorageUsage
import ashidori.core.StorageUsage.Category
import Ui.*

/** 「端末内のデータ」 of 端末診断: what the app's data takes, by category
  * ([[DataUsage]]), with one bar of the shares whose colours are the rows'
  * marks. Measured off the main thread each time the screen is shown
  * ([[refresh]]); never polled.
  */
final class StorageUsagePanel(onReport: String => Unit)(using c: Ctx):
  private val bar = hbox()
  // Not view.post: a view not attached (the screen left) would hold the result back.
  private val main = android.os.Handler(android.os.Looper.getMainLooper)
  private val rows = vbox()
  private val totalRow = line(None, "合計", bold = true)
  private val freeRow = line(None, "端末の空き容量", bold = false)
  // Main thread only: a measurement under way, and one asked for meanwhile.
  private var running = false
  private var again = false

  locally {
    bar.setLayoutParams(LinearLayout.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, dp(10)).tap(_.setMargins(0, dp(10), 0, dp(6))))
    bar.setClipToOutline(true)
    bar.setBackground(GradientDrawable().tap { d => d.setCornerRadius(dp(5).toFloat); d.setColor(color(attr.surfaceContainerHigh)) })
    bar.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO)
    bar.setVisibility(View.GONE)
    totalRow._2.setText("算出中")
    freeRow._2.setText("—")
  }

  val view: View = card(
    text("端末内のデータ", 16f, bold = true),
    bar,
    rows,
    divider().tap(_.getLayoutParams.asInstanceOf[LinearLayout.LayoutParams].setMargins(0, dp(6), 0, dp(6))),
    totalRow._1,
    freeRow._1
  )

  /** Measures again (on the main thread); asked during a measurement, once more after it. */
  def refresh(): Unit =
    if running then again = true
    else
      running = true
      again = false
      AshidoriApp.io.execute { () =>
        val r = scala.util.Try(DataUsage.measure())
        r.failed.foreach(e => Log.w("data usage", e))
        main.post { () =>
          running = false
          r.fold(_ => failed(), show)
          if again then refresh()
        }
      }

  /** Nothing of an earlier measurement stays beside the failure. */
  private def failed(): Unit =
    rows.removeAllViews()
    bar.removeAllViews()
    bar.setVisibility(View.GONE)
    totalRow._2.setText("算出できません")
    freeRow._2.setText("—")
    onReport("failed")

  private def show(u: StorageUsage.Usage): Unit =
    rows.removeAllViews()
    bar.removeAllViews()
    val rs = u.rows
    for (cat, b) <- rs do
      val (v, size) = line(Some(StorageUsagePanel.colour(cat)), cat.label, bold = false)
      size.setText(StorageUsage.format(b))
      rows.addView(v)
      val seg = View(c)
      seg.setBackgroundColor(StorageUsagePanel.colour(cat))
      bar.addView(seg, LinearLayout.LayoutParams(0, android.view.ViewGroup.LayoutParams.MATCH_PARENT, b.toFloat))
    bar.setVisibility(if rs.size > 1 then View.VISIBLE else View.GONE)
    totalRow._2.setText(StorageUsage.format(u.total))
    freeRow._2.setText(StorageUsage.format(u.free))
    onReport(u.describe)

  /** A row: the category's mark (or a blank of its width), the label, the size at the end. */
  private def line(mark: Option[Int], label: String, bold: Boolean): (LinearLayout, TextView) =
    val m = View(c)
    m.setLayoutParams(LinearLayout.LayoutParams(dp(10), dp(10)).tap(_.setMarginEnd(dp(10))))
    mark.foreach(col => m.setBackground(GradientDrawable().tap { d => d.setCornerRadius(dp(2).toFloat); d.setColor(col) }))
    val l = text(label, 14f, bold = bold)
    l.setLayoutParams(weighted())
    val s = tabular(text("", 14f, bold = bold))
    s.setGravity(Gravity.END)
    val row = hbox(m, l, s)
    row.setPadding(0, dp(3), 0, dp(3))
    (row, s)

object StorageUsagePanel:
  /** Dark by the theme in use (as [[LiveColors]]). */
  private def night(using Ctx): Boolean = android.graphics.Color.luminance(color(attr.surface)) < 0.5f

  /** One hue per category, a light and a dark variant each; その他 is neutral. */
  def colour(cat: Category)(using Ctx): Int =
    val (light, dark) = cat match
      case Category.Database   => (0xff2f6fd6, 0xff8fb4ff)
      case Category.Archive    => (0xff2e8b57, 0xff7fd69e)
      case Category.Overflow   => (0xffc27c00, 0xfff0b54a)
      case Category.Quarantine => (0xffd1495b, 0xffff8a96)
      case Category.Basemap    => (0xff7a4fc9, 0xffc4a7ff)
      case Category.Regions    => (0xff00838f, 0xff6fd6e0)
      case Category.Venues     => (0xffb8327a, 0xfff59ac8)
      case Category.MapCache   => (0xff7c8a00, 0xffc8d46a)
      case Category.Reserve    => (0xff546e7a, 0xff9fb3bd)
      case Category.Other      => (0xffa8a8a8, 0xff6e6e6e)
    if night then dark.toInt else light.toInt
