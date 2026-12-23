package ashidori.core

/** The order of the stays and trips within a day, one choice for the
  * timeline and 「1日の記録」. The days themselves always go back in time.
  */
enum RowOrder(val key: String, val label: String):
  case OldestFirst extends RowOrder("oldest", "古い順")
  case NewestFirst extends RowOrder("newest", "新しい順")

  def other: RowOrder = this match
    case OldestFirst => NewestFirst
    case NewestFirst => OldestFirst

  /** `items`, given in time order, in this order. */
  def arrange[A](items: Seq[A]): Seq[A] = this match
    case OldestFirst => items
    case NewestFirst => items.reverse

object RowOrder:
  /** As stored; nothing or something unknown: 古い順. */
  def fromKey(key: String): RowOrder = values.find(_.key == key).getOrElse(OldestFirst)
