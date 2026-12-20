package com.weiqi.app
import com.weiqi.app.WeiqiApp

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.ViewCompat
import androidx.lifecycle.lifecycleScope
import com.weiqi.app.debug.DebugBridge
import com.weiqi.app.debug.FilePickerDiagnostics
import com.weiqi.app.geckoview.GeckoViewDelegateCallbacks
import com.weiqi.app.geckoview.GeckoViewDelegateHandler
import com.weiqi.app.sniffer.SnifferManager
import com.weiqi.app.task.TaskStore
import com.weiqi.app.task.TaskNotifier
import com.weiqi.app.task.TaskManager
import com.weiqi.app.ui.UIHelper
import java.io.File
import com.weiqi.app.util.Logger
import com.weiqi.app.bridge.TaskBridgeHandler
import com.weiqi.app.bridge.DebugBridgeHandler
import com.weiqi.app.bridge.ClipboardBridgeHandler
import com.weiqi.app.bridge.ConsoleBridgeHandler
import com.weiqi.app.bridge.SnifferBridgeHandler
import com.weiqi.app.bridge.FileBridgeHandler
import com.weiqi.app.bridge.ConfigBridgeHandler
import com.weiqi.app.bridge.PrintBridgeHandler
import com.weiqi.app.bridge.MiniAppThemeBridgeHandler
import com.weiqi.app.katago.KataGoBridgeHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoView

object AppStateManager {
    @Volatile
    var isInForeground: Boolean = false
        private set
    
    @Volatile
    var currentUrl: String? = null
        private set
    
    fun setForeground(isForeground: Boolean) {
        isInForeground = isForeground
    }
    
    fun setCurrentUrl(url: String?) {
        currentUrl = url
    }
    
    fun shouldSendNotification(): Boolean {
        if (!isInForeground) {
            return true
        }
        
        val url = currentUrl ?: return true
        val isAssistantPage = url.contains("assistant")
        
        return !isAssistantPage
    }
}

class MainActivity : AppCompatActivity(), GeckoViewDelegateCallbacks, GeckoView.ActivityContextDelegate {

    private lateinit var geckoView: GeckoView
    private lateinit var assetServer: AssetServer
    private lateinit var promptHandler: PromptHandler
    private lateinit var uiHelper: UIHelper
    
    private var geckoRuntime: GeckoRuntime? = null
    private var geckoSession: GeckoSession? = null
    private var canGoBack = false
    private var isDestroyed = false
    
    private var snifferManager: SnifferManager? = null
    internal val debugBridge by lazy { DebugBridge(this) }

    fun getSnifferManager(): SnifferManager? = snifferManager
    private lateinit var delegateHandler: GeckoViewDelegateHandler
    
    private lateinit var taskManager: TaskManager
    
    private var pendingSgfFile: File? = null
    private var pendingPdfFile: File? = null
    private var pendingSharedText: String? = null

    private var lastLoadedUrl: String? = null

    // 系统文件选择器会短暂覆盖 Activity。返回时 GeckoView 的 Surface 生命周期
    // 会自行恢复；此时不能再次 release/setSession，否则可能中断页面内 WebRTC。
    private var externalFilePickerLaunchPending = false
    private var skipNextResumeSessionRebind = false
    private var filePickerPriorityActive = false
    private var filePickerResultReceived = false
    private var filePickerActivityResumed = false

    fun markExternalFilePickerLaunch(source: String = "unknown"): Unit {
        // 在调用 startActivityForResult 前就设置，不能依赖 onPause/onActivityResult
        // 的相对顺序；部分系统文件选择器会先触发 onResume 再派发结果回调。
        externalFilePickerLaunchPending = true
        skipNextResumeSessionRebind = true
        filePickerPriorityActive = true
        filePickerResultReceived = false
        filePickerActivityResumed = false
        geckoSession?.setPriorityHint(GeckoSession.PRIORITY_HIGH)
        FilePickerDiagnostics.begin(this, source, geckoSession?.isOpen == true)
        FilePickerDiagnostics.record("picker.priority.high", "reason=external_picker source=$source")
        Logger.i(TAG, "External file picker launch requested: source=$source")
    }

    fun clearExternalFilePickerLaunch(): Unit {
        externalFilePickerLaunchPending = false
        skipNextResumeSessionRebind = false
        resetFilePickerPriority("launch_failed")
    }

    private fun finishFilePickerPriorityIfReady() {
        if (!filePickerPriorityActive || !filePickerResultReceived || !filePickerActivityResumed) return
        resetFilePickerPriority("picker_returned")
    }

