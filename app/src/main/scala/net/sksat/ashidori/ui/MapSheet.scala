package net.sksat.ashidori.ui

import android.view.View
import android.widget.LinearLayout
import com.google.android.material.bottomsheet.BottomSheetBehavior
import net.sksat.ashidori.*
import ashidori.core.SheetHeight
import Ui.*

/** Parts shared by the sheets over a map (「1日の記録」 and the period view). */
object MapSheet:
  def background(using Ctx): android.graphics.drawable.GradientDrawable =
    val bg = android.graphics.drawable.GradientDrawable()
    bg.setCornerRadii(Array(dp(24), dp(24), dp(24), dp(24), 0, 0, 0, 0).map(_.toFloat))
    bg.setColor(color(attr.surface))
    bg

  def height(b: BottomSheetBehavior[LinearLayout]): SheetHeight = b.getState match
    case BottomSheetBehavior.STATE_COLLAPSED => SheetHeight.Lowered
    case BottomSheetBehavior.STATE_EXPANDED  => SheetHeight.Full
    // Settling or dragging: where it was going is not known, half.
    case _ => SheetHeight.Half

  def state(h: SheetHeight): Int = h match
    case SheetHeight.Lowered => BottomSheetBehavior.STATE_COLLAPSED
    case SheetHeight.Half    => BottomSheetBehavior.STATE_HALF_EXPANDED
    case SheetHeight.Full    => BottomSheetBehavior.STATE_EXPANDED
