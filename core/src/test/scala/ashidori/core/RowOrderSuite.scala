package ashidori.core

class RowOrderSuite extends munit.FunSuite:
  test("the oldest comes first unless chosen otherwise") {
    assertEquals(RowOrder.fromKey(null), RowOrder.OldestFirst)
    assertEquals(RowOrder.fromKey("sideways"), RowOrder.OldestFirst)
  }

  test("a stored order is read back") {
    for o <- RowOrder.values do assertEquals(RowOrder.fromKey(o.key), o)
  }

  test("switching reverses the items, and switching again puts them back") {
    val items = Vector(1, 2, 3)
    assertEquals(RowOrder.OldestFirst.arrange(items), items)
    assertEquals(RowOrder.OldestFirst.other.arrange(items), Vector(3, 2, 1))
    for o <- RowOrder.values do assertEquals(o.other.other, o)
  }