    private fun resetFilePickerPriority(reason: String) {
        if (!filePickerPriorityActive) return
        geckoSession?.setPriorityHint(GeckoSession.PRIORITY_DEFAULT)
        FilePickerDiagnostics.record("picker.priority.default", "reason=$reason")
        filePickerPriorityActive = false
        filePickerResultReceived = false
        filePickerActivityResumed = false
        FilePickerDiagnostics.finish(reason)
    }

    companion object {
        private const val TAG = "MainActivity"
        private val SERVER_URL: String get() = AppConfig.localServerUrl
        private val HOME_URL: String get() = AppConfig.homeUrl
        private const val KEY_LAST_URL = "lastLoadedUrl"
        // 兜底背景色：compositor 未及时出图时透出此色，避免黑屏
        private val FALLBACK_COLOR = Color.parseColor("#FFFFFF")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        lastLoadedUrl = savedInstanceState?.getString(KEY_LAST_URL)

        setupFullScreen()
        
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
            window.attributes.layoutInDisplayCutoutMode =
                android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }

        setContentView(R.layout.activity_main)

        geckoView = findViewById(R.id.geckoView)
        // C) 非透明兜底色：Surface 尚未出图时透出白色而非黑屏
        geckoView.setBackgroundColor(FALLBACK_COLOR)
        
        initTaskManager()
        
        uiHelper = UIHelper(this)
        promptHandler = PromptHandler(this, lifecycleScope, taskManager)
        delegateHandler = GeckoViewDelegateHandler(this)
        
        registerBridgeHandlers()

        if (!setupGeckoView()) {
            uiHelper.showError("GeckoView 初始化失败，请重启应用")
            return
        }

        setupKeyboardInsetsListener()

        handleSgfIntent(intent)
        handlePdfIntent(intent)
        
        handleNotificationIntent(intent)

