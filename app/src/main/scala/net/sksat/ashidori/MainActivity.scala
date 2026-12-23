package net.sksat.ashidori

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.{Gravity, View, ViewGroup}
import android.widget.{FrameLayout, LinearLayout}
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.Toolbar
import androidx.core.content.FileProvider
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.chip.Chip
import com.google.android.material.color.DynamicColors
import java.io.File
import java.time.LocalDate
import scala.collection.mutable
import ashidori.core.*
import ui.*
import ui.Ui.*

/** Single activity with four tabs: タイムライン, マップ (now), ステータス and 設定.
  * A day (「1日の記録」), a period, the search, settings pages and tools are
  * pushed on a stack over the tab they were opened from, and back returns
  * there. Only the bottom bar, and what comes from outside (a notification,
  * a link), changes the tab: nothing inside a screen does.
  */
class MainActivity extends AppCompatActivity:
  private given Ctx = this

  private var tabs: Map[Int, Screen] = Map.empty
  private var tabId = MainActivity.TabMap
  /** Selecting the tab under pushed screens about to be opened again: it is not shown yet. */
  private var reopening = false
  private val stack = mutable.Stack.empty[Screen]
  private var current: Option[Screen] = None
  private val maps = mutable.ArrayBuffer.empty[TrackMap]

  private var toolbar: MaterialToolbar = null
  private var content: FrameLayout = null
  private var screenHost: FrameLayout = null
  private var nav: BottomNavigationView = null

  def snackbarAnchor: View = content

  // --- permissions plumbing used by onboarding ------------------------------------

  private var permsDone: () => Unit = () => ()
  private val permissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions(), (_: java.util.Map[String, java.lang.Boolean]) => permsDone())
  private val singleLauncher =
    registerForActivityResult(ActivityResultContracts.RequestPermission(), (_: java.lang.Boolean) => permsDone())

  private var filePicked: android.net.Uri => Unit = _ => ()
  private val fileLauncher =
    registerForActivityResult(ActivityResultContracts.OpenDocument(), (uri: android.net.Uri) => if uri != null then filePicked(uri))

  private var docCreated: android.net.Uri => Unit = _ => ()
  private val createLauncher =
    registerForActivityResult(ActivityResultContracts.CreateDocument("application/zip"),
      (uri: android.net.Uri) => if uri != null then docCreated(uri))

  /** Asks where to save a new ZIP file (SAF), suggesting `name`. */
  def createZip(name: String)(onCreated: android.net.Uri => Unit): Unit =
    docCreated = onCreated
    createLauncher.launch(name)

  def pickFile(onPicked: android.net.Uri => Unit): Unit =
    filePicked = onPicked
    fileLauncher.launch(Array("application/json", "*/*"))

  def requestPermissions(perms: Seq[String])(done: () => Unit): Unit =
    permsDone = done
    if perms.size == 1 then singleLauncher.launch(perms.head) else permissionLauncher.launch(perms.toArray)

  def granted(p: String): Boolean = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

  def allPermissionsGranted: Boolean =
    MainActivity.RequiredPermissions.forall(granted) && granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)

  /** Runs `andThen` once the permissions logging needs are granted, walking
    * the user through the onboarding permission steps when some are missing.
    */
  def ensurePermissions(andThen: () => Unit): Unit =
    if allPermissionsGranted then andThen()
    else push(OnboardingScreen(this, permissionsOnly = true, onFinish = () => { pop(); andThen() }))

  def startLogging(): Unit =
    ensurePermissions { () =>
      if granted(Manifest.permission.ACCESS_FINE_LOCATION) then
        Settings.loggingEnabled = true
        LoggerService.send(this, LoggerService.ActionStart)
    }

  // --- lifecycle -------------------------------------------------------------------------

  override def onCreate(savedInstanceState: Bundle): Unit =
    // The UI is Japanese: pin the app language so kanji use Japanese glyphs
    // even when the system language is something else (otherwise CJK text
    // falls back to a Chinese font). Respect a choice made in system settings.
    val locales = getSystemService(classOf[android.app.LocaleManager])
    if locales.getApplicationLocales.isEmpty then
      locales.setApplicationLocales(android.os.LocaleList.forLanguageTags("ja-JP"))
    // Brand colors (themes.xml) rather than wallpaper-derived dynamic color.
    super.onCreate(savedInstanceState)
    // A database of a newer version: say so, open nothing else.
    if AshidoriApp.newerDatabase.isDefined then
      val t = android.widget.TextView(this)
      t.setText(Db.NewerMessage)
      t.setTextSize(16f)
      t.setPadding(48, 96, 48, 48)
      setContentView(t)
      return
    toolbar = MaterialToolbar(this)
    toolbar.setNavigationOnClickListener(_ => if !current.exists(_.holdsBack) then pop())

    screenHost = FrameLayout(this)
    content = frame(screenHost)

    nav = BottomNavigationView(this)
    // Always show labels: icon-only tabs made the timeline hard to find.
    nav.setLabelVisibilityMode(com.google.android.material.navigation.NavigationBarView.LABEL_VISIBILITY_LABELED)
    // The timeline is the home and sits in the middle, within thumb reach.
    for ((id, title, icon), order) <- Seq(
        (MainActivity.TabFeed, "タイムライン", R.drawable.ic_timeline),
        (MainActivity.TabMap, "マップ", R.drawable.ic_map),
        (MainActivity.TabLogger, "ステータス", R.drawable.ic_logger),
        (MainActivity.TabSettings, "設定", R.drawable.ic_settings)
      ).zipWithIndex
    do nav.getMenu.add(0, id, order, title).setIcon(icon)

    tabs = Map(
      MainActivity.TabMap -> MapScreen(this, savedInstanceState),
      MainActivity.TabFeed -> FeedScreen(this, savedInstanceState),
      MainActivity.TabLogger -> LoggerScreen(this),
      MainActivity.TabSettings -> SettingsScreen(this)
    )
    // Recreated: where each tab was scrolled to (restored when it is shown).
    for (id, screen) <- tabs; b <- Option(savedInstanceState) do
      val y = b.getInt(MainActivity.StateScroll + id, 0)
      if y > 0 then scrollY(screen) = y
    nav.setOnItemSelectedListener { item =>
      tabId = item.getItemId
      clearStack()
      if !reopening then show(tabs(tabId))
      true
    }

    val root = vbox(toolbar, content, nav)
    content.setLayoutParams(LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    root.setBackgroundColor(color(attr.surface))
    root.setOnApplyWindowInsetsListener { (v, insets) =>
      val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars())
      v.setPadding(bars.left, bars.top, bars.right, 0)
      nav.setPadding(0, 0, 0, bars.bottom)
      insets
    }
    setContentView(root)
    // Dark status bar icons on light surfaces, light icons in dark mode.
    val night = (getResources.getConfiguration.uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
      android.content.res.Configuration.UI_MODE_NIGHT_YES
    getWindow.getInsetsController.setSystemBarsAppearance(
      if night then 0 else android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
      android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
    )

    getOnBackPressedDispatcher.addCallback(this, new OnBackPressedCallback(true):
      override def handleOnBackPressed(): Unit =
        if current.exists(_.holdsBack) then ()
        else if stack.nonEmpty && !current.exists(_.isInstanceOf[OnboardingScreen]) then pop()
        else if stack.isEmpty && tabId != MainActivity.TabMap then nav.setSelectedItemId(MainActivity.TabMap)
        else
          setEnabled(false)
          getOnBackPressedDispatcher.onBackPressed()
          setEnabled(true)
    )

    // Debug builds: `am start ... --ez ashidori.sim true` seeds a simulated day
    // (yesterday and today) for UI checks on emulators.
    val debuggable = (getApplicationInfo.flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    // Debug builds: `--es ashidori.syncUrl http://localhost:8787 --es ashidori.syncCode CODE`
    // pairs with a local dev server, creates a key and syncs, for end-to-end
    // tests. Secrets are logged only because this is a debug-only test hook.
    if debuggable then
      for url <- Option(getIntent.getStringExtra("ashidori.syncUrl")); code <- Option(getIntent.getStringExtra("ashidori.syncCode")) do
        AshidoriApp.io.execute { () =>
          try
            import net.sksat.ashidori.sync.*
            val id = Registration.registerBlocking(url, "pair", code, "emulator")
            val key = ashidori.core.sync.Crypto.newMasterKey()
            if !SyncConfig.confirmKey(key, SyncConfig.registration) then throw IllegalStateException("key not set")
            Log.i(s"debug sync paired device=$id token=${SyncConfig.token.getOrElse("")} recovery=${ashidori.core.sync.RecoveryCode.encode(key)}")
            val sent = SyncLock.run(SyncRun.current().fold(0)(Uploader.uploadSmall))
            Log.i(s"debug sync uploaded batches=$sent")
          catch case e: Exception => Log.e("debug sync failed", e)
        }
    if debuggable then debugDownloads(getIntent)
    if debuggable && getIntent.getBooleanExtra("ashidori.sim", false) then
      AshidoriApp.io.execute { () =>
        val today = LocalDate.now(AshidoriApp.zone)
        // `--ei ashidori.simDays N` seeds N days back: weekdays commute, weekends out, a trip now and then.
        val n = getIntent.getIntExtra("ashidori.simDays", 2)
        // `--es ashidori.simGap 08:00-10:30` leaves a commute day without a
        // record then (記録なし): `--es ashidori.simGapDate 2026-11-12`, else yesterday.
        val gap = Option(getIntent.getStringExtra("ashidori.simGap")).map(_.split("-").map(java.time.LocalTime.parse))
        val gapDay = Option(getIntent.getStringExtra("ashidori.simGapDate")).map(LocalDate.parse).getOrElse(today.minusDays(1))
        def inGap(d: LocalDate, t: Long) = d == gapDay && gap.exists { g =>
          val lt = java.time.Instant.ofEpochMilli(t).atZone(AshidoriApp.zone).toLocalTime
          !lt.isBefore(g(0)) && lt.isBefore(g(1))
        }
        // `--ez ashidori.simReset true` removes simulated data seeded before.
        if getIntent.getBooleanExtra("ashidori.simReset", false) then AshidoriApp.db.deleteSimulated()
        import ashidori.core.sim.Scenarios
        val days = (n - 1 to 0 by -1).filter(_ % 9 != 4).map(i => (i, today.minusDays(i)))
        val extra = if gap.isDefined && !days.exists(_._2 == gapDay) then Seq((0, gapDay)) else Nil
        for (i, d) <- days ++ extra do
          val sc =
            if d == gapDay && gap.isDefined then Scenarios.commute(d, i)
            else if i % 23 == 6 then Scenarios.flight(d, i)
            else if d.getDayOfWeek.getValue >= 6 then Scenarios.weekend(d, i)
            else Scenarios.commute(d, i)
          val out = ashidori.core.sim.TrajectorySimulator.run(sc)
          val now = System.currentTimeMillis()
          AshidoriApp.db.insertFixes(out.fixes.filter(f => f.time < now && !inGap(d, f.time)).map(_.copy(provider = "sim")))
          AshidoriApp.db.insertMotion(out.motion.filter(m => m.start < now && !inGap(d, m.start)), "sim")
        TimelineRepo.invalidate()
        runOnUiThread(() => current.foreach(_.onShow()))
      }

    unobserveStatus = LoggerState.observe(() => updateStatusChip())
    updateStatusChip()
    net.sksat.ashidori.sync.SyncScheduler.schedule(this)

    // A recreated activity does not open its launching link again.
    val fresh = savedInstanceState == null
    if !Settings.onboarded then
      push(OnboardingScreen(this, permissionsOnly = false, onFinish = () => finishOnboarding()))
      if fresh then handleIntent(getIntent)
    else
      // Recreated: the tab that was open.
      val tab = Option(savedInstanceState).map(_.getInt(MainActivity.StateTab, MainActivity.TabMap))
        .filter(tabs.contains).getOrElse(MainActivity.TabMap)
      // Recreated: the screens that were over the tab, and where each was
      // scrolled to. The tab under them is not shown before they are left.
      val pushed = Option(savedInstanceState).flatMap(b => Option(b.getString(MainActivity.StateStack)))
        .toVector.flatMap(NavState.decode(_, DayTrack.today))
      reopening = pushed.nonEmpty
      nav.setSelectedItemId(tab)
      reopening = false
      for e <- pushed do
        val s = reopen(e.screen)
        stack.push(s)
        if e.scroll > 0 then scrollY(s) = e.scroll
      stack.headOption.foreach(show)
      if fresh then
        handleIntent(getIntent)
        if debuggable then debugDay(getIntent)

  override def onNewIntent(intent: Intent): Unit =
    super.onNewIntent(intent)
    if AshidoriApp.newerDatabase.isDefined then return
    if BasemapDownload.debuggable then debugDownloads(intent)
    handleIntent(intent)
    if BasemapDownload.debuggable then debugDay(intent)

  /** Debug builds: `--es ashidori.date 2026-11-12` opens that day over the tab. */
  private def debugDay(intent: Intent): Unit =
    Option(intent.getStringExtra("ashidori.date")).foreach { d =>
      clearStack()
      openDay(LocalDate.parse(d))
    }

  /** A registration link that arrived during onboarding, opened when it ends. */
  private var pendingLink: Option[String] = None

  /** Debug builds: the offline basemap and venue index without a release
    * (also when the intent reaches a running activity).
    *   --es ashidori.basemapUrl http://10.0.2.2:8000  download <url>/<pinned file> ("" = pinned sources)
    *   --ez ashidori.basemapImport true                install <external files>/basemap/<pinned file>
    *   --es ashidori.venuesUrl, --ez ashidori.venuesImport   the same for the venue index (venues/)
    * Either way the archive must match the pin (app/src/main/assets/{basemap,venues}-pin.json).
    * For screenshots, to a running activity:
    *   --es ashidori.mapAt 35.6812,139.7671,16         every open map's camera there (lat,lon,zoom)
    *   --es ashidori.here 35.6812,139.7671             the current position, as a fix of the logger now
    */
  private def debugDownloads(intent: Intent): Unit =
    Option(intent.getStringExtra("ashidori.basemapUrl")).foreach { u =>
      BasemapDownload.debugUrl = u
      if u.trim.nonEmpty then BasemapDownload.start(this, allowMetered = true)
    }
    if intent.getBooleanExtra("ashidori.basemapImport", false) then
      Basemap.pin.foreach(p => BasemapDownload.importFile(this, java.io.File(getExternalFilesDir(null), s"basemap/${p.file}")))
    Option(intent.getStringExtra("ashidori.venuesUrl")).foreach { u =>
      VenueDownload.debugUrl = u
      if u.trim.nonEmpty then VenueDownload.start(this, allowMetered = true)
    }
    if intent.getBooleanExtra("ashidori.venuesImport", false) then
      VenueData.pin.foreach(p => VenueDownload.importFile(this, java.io.File(getExternalFilesDir(null), s"venues/${p.file}")))
    Option(intent.getStringExtra("ashidori.mapAt")).flatMap(s => scala.util.Try(s.split(",").map(_.trim.toDouble)).toOption)
      .collect { case Array(lat, lon, zoom) => maps.foreach(_.moveTo(ashidori.core.LatLng(lat, lon), zoom)) }
    // `--es ashidori.here 35.6377,139.7922`: the current position as if the logger had it now (not stored).
    Option(intent.getStringExtra("ashidori.here")).flatMap(s => scala.util.Try(s.split(",").map(_.trim.toDouble)).toOption)
      .collect { case Array(lat, lon) => LoggerState.lastFix = Some(ashidori.core.Fix(System.currentTimeMillis(), lat, lon, 10f, provider = "debug")) }

  private def handleIntent(intent: Intent): Unit =
    if intent.getBooleanExtra(MainActivity.ExtraOpenDiagnostics, false) && Settings.onboarded then
      intent.removeExtra(MainActivity.ExtraOpenDiagnostics)
      openDiagnostics()
    if intent.getBooleanExtra(MainActivity.ExtraOpenLogger, false) && Settings.onboarded then
      clearStack()
      nav.setSelectedItemId(MainActivity.TabLogger)
      // The notification's 停止: the same confirmation as the stop button.
      if intent.getBooleanExtra(MainActivity.ExtraConfirmStop, false) then
        intent.removeExtra(MainActivity.ExtraConfirmStop)
        tabs.get(MainActivity.TabLogger).collect { case l: LoggerScreen => l }.foreach(_.confirmStop())
    if intent.getAction == Intent.ACTION_VIEW then
      Option(intent.getDataString).foreach { data =>
        if Settings.onboarded then openPairLink(data) else pendingLink = Some(data)
      }

  /** Opens the sync setup with a registration link's server and code filled
    * in (see [[SyncSettingsScreen]]); the user confirms before anything is sent.
    */
  private def openPairLink(data: String): Unit =
    val debuggable = (getApplicationInfo.flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    ashidori.core.sync.PairLink.parse(data, allowHttp = debuggable) match
      case None =>
        android.widget.Toast.makeText(this, "登録リンクの形式が正しくありません", android.widget.Toast.LENGTH_LONG).show()
      case Some(link) =>
        clearStack()
        if tabId == MainActivity.TabSettings then show(tabs(tabId)) else nav.setSelectedItemId(MainActivity.TabSettings)
        push(SyncSettingsScreen(this, Some(link)))

  /** 設定 › 端末診断, from an alert notification. */
  private def openDiagnostics(): Unit =
    clearStack()
    if tabId == MainActivity.TabSettings then show(tabs(tabId)) else nav.setSelectedItemId(MainActivity.TabSettings)
    push(DiagnosticsScreen(this))

  private def finishOnboarding(): Unit =
    Settings.onboarded = true
    clearStack()
    tabId = MainActivity.TabMap
    nav.setSelectedItemId(MainActivity.TabMap)
    show(tabs(MainActivity.TabMap))
    pendingLink.foreach(openPairLink)
    pendingLink = None

  private var unobserveStatus: () => Unit = () => ()
  private def updateStatusChip(): Unit =
    val badge = nav.getOrCreateBadge(MainActivity.TabLogger)
    badge.setVisible(!LoggerState.running)
    badge.setBackgroundColor(color(attr.error))

  // --- navigation ----------------------------------------------------------------------

  def push(s: Screen): Unit =
    stack.push(s)
    show(s)

  def pop(): Unit =
    if stack.nonEmpty then
      val s = stack.pop()
      s.onHide()
      current = None
      close(s)
      show(if stack.nonEmpty then stack.top else tabs(tabId))

  /** The screen shown now. */
  def currentScreen: Option[Screen] = current

  /** A pushed screen left for good. */
  private def close(s: Screen): Unit =
    covered.remove(s).foreach((dialog, _) => dialog.dismiss())
    scrollY -= s
    s.onDestroy()

  /** Leaves every pushed screen, to show a tab next. */
  private def clearStack(): Unit =
    if stack.nonEmpty then
      current.foreach(_.onHide())
      current = None
      val left = stack.toList
      stack.clear()
      left.foreach(close)
    // A sheet kept for the way back does not come up on a later visit of its tab.
    covered.values.foreach((dialog, _) => dialog.dismiss())
    covered.clear()

  private def reopen(s: PushedScreen): Screen = s match
    case d: PushedScreen.Day    => DayScreen(this, d)
    case p: PushedScreen.Period => PeriodScreen(this, p)
    case PushedScreen.Search(q) => SearchScreen(this, Some(q))

  /** `s` is the screen shown now (the same instance). */
  def showing(s: Screen): Boolean = current.exists(_ eq s)

  def openSearch(): Unit = push(SearchScreen(this))

  /** Week / month / year summary, over the current screen. */
  def openPeriod(span: Span, d: LocalDate): Unit = push(PeriodScreen(this, PushedScreen.Period(span.toString, d)))

  /** 「1日の記録」 of `d`, over the current screen (from the feed, a period, places, search). */
  def openDay(d: LocalDate): Unit = push(DayScreen(this, PushedScreen.Day(d)))

  /** [[openDay]] with an item of its list selected (`key`: [[DayItem.key]]):
    * the sheet half raised, so that the item and what can be done with it show.
    */
  def openDay(d: LocalDate, key: String): Unit =
    push(DayScreen(this, PushedScreen.Day(d, SheetHeight.Half, Some(key))))

  /** Sheets put away while a day opened from them is shown, by the screen
    * they are over, with what to do when they are back.
    */
  private val covered = mutable.Map.empty[Screen, (android.app.Dialog, () => Unit)]

  /** [[openDay]] from a sheet over the current screen: back returns to the
    * sheet, as it was. The day already shown under the sheet is not opened
    * again: the sheet closes.
    */
  def openDayFrom(dialog: android.app.Dialog, d: LocalDate, returned: () => Unit): Unit =
    current.foreach {
      case s: DayScreen if s.shows(d) => dialog.dismiss()
      case s =>
        dialog.hide()
        covered(s) = (dialog, returned)
        openDay(d)
    }

  /** The record was edited by a screen that is not shown any more (取り消し on
    * the snackbar after leaving it): the one shown brings itself up to date.
    */
  def recordEdited(): Unit = current.foreach(_.onShow())

  /** The app is in the foreground (something is seen of it). */
  def inForeground: Boolean = getLifecycle.getCurrentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)

  private def show(s: Screen): Unit =
    current.filterNot(_ eq s).foreach { old =>
      scrollY(old) = scrolled(old)
      old.onHide()
    }
    screenHost.removeAllViews()
    Option(s.view.getParent).foreach(_.asInstanceOf[ViewGroup].removeView(s.view))
    screenHost.addView(s.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    current = Some(s)
    val pushed = stack.nonEmpty
    val onboarding = s.isInstanceOf[OnboardingScreen]
    // The top bar is only for pushed pages (title and back); tab roots use the full height.
    toolbar.setVisibility(if onboarding || !pushed then View.GONE else View.VISIBLE)
    nav.setVisibility(if pushed then View.GONE else View.VISIBLE)
    bar.foreach(toolbar.removeView)
    bar = None
    if pushed then
      toolbar.setNavigationIcon(R.drawable.ic_arrow_back)
      toolbar.setNavigationContentDescription("戻る")
      toolbar.setTitle(if s.bar.isDefined then "" else s.title)
      // After the back button, also for TalkBack.
      bar = s.bar
      bar.foreach { v =>
        val lp = Toolbar.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL)
        toolbar.addView(v, lp)
      }
    else
      toolbar.setNavigationIcon(null)
      // Tab roots: the bottom bar already says where you are.
      toolbar.setTitle("")
    s.onShow()
    // The sheet a day was opened from, again.
    covered.remove(s).foreach { (dialog, returned) =>
      dialog.show()
      returned()
    }
    // Screens stay alive across tab switches, but a re-attached scroll view
    // may come back at the top: put it back where the user left it (unless
    // the screen started over in onShow, see forgetScroll).
    for y <- scrollY.remove(s) if y > 0; v <- MainActivity.scroller(s.view) do restoreScroll(v, y)

  /** The current screen's own view in the top bar ([[Screen.bar]]). */
  private var bar: Option[View] = None

  def registerMap(m: TrackMap): Unit = maps += m
  /** A map destroyed before the activity (the venue picker's). */
  def unregisterMap(m: TrackMap): Unit = maps -= m

  /** Scroll position of each hidden screen's main scroll view. */
  private val scrollY = mutable.Map.empty[Screen, Int]

  /** The position the current screen is still to be put back to. */
  private var returning: Option[(Screen, Int)] = None

  /** Where `s` is scrolled to; one not yet back where it was, that position. */
  private def scrolled(s: Screen): Int =
    returning.collect { case (r, y) if r eq s => y }.orElse(scrollY.get(s))
      .getOrElse(MainActivity.scroller(s.view).fold(0)(_.getScrollY))

  /** `s` shows new content from the top: do not restore its old position. */
  def forgetScroll(s: Screen): Unit =
    scrollY -= s
    returning = returning.filterNot(_._1 eq s)

  /** Scrolls `v` to `y`, again on each layout until its content is tall
    * enough (content loaded on showing, e.g. a period's totals, may take a
    * moment); gives up when the user touches the screen first, or leaves it.
    */
  private def restoreScroll(v: View, y: Int): Unit =
    val since = touches
    val screen = current
    returning = screen.map(_ -> y)
    def done(): Unit = returning = returning.filterNot((s, _) => screen.contains(s))
    val obs = v.getViewTreeObserver
    // Only once the content reaches that far; never a clamped part-way position.
    def reaches = v match
      case g: ViewGroup if g.getChildCount > 0 => g.getChildAt(0).getHeight - v.getHeight >= y
      case _                                   => false
    lazy val listener: android.view.ViewTreeObserver.OnGlobalLayoutListener = () =>
      val live = touches == since && current == screen && returning.nonEmpty
      val ok = live && reaches
      if ok then v.scrollTo(0, y)
      if ok || !live then
        done()
        if obs.isAlive then obs.removeOnGlobalLayoutListener(listener)
        v.getViewTreeObserver.removeOnGlobalLayoutListener(listener)
    obs.addOnGlobalLayoutListener(listener)
    v.post(() => if touches == since && returning.nonEmpty && reaches then { v.scrollTo(0, y); done() })

  /** Touches of the screen so far ([[restoreScroll]]). */
  private var touches = 0
  override def dispatchTouchEvent(e: android.view.MotionEvent): Boolean =
    if e.getActionMasked == android.view.MotionEvent.ACTION_DOWN then touches += 1
    super.dispatchTouchEvent(e)

  /** A pushed screen whose title depends on its state calls this when it changes. */
  def updateTitle(): Unit = if stack.nonEmpty then current.foreach(s => toolbar.setTitle(s.title))

  override def onStart(): Unit =
    super.onStart()
    maps.foreach(_.onStart())
  override def onResume(): Unit =
    super.onResume()
    if AshidoriApp.newerDatabase.isDefined then return
    // Resume logging after an app update, a force stop, or a stop the
    // background could not recover from (the "記録停止"
    // notification leads here). On every resume, not only in onCreate: the
    // activity may have outlived the service.
    // The same permission check as the service: approximate location suffices.
    if Settings.onboarded && Settings.loggingEnabled && !LoggerState.running && LoggerService.hasLocationPermission(this) then
      LoggerService.send(this, LoggerService.ActionStart)
    AshidoriApp.io.execute(() => LifeLog.checkState("アプリを表示"))
    maps.foreach(_.onResume())
    current.foreach(_.onShow())
  override def onPause(): Unit =
    maps.foreach(_.onPause())
    super.onPause()
  override def onStop(): Unit =
    // Out of sight: no day map renders until the feed is shown (onResume).
    DayMap.hold()
    maps.foreach(_.onStop())
    super.onStop()
  override def onLowMemory(): Unit =
    super.onLowMemory()
    maps.foreach(_.onLowMemory())
  override def onSaveInstanceState(out: Bundle): Unit =
    super.onSaveInstanceState(out)
    out.putInt(MainActivity.StateTab, tabId)
    // The map tab has no list of its own to scroll.
    for (id, screen) <- tabs if id != MainActivity.TabMap; y = scrolled(screen) if y > 0 do
      out.putInt(MainActivity.StateScroll + id, y)
    out.putString(MainActivity.StateStack,
      NavState.encode(NavState.keep(stack.reverseIterator.map(s => s.saved.map(NavState.Entry(_, scrolled(s)))).toSeq)))
    tabs.values.foreach {
      case m: MapScreen  => m.saveState(out)
      case f: FeedScreen => f.saveState(out)
      case _             => ()
    }
  override def onDestroy(): Unit =
    unobserveStatus()
    current.foreach(_.onHide())
    covered.values.foreach((dialog, _) => dialog.dismiss())
    stack.foreach(_.onDestroy())
    tabs.values.foreach(_.onDestroy())
    maps.toList.foreach(_.onDestroy())
    super.onDestroy()

  // --- shared actions ------------------------------------------------------------------------

  def shareFile(f: File): Unit =
    val uri = FileProvider.getUriForFile(this, s"$getPackageName.files", f)
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    startActivity(Intent.createChooser(send, f.getName))

object MainActivity:
  /** Intent extra: open the recording screen (from the notification). */
  val ExtraOpenLogger = "ashidori.openLogger"
  /** With [[ExtraOpenLogger]]: ask to stop recording (the notification's 停止). */
  val ExtraConfirmStop = "ashidori.confirmStop"
  /** From an alert notification: 設定 › 端末診断. */
  val ExtraOpenDiagnostics = "ashidori.openDiagnostics"
  val TabMap = 1
  val TabFeed = 2
  val TabLogger = 4
  val TabSettings = 5
  private val StateTab = "tab"
  /** The pushed screens ([[NavState]]). */
  private val StateStack = "stack"
  /** Prefix of a tab's scroll position, followed by its tab id. */
  private val StateScroll = "scroll."

  /** A screen's main vertical scroll view: the first one in its tree. */
  private def scroller(v: View): Option[View] = v match
    case _: android.widget.ScrollView | _: androidx.core.widget.NestedScrollView => Some(v)
    case g: ViewGroup => (0 until g.getChildCount).iterator.map(g.getChildAt).flatMap(scroller).nextOption()
    case _ => None
  val RequiredPermissions: Seq[String] = Seq(
    Manifest.permission.ACCESS_FINE_LOCATION,
    Manifest.permission.POST_NOTIFICATIONS,
    Manifest.permission.ACTIVITY_RECOGNITION
  )