        lifecycleScope.launch {
            startServerAndLoadPage()
        }
    }
    
    private fun initTaskManager() {
        taskManager = TaskManager(applicationContext)
        Logger.i(TAG, "TaskManager initialized")
    }
    
    private fun registerBridgeHandlers() {
        promptHandler.register(TaskBridgeHandler(this, lifecycleScope, taskManager))
        promptHandler.register(DebugBridgeHandler(this))
        promptHandler.register(FileBridgeHandler(this, lifecycleScope))
        promptHandler.register(SnifferBridgeHandler(this))
        promptHandler.register(ConsoleBridgeHandler(this))
        promptHandler.register(ClipboardBridgeHandler(this))
        promptHandler.register(KataGoBridgeHandler(this, lifecycleScope))
        promptHandler.register(ConfigBridgeHandler(this))
        promptHandler.register(PrintBridgeHandler(this))
        promptHandler.register(MiniAppThemeBridgeHandler(this))
        Logger.i(TAG, "BridgeHandlers registered")
    }

    /** 由小程序主题同步状态栏图标明暗。 */
    fun applyMiniAppStatusBarTheme(iconStyle: String?) {
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = iconStyle == "dark"
        Logger.i(TAG, "Mini-app status bar icon style: ${iconStyle ?: "default"}")
    }

    /** 离开小程序运行页后恢复宿主默认的白色状态栏图标。 */
    override fun restoreHostStatusBarTheme() {
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = false
        Logger.i(TAG, "Restored host status bar icon style: light")
    }

    @Suppress("DEPRECATION")
    private fun setupFullScreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)

        @Suppress("DEPRECATION")
        window.statusBarColor = Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.TRANSPARENT

        val insetsController = WindowCompat.getInsetsController(window, window.decorView)
        insetsController.isAppearanceLightStatusBars = false
        insetsController.isAppearanceLightNavigationBars = false
    }

    private var lastKeyboardHeight = 0
    private var pendingDetailUrl: String? = null

    private fun setupKeyboardInsetsListener() {
        val density = resources.displayMetrics.density

        val contentView = findViewById<android.view.View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(contentView) { _, insets ->
            val imeHeight = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            val navHeight = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom

            val keyboardPx = maxOf(0, imeHeight - navHeight)
            val cssKeyboard = (keyboardPx / density).toInt()
            if (cssKeyboard != lastKeyboardHeight) {
                lastKeyboardHeight = cssKeyboard
                injectKeyboardHeight(cssKeyboard)
            }

            // ★ 让 GeckoView 视口真正缩小 —— 本次问题的根因所在
            // Manifest 已声明 adjustResize，但 enterImmersiveMode() 让 Activity 处于
            // edge-to-edge（隐藏系统栏 + fitsSystemWindows=false），此模式下框架不再
            // 自动调整窗口，adjustResize 形同无效；GeckoView 高度始终是全屏，
            // 于是 window.innerHeight / 100dvh 永远是过期的全屏值（实测恒为 1045）。
            // 这里手动把 IME inset 作为底部 padding 施加给内容容器，
            // 视图缩小后 innerHeight 自然变为 (全高 - 键盘高)，100dvh 才可信。
            contentView.setPadding(0, 0, 0, keyboardPx)

            insets
        }
    }

    private fun injectKeyboardHeight(cssPx: Int) {
        geckoSession?.let { session ->
            val js = "if(window.onKeyboardHeightChange)window.onKeyboardHeightChange($cssPx)"
            session.loadUri("javascript:$js")
        }
    }

    /**
     * 把当前键盘高度重新推给页面（跳过 [setupKeyboardInsetsListener] 的去重判断）
     *
     * 背景：/store clear 走 prompt('debug:refresh') → loadUri 重载页面。
     * 重载全程键盘都没收起，lastKeyboardHeight 一直是同一个值，
     * `cssKeyboard != lastKeyboardHeight` 不成立 → 新页面收不到任何键盘注入。
     * 页面于是退回 CSS 100dvh，而 GeckoView 重载后 100dvh 会报过期的全屏值
     * （实测 innerHeight=1045 / 可视区仅 780），输入框被渲染到软键盘下方，
     * 需要下滑约一个键盘高才看得见。
     *
     * 前端 assistant/index.html 里也有加载后的自检兜底，这里是从本源补推。
     */
    fun reapplyKeyboardHeight() {
        val kb = lastKeyboardHeight
        if (kb > 0) {
            Logger.i(TAG, "reapplyKeyboardHeight: kb=$kb -> reloaded page")
            injectKeyboardHeight(kb)
        }
    }
    
    fun sendToWeb(message: String) {
        geckoSession?.let { session ->
            val js = "if(window.onTaskComplete)window.onTaskComplete('$message')"
            session.loadUri("javascript:$js")
        }
    }
    
    internal fun injectTaskBridge() {
        Logger.i(TAG, "injectTaskBridge() called, geckoSession=$geckoSession")
        geckoSession?.let { session ->
            val js = "if(!window.TaskBridge){window.TaskBridge={submitTask:function(t,p,o){var r=prompt('task:submit:'+JSON.stringify({type:t,params:p||{},pageUrl:o?.pageUrl||'',schedule:o?.schedule||''}));try{return JSON.parse(r)}catch(e){return{error:r}}},getStatus:function(i){var r=prompt('task:status:'+i);try{return JSON.parse(r)}catch(e){return{error:r}}},cancelTask:function(i){var r=prompt('task:cancel:'+i);try{return JSON.parse(r)}catch(e){return{error:r}}},getCompletedTasks:function(){var r=prompt('task:listCompleted:');try{return JSON.parse(r)}catch(e){return[]}},deleteTask:function(i){var r=prompt('task:delete:'+i);try{return JSON.parse(r)}catch(e){return{error:r}}}};console.log('TaskBridge injected')}"
            session.loadUri("javascript:$js")
            Logger.i(TAG, "TaskBridge JavaScript injected")
        }
    }
    
    internal fun injectDebugBridge() {
        Logger.i(TAG, "injectDebugBridge() called, geckoSession=$geckoSession")
        geckoSession?.let { session ->
            val js = "if(!window.DebugBridge){window.DebugBridge={getFilesDir:function(){return prompt('debug:getFilesDir')},getCacheDir:function(){return prompt('debug:getCacheDir')},getFileSize:function(p){return prompt('debug:getFileSize:'+p)},clearCache:function(){return prompt('debug:clearCache')},getGeckoStorageSize:function(){return prompt('debug:getGeckoStorageSize')},refresh:function(){return prompt('debug:refresh')}};console.log('DebugBridge injected')}"
            Logger.i(TAG, "DebugBridge JavaScript injected")
        }
    }

    private fun handlePdfIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_VIEW) {
            val uri = intent.data
            if (uri != null) {
                val fileName = uri.lastPathSegment ?: "pdf_${System.currentTimeMillis()}.pdf"
                if (fileName.endsWith(".pdf", ignoreCase = true)) {
                    try {
                        pendingPdfFile = copyPdfToCache(uri)
                        Logger.i(TAG, "Pending PDF file: ${pendingPdfFile?.path}")
                    } catch (e: Exception) {
                        Logger.e(TAG, "Failed to open PDF file", e)
                        uiHelper.showError("Cannot open PDF file")
                    }
                }
            }
        }
    }

    private fun copyPdfToCache(uri: Uri): File {
        val pdfCacheDir = File(cacheDir, "pdf-cache")
        if (!pdfCacheDir.exists()) {
            pdfCacheDir.mkdirs()
        }

        val fileName = uri.lastPathSegment ?: "pdf_${System.currentTimeMillis()}.pdf"
        val safeName = if (fileName.endsWith(".pdf", ignoreCase = true)) fileName else "${fileName}.pdf"
        val cacheFile = File(pdfCacheDir, safeName)

        contentResolver.openInputStream(uri)?.use { input ->
            cacheFile.outputStream().use { output ->
                input.copyTo(output)
            }
        } ?: throw Exception("Cannot open file: $uri")

        return cacheFile
    }

    private fun handleNotificationIntent(intent: Intent?) {
        val detailUrl = intent?.getStringExtra("detailUrl")
        
        if (detailUrl != null && detailUrl.isNotEmpty()) {
            pendingDetailUrl = if (detailUrl.startsWith("http")) {
                detailUrl
            } else {
                "$SERVER_URL$detailUrl"
            }
            
            Logger.i(TAG, "Pending detail URL from notification: $pendingDetailUrl")
        }
    }

    private fun handleSgfIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_VIEW) {
            val uri = intent.data
            if (uri != null) {
                try {
                    pendingSgfFile = copySgfToCache(uri)
                } catch (e: Exception) {
                    Logger.e(TAG, "Failed to open SGF file", e)
                    uiHelper.showError("Cannot open file")
                }
            }
        } else if (intent?.action == Intent.ACTION_SEND) {
            if (intent.type == "text/plain") {
                val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
                if (sharedText != null && sharedText.isNotEmpty()) {
                    pendingSharedText = sharedText
                }
            }
        }
    }

    private fun copySgfToCache(uri: Uri): File {
        val sgfCacheDir = File(cacheDir, "sgf-cache")
        if (!sgfCacheDir.exists()) {
            sgfCacheDir.mkdirs()
        }

        val fileName = "sgf_${System.currentTimeMillis()}.sgf"
        val cacheFile = File(sgfCacheDir, fileName)

        contentResolver.openInputStream(uri)?.use { input ->
            cacheFile.outputStream().use { output ->
                input.copyTo(output)
            }
        } ?: throw Exception("Cannot open file: $uri")

        return cacheFile
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleSgfIntent(intent)
        handlePdfIntent(intent)
        
        handleNotificationIntent(intent)
        
        // 如果有 pendingDetailUrl，立即加载页面
        val url = pendingDetailUrl
        if (url != null) {
            geckoSession?.loadUri(url)
            lastLoadedUrl = url
            pendingDetailUrl = null
        }
        
        if (pendingSgfFile != null) {
            loadSgfFile(pendingSgfFile!!)
        }
        
        if (pendingPdfFile != null) {
            loadPdfFile(pendingPdfFile!!)
        }
        
        if (pendingSharedText != null) {
            sendTextToAssistant(pendingSharedText!!)
        }
    }

    private fun loadSgfFile(sgfFile: File) {
        try {
            val sgfContent = sgfFile.readText()
            geckoSession?.loadUri(HOME_URL)
            
            Handler(Looper.getMainLooper()).postDelayed({
                sendSgfToAssistant(sgfContent, sgfFile.name)
            }, 2000)
            
            pendingSgfFile = null
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to load SGF file", e)
            uiHelper.showError("Cannot read file")
        }
    }

    private fun sendSgfToAssistant(sgfContent: String, fileName: String) {
        try {
            val encodedSgf = android.util.Base64.encodeToString(
                sgfContent.toByteArray(Charsets.UTF_8),
                android.util.Base64.NO_WRAP
            )
            
            val encodedFileName = android.util.Base64.encodeToString(
                fileName.toByteArray(Charsets.UTF_8),
                android.util.Base64.NO_WRAP
            )
            
            val js = """
                (function() {
                    try {
                        const sgfBase64 = "$encodedSgf";
                        const fileNameBase64 = "$encodedFileName";
                        const sgfBytes = Uint8Array.from(atob(sgfBase64), c => c.charCodeAt(0));
                        const sgfContent = new TextDecoder("utf-8").decode(sgfBytes);
                        const fileNameBytes = Uint8Array.from(atob(fileNameBase64), c => c.charCodeAt(0));
                        const fileName = new TextDecoder("utf-8").decode(fileNameBytes);
                        
                        const message = "Opened SGF file: " + fileName + "\n\nSGF content:\n```sgf\n" + sgfContent + "\n```";
                        
                        console.log('[Android] SGF message prepared, length:', message.length);
                        console.log('[Android] File name:', fileName);
                        
                        if (window.assistantSendMessage) {
                            console.log('[Android] Calling assistantSendMessage');
                            window.assistantSendMessage(message);
                        } else {
                            console.error('[Android] assistantSendMessage not found');
                            const input = document.querySelector('textarea, input[type="text"]');
                            const sendBtn = document.querySelector('button[type="submit"], button.send, .send-button');
                            if (input && sendBtn) {
                                input.value = message;
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                                sendBtn.click();
                            }
                        }
                    } catch (e) {
                        console.error('[Android] Error sending SGF:', e);
                    }
                })();
            """.trimIndent()
            
            geckoSession?.loadUri("javascript:$js")
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to send SGF to assistant", e)
            uiHelper.showError("Cannot send to assistant")
        }
    }

    private fun loadPdfFile(pdfFile: File) {
        try {
            val eventUrl = "${SERVER_URL}/event/index.html"
            Logger.i(TAG, "Loading event page: $eventUrl")
            geckoSession?.loadUri(eventUrl)
            lastLoadedUrl = eventUrl

            Handler(Looper.getMainLooper()).postDelayed({
                sendPdfToEventPage(pdfFile)
            }, 2000)

            pendingPdfFile = null
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to load PDF file", e)
            uiHelper.showError("Cannot read PDF file")
        }
    }

    private fun sendPdfToEventPage(pdfFile: File) {
        try {
            val pdfBytes = pdfFile.readBytes()
            val encodedPdf = android.util.Base64.encodeToString(pdfBytes, android.util.Base64.NO_WRAP)
            val encodedFileName = android.util.Base64.encodeToString(
                pdfFile.name.toByteArray(Charsets.UTF_8),
                android.util.Base64.NO_WRAP
            )

            val js = """
                (function() {
                    try {
                        const pdfBase64 = "$encodedPdf";
                        const fileNameBase64 = "$encodedFileName";

                        const pdfBytes = Uint8Array.from(atob(pdfBase64), c => c.charCodeAt(0));
                        const fileNameBytes = Uint8Array.from(atob(fileNameBase64), c => c.charCodeAt(0));
                        const fileName = new TextDecoder("utf-8").decode(fileNameBytes);

                        const file = new File([pdfBytes], fileName, { type: "application/pdf" });

                        console.log("[Android] PDF file prepared:", fileName, "size:", file.size);

                        if (window.handlePdfImport) {
                            console.log("[Android] Calling handlePdfImport");
                            window.handlePdfImport(file);
                        } else {
                            console.error("[Android] handlePdfImport not found, event page may not be ready");
                        }
                    } catch (e) {
                        console.error("[Android] Error sending PDF:", e);
                    }
                })();
            """.trimIndent()

            geckoSession?.loadUri("javascript:$js")
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to send PDF to event page", e)
            uiHelper.showError("Cannot send PDF to event page")
        }
    }

    private fun sendTextToAssistant(text: String) {
        try {
            val encodedText = android.util.Base64.encodeToString(
                text.toByteArray(Charsets.UTF_8),
                android.util.Base64.NO_WRAP
            )
            
            val js = """
                (function() {
                    try {
                        const textBase64 = "$encodedText";
                        const sharedText = atob(textBase64);
                        
                        const message = "Shared content:\n" + sharedText;
                        
                        console.log('[Android] Shared text prepared, length:', message.length);
                        
                        if (window.assistantSendMessage) {
                            console.log('[Android] Calling assistantSendMessage with shared text');
                            window.assistantSendMessage(message);
                        } else {
                            console.error('[Android] assistantSendMessage not found');
                            const input = document.querySelector('textarea, input[type="text"]');
                            const sendBtn = document.querySelector('button[type="submit"], button.send, .send-button');
                            if (input && sendBtn) {
                                input.value = message;
                                input.dispatchEvent(new Event('input', { bubbles: true }));
                                sendBtn.click();
                            }
                        }
                    } catch (e) {
                        console.error('[Android] Error sending shared text:', e);
                    }
                })();
            """.trimIndent()
            
            geckoSession?.loadUri("javascript:$js")
            pendingSharedText = null
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to send shared text to assistant", e)
            uiHelper.showError("Cannot send to assistant")
        }
    }

    override fun enterImmersiveMode() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.hide(WindowInsetsCompat.Type.systemBars())
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }

    private fun setupGeckoView(): Boolean {
        return try {
            geckoRuntime = WeiqiApp.getOrCreateRuntime(application as WeiqiApp)
            
            DebugBridge.setGeckoRuntime(geckoRuntime!!)

            val session = GeckoSession()
            session.settings.setUserAgentOverride("WeiqiApp/1.0")
            geckoSession = session

            delegateHandler.setupDelegates(session)

            session.open(geckoRuntime!!)
            geckoView.setSession(session)
            // 设置Activity上下文代理（打印功能需要）
            geckoView.setActivityContextDelegate(this)

            snifferManager = SnifferManager(applicationContext, geckoRuntime!!) { fn, json ->
                jsCallback(fn, json)
            }

            true
        } catch (e: Exception) {
            Logger.e(TAG, "setupGeckoView failed", e)
            false
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == 1001 || requestCode == 1002) {
            FilePickerDiagnostics.record("activity.result", "requestCode=$requestCode resultCode=$resultCode dataPresent=${data != null} sessionOpen=${geckoSession?.isOpen}")
        }
        Logger.i(TAG, "Activity result: requestCode=$requestCode resultCode=$resultCode dataPresent=${data != null}")
        super.onActivityResult(requestCode, resultCode, data)
        promptHandler.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1001 || requestCode == 1002) {
            filePickerResultReceived = true
            finishFilePickerPriorityIfReady()
        }
        // skipNextResumeSessionRebind 已在启动文件选择器前设置。
        // 不要在结果回调里补设：某些系统可能在 onResume 之后才派发结果，
        // 否则会把标记遗留给下一次普通前后台切换。
        externalFilePickerLaunchPending = false
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        delegateHandler.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    private suspend fun startServerAndLoadPage() {
        // ========== 阶段1：启动服务器 ==========
        uiHelper.showLoading("正在初始化", 0)

        // 使用单例 AssetServer，避免端口冲突
        assetServer = WeiqiApp.getOrCreateAssetServer(application)

        // ========== 阶段2：预下载资源（阻塞页面显示，带进度） ==========
        // 预下载时不触发 onDemandCallback（避免底部 toast 干扰加载界面）
        assetServer.onDemandCallback = null
        
        withContext(Dispatchers.IO) {
            try {
                assetServer.checkAndUpdateVersion(object : AssetServer.ProgressCallback {
                    override fun onProgress(stage: String, progress: Int) {
                        uiHelper.showLoading(stage, progress)
                    }
                })
                Logger.i(TAG, "Preload complete")
            } catch (e: Exception) {
                Logger.e(TAG, "Preload failed", e)
            }
        }
        
        uiHelper.hideLoading()
        
        // 预下载完成后，启用 onDemandCallback（用于运行时按需下载）
        assetServer.onDemandCallback = object : AssetServer.OnDemandCallback {
            override fun onDownloadStart(filename: String, sizeBytes: Long) {
                val sizeHint = if (sizeBytes > 0) " (${UIHelper.formatSize(sizeBytes)})" else ""
                uiHelper.showDownloadHint("下载中: $filename$sizeHint")
            }
            
            override fun onDownloadProgress(filename: String, loaded: Long, total: Long) {
                val progress = if (total > 0) (loaded * 100 / total).toInt() else -1
                val loadedText = UIHelper.formatSize(loaded)
                val totalText = if (total > 0) UIHelper.formatSize(total) else ""
                
                val text = if (progress >= 0) {
                    "下载 $filename: $loadedText / $totalText ($progress%)"
                } else {
                    "下载 $filename: $loadedText"
                }
                uiHelper.showDownloadHint(text)
            }
            
            override fun onDownloadComplete(filename: String) {
                uiHelper.hideDownloadHint()
            }
        }
        
        // ========== 阶段3：显示页面 ==========
        val urlToLoad = pendingDetailUrl ?: lastLoadedUrl ?: HOME_URL
        lastLoadedUrl = urlToLoad
        if (geckoSession?.isOpen == true) {
            geckoSession?.loadUri(urlToLoad)
        } else {
            Logger.w(TAG, "Session not open when loading main page; deferring to onStart")
        }
        pendingDetailUrl = null

        Handler(Looper.getMainLooper()).postDelayed({
            injectTaskBridge()
            injectDebugBridge()
        }, 1000)

        if (pendingSgfFile != null) {
            Handler(Looper.getMainLooper()).postDelayed({
                loadSgfFile(pendingSgfFile!!)
            }, 2000)
        }
        
        if (pendingPdfFile != null) {
            Handler(Looper.getMainLooper()).postDelayed({
                loadPdfFile(pendingPdfFile!!)
            }, 2000)
        }
        
        if (pendingSharedText != null) {
            Handler(Looper.getMainLooper()).postDelayed({
                sendTextToAssistant(pendingSharedText!!)
            }, 2000)
        }
    }

    @Deprecated("Deprecated in Java")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (canGoBack && geckoSession != null) {
            geckoSession?.goBack()
        } else {
            super.onBackPressed()
        }
    }

    /**
     * onStart：确保 session 与 GeckoView 处于 active 状态。
     *
     * - 若 session 未 open（如被系统回收后重建），重新 open 并加载最后浏览的 URL。
     * - 若已 open，不做任何操作，由 onResume 重新挂载 compositor。
     *
     * 注意：不在此时主动 reload 当前已显示的页面，避免与底层 compositor 的
     * Surface 重挂时序竞争（这正是此前黑屏的非必现根因）。
     */
    override fun onStart() {
        super.onStart()
        FilePickerDiagnostics.record("activity.start", "sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind")
        Logger.i(TAG, "Activity lifecycle: onStart sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind")

        val session = geckoSession
        val runtime = geckoRuntime
        if (session == null || runtime == null) {
            Logger.w(TAG, "onStart: session/runtime null, skip")
            return
        }

        if (!session.isOpen) {
            try {
                val urlToLoad = lastLoadedUrl ?: HOME_URL
                session.open(runtime)
                // 重新挂载 session 到 view（reopen 后 view 的引用仍有效，这里确保一致）
                geckoView.setSession(session)
                session.loadUri(urlToLoad)
                Logger.i(TAG, "onStart: session reopened, loading $urlToLoad")
            } catch (e: Exception) {
                Logger.e(TAG, "onStart: failed to reopen session", e)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        FilePickerDiagnostics.record("activity.resume", "sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind")
        Logger.i(TAG, "Activity lifecycle: onResume sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind")

        AppStateManager.setForeground(true)

        // 不在 onResume 时检查调度，定时任务完全由 WorkManager 管理
        // App 启动/恢复只恢复 WorkManager 调度（在 WeiqiApp.onCreate 中已完成）

        if (filePickerPriorityActive) {
            filePickerActivityResumed = true
            finishFilePickerPriorityIfReady()
        }

        val session = geckoSession
        val returningFromFilePicker = skipNextResumeSessionRebind
        skipNextResumeSessionRebind = false
        externalFilePickerLaunchPending = false
        if (session != null && session.isOpen && returningFromFilePicker) {
            // 系统文件选择器返回：保留当前 GeckoSession 与 WebRTC 页面上下文。
            // SurfaceView 自身负责 surfaceDestroyed/surfaceCreated 的 compositor 恢复。
            Logger.i(TAG, "Returned from system file picker; skipped GeckoView session rebind")
        } else if (session != null && session.isOpen) {
            // 切回前台时强制重建 compositor 绑定。
            //
            // 根因：GeckoView.setSession(session) 字节码中，若传入 session 与 mSession
            // 是同一引用则直接 return（no-op）。所以单纯调 setSession 无法重挂 compositor。
            //
            // 修复：先 releaseSession() 释放 display（分离 compositor 与 Surface），
            // 再 setSession(session) 重新 acquire display，compositor 会重新挂载到
            // SurfaceView 当前/即将创建的 Surface 上。
            // 不触发页面 reload，页面状态完整保留。
            // coverUntilFirstPaint 保证首帧绘制前显示白色而非黑屏。
            geckoView.releaseSession()
            geckoView.setSession(session)
            geckoView.coverUntilFirstPaint(FALLBACK_COLOR)
        } else if (session != null && geckoRuntime != null) {
            // 兜底：session 未 open（理论上 onStart 已处理）
            try {
                val urlToLoad = lastLoadedUrl ?: HOME_URL
                session.open(geckoRuntime!!)
                geckoView.setSession(session)
                session.loadUri(urlToLoad)
            } catch (e: Exception) {
                Logger.e(TAG, "Failed to reopen session in onResume", e)
            }
        }
    }

    override fun onPause() {
        FilePickerDiagnostics.record("activity.pause", "sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending changingConfig=$isChangingConfigurations")
        Logger.i(TAG, "Activity lifecycle: onPause sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending changingConfig=$isChangingConfigurations")
        super.onPause()

        if (externalFilePickerLaunchPending) {
            skipNextResumeSessionRebind = true
            Logger.i(TAG, "System file picker opened; will preserve GeckoView session on return")
        }
        AppStateManager.setForeground(false)
    }

    override fun onStop() {
        FilePickerDiagnostics.record("activity.stop", "sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind changingConfig=$isChangingConfigurations")
        Logger.i(TAG, "Activity lifecycle: onStop sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending skipRebind=$skipNextResumeSessionRebind")
        super.onStop()
        // 不主动 setActive(false)：
        // GeckoView 的 SurfaceView 会在 surfaceDestroyed 回调中自动暂停 compositor，
        // 回前台时 surfaceCreated 自动恢复。手动 setActive(false) 会比 SurfaceView
        // 回调更早释放 compositor，导致回前台时 Surface 尚未重建、compositor 无 Surface 可用 → 黑屏。
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        FilePickerDiagnostics.record("activity.focus", "hasFocus=$hasFocus sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending")
        Logger.i(TAG, "Activity lifecycle: windowFocus=$hasFocus sessionOpen=${geckoSession?.isOpen} pickerPending=$externalFilePickerLaunchPending")
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        val levelName = when (level) {
            android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE -> "running_moderate"
            android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> "running_low"
            android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> "running_critical"
            android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> "ui_hidden"
            android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> "background"
            android.content.ComponentCallbacks2.TRIM_MEMORY_MODERATE -> "moderate"
            android.content.ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> "complete"
            else -> "unknown"
        }
        FilePickerDiagnostics.record("memory.trim", "level=$level levelName=$levelName")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        val urlToSave = AppStateManager.currentUrl ?: lastLoadedUrl
        if (urlToSave != null) {
            outState.putString(KEY_LAST_URL, urlToSave)
        }
    }

    override fun onDestroy() {
        FilePickerDiagnostics.record("activity.destroy", "sessionOpen=${geckoSession?.isOpen} changingConfig=$isChangingConfigurations finishing=$isFinishing")
        resetFilePickerPriority("activity_destroyed")
        isDestroyed = true
        // AssetServer 由 WeiqiApp 单例管理，不在这里 stop
        /* try {
            assetServer.stop()
        } catch (e: Exception) {
            Logger.e(TAG, "Error stopping server", e)
        } */
        snifferManager?.stopAll()
        geckoSession?.close()
        geckoSession = null
        super.onDestroy()
    }

    override fun getActivity(): Activity = this

    override fun getPromptHandler(): PromptHandler = promptHandler

    override fun getUIHelper(): UIHelper = uiHelper

    override fun getServerUrl(): String = SERVER_URL

    override fun getHomeUrl(): String = HOME_URL

    override fun getGeckoRuntime(): GeckoRuntime? = geckoRuntime

    override fun getGeckoSession(): GeckoSession? = geckoSession

    override fun setGeckoSession(session: GeckoSession) {
        geckoSession = session
    }

    override fun setCanGoBack(canGoBack: Boolean) {
        this.canGoBack = canGoBack
    }

    override fun openExternalUrl(url: String) {
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase()
        if ((scheme != "http" && scheme != "https") || uri.host.isNullOrBlank()) {
            Logger.w(TAG, "Blocked invalid external URL")
            return
        }

        // GeckoView 导航回调可能不在 Activity 生命周期入口；始终切回 UI 线程启动系统浏览器。
        runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
                startActivity(intent)
                Logger.i(TAG, "Opened external URL in system browser: ${uri.host}")
            } catch (e: Exception) {
                Logger.e(TAG, "Failed to open external URL: ${uri.host}", e)
                uiHelper.showError("无法打开外部链接，请检查设备是否安装可用的浏览器")
            }
        }
    }

    override fun setSessionToView(session: GeckoSession) {
        if (filePickerPriorityActive) {
            session.setPriorityHint(GeckoSession.PRIORITY_HIGH)
            FilePickerDiagnostics.record("picker.priority.reapplied", "reason=session_recovery")
        }
        geckoView.setSession(session)
        // 设置Activity上下文代理（打印功能需要）
        geckoView.setActivityContextDelegate(this)
    }

    override fun jsCallback(fn: String, json: String) {
        val escaped = json
            .replace("\\", "\\\\")
            .replace("'", "\\'")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
        geckoSession?.loadUri("javascript:if(window.$fn) window.$fn('$escaped')")
    }

    override fun handleSnifferUri(uri: String) {
        try {
            val parsed = android.net.Uri.parse(uri)
            
            if (parsed.host == "ws") {
                return
            }
            
            val handled = snifferManager?.handleSnifferUri(uri) ?: false
            if (handled) {
                when (parsed.host) {
                    "start" -> {
                        val id = parsed.getQueryParameter("id") ?: ""
                        jsCallback("onSnifferResult", """{"action":"started","data":"$id"}""")
                    }
                    "stop" -> {
                        val id = parsed.getQueryParameter("id") ?: ""
                        jsCallback("onSnifferResult", """{"action":"stopped","data":"$id"}""")
                    }
                    "flush" -> {
                        val id = parsed.getQueryParameter("id") ?: ""
                        jsCallback("onSnifferResult", """{"action":"flushed","data":"$id"}""")
                    }
                    "status" -> {
                        val ids = snifferManager?.getRunningIds()?.joinToString(",") ?: ""
                        jsCallback("onSnifferResult", """{"action":"status","data":"$ids"}""")
                    }
                }
            } else {
                Logger.w(TAG, "Sniffer URI not handled: $uri")
            }
        } catch (e: Exception) {
            jsCallback("onSnifferResult", """{"action":"error","data":"${e.message}"}""")
        }
    }

    // ========== GeckoView.ActivityContextDelegate 实现 ==========

    override fun getActivityContext(): Context? {
        return this@MainActivity
    }
}
