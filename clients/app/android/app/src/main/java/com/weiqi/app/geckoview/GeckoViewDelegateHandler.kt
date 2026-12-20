package com.weiqi.app.geckoview

import android.Manifest
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.weiqi.app.console.ConsoleHook
import com.weiqi.app.debug.FilePickerDiagnostics
import com.weiqi.app.util.Logger
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession

/**
 * GeckoViewDelegateHandler - GeckoView 代理处理器
 *
 * 职责：
 * 1. 处理导航事件（NavigationDelegate）
 * 2. 处理加载进度（ProgressDelegate）
 * 3. 处理内容事件（ContentDelegate）
 * 4. 处理弹窗事件（PromptDelegate）
 * 5. 处理权限请求（PermissionDelegate）
 *
 * 协议桥接（通过 prompt）：
 * - sniffer://  → 抓包控制
 * - debug:      → 调试命令
 * - console:    → 日志捕获
 * - clipboard:  → 原生剪贴板读取（clipboard:read）
 */
class GeckoViewDelegateHandler(
    private val callbacks: GeckoViewDelegateCallbacks
) {
    companion object {
        private const val TAG = "GeckoViewDelegate"
        private const val CAMERA_PERMISSION_REQUEST_CODE = 2001
        private const val AUDIO_PERMISSION_REQUEST_CODE = 2002
    }
    
    /** 当前是否处于小程序宿主运行页。 */
    private fun isMiniAppHostUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        return try {
            val target = android.net.Uri.parse(url)
            val app = android.net.Uri.parse(callbacks.getServerUrl())
            target.scheme.equals(app.scheme, ignoreCase = true)
                && target.host.equals(app.host, ignoreCase = true)
                && target.port == app.port
                && target.path == "/mini-app/index.html"
        } catch (_: Exception) {
            false
        }
    }

    private var lastLocationUrl: String? = null

    /**
     * 为 GeckoSession 设置所有代理
     */
    fun setupDelegates(session: GeckoSession) {
        setupNavigationDelegate(session)
        setupProgressDelegate(session)
        setupContentDelegate(session)
        setupPromptDelegate(session)
        setupPermissionDelegate(session)
    }
    
    /**
     * 设置导航代理
     */
    private fun setupNavigationDelegate(session: GeckoSession) {
        session.navigationDelegate = object : GeckoSession.NavigationDelegate {
            override fun onLocationChange(
                session: GeckoSession,
                url: String?,
                perms: List<GeckoSession.PermissionDelegate.ContentPermission>,
                isUserGesture: Boolean
            ) {
                Logger.d(TAG, "Location changed: $url (userGesture=$isUserGesture)")
                
                // pagehide 阶段的 JS prompt 在页面卸载时不保证能送达原生层。
                // 因此在原生导航回调中兜底：只要刚离开小程序宿主运行页，就恢复宿主状态栏图标。
                val previousUrl = lastLocationUrl
                if (isMiniAppHostUrl(previousUrl) && !isMiniAppHostUrl(url)) {
                    callbacks.restoreHostStatusBarTheme()
                    Logger.i(TAG, "Leaving mini-app host page; restored host status bar icons")
                }
                lastLocationUrl = url

                // 更新当前 URL 到 AppStateManager
                com.weiqi.app.AppStateManager.setCurrentUrl(url)
            }
            
            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) {
                callbacks.setCanGoBack(canGoBack)
            }
            
            override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) {}
            
            override fun onLoadRequest(
                session: GeckoSession,
                request: GeckoSession.NavigationDelegate.LoadRequest
            ): GeckoResult<AllowOrDeny>? {
                val uri = request.uri
                // Logger.d(TAG, "Load request: $uri") // 注释掉，避免刷屏
                
                // 拦截 sniffer:// 协议，异步处理避免阻塞主页面
                if (uri.startsWith("sniffer://")) {
                    Handler(Looper.getMainLooper()).post { callbacks.handleSnifferUri(uri) }
                    return GeckoResult.deny()
                }
                
                // 站外 HTTP(S) 导航交给 Android 系统浏览器。
                // 用 origin 比较而不是字符串前缀，避免把相似主机名误判为本地页面。
                val targetUri = android.net.Uri.parse(uri)
                val scheme = targetUri.scheme?.lowercase()
                if (scheme == "http" || scheme == "https") {
                    val serverUri = android.net.Uri.parse(callbacks.getServerUrl())
                    val isAppOrigin = scheme == serverUri.scheme?.lowercase()
                        && targetUri.host.equals(serverUri.host, ignoreCase = true)
                        && targetUri.port == serverUri.port
                    if (!isAppOrigin) {
                        callbacks.openExternalUrl(uri)
                        return GeckoResult.deny()
                    }
                }
                
                return GeckoResult.allow()
            }
        }
    }
    
    /**
     * 设置进度代理
     */
    private fun setupProgressDelegate(session: GeckoSession) {
        fun isAppOrigin(url: String): Boolean {
            return try {
                val target = android.net.Uri.parse(url)
                val app = android.net.Uri.parse(callbacks.getServerUrl())
                target.scheme.equals(app.scheme, ignoreCase = true)
                    && target.host.equals(app.host, ignoreCase = true)
                    && target.port == app.port
            } catch (_: Exception) {
                false
            }
        }

        session.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) {
                // 外链会交给系统浏览器并 deny。GeckoView 仍可能触发进度事件，
                // 但不会有对应的完成事件；不能因此用全屏 loading 遮住原小程序。
                if (isAppOrigin(url)) {
                    callbacks.getUIHelper().showLoading("加载中...")
                }
            }

            override fun onPageStop(session: GeckoSession, success: Boolean) {
                val currentUrl = com.weiqi.app.AppStateManager.currentUrl.orEmpty()
                if (success && isAppOrigin(currentUrl)) {
                    callbacks.getUIHelper().hideLoading()
                    // 标记原生环境，让前端知道运行在 GeckoView 中
                    session.loadUri("javascript:window.__weiqi_native=true")
                    // 隐藏 GeckoView 粘贴浮动按钮（CSS 方式，pref API 在 GV 151 中不可用）
                    // 该按钮在输入框获焦且剪贴板有内容时自动弹出，影响体验
                    session.loadUri("javascript:(function(){var s=document.createElement('style');s.textContent='[anonid=\"paste\"],.moz-paste-button,moz-input-paste{display:none!important}';document.head.appendChild(s);})()")
                    // 注入 console hook 脚本
                    ConsoleHook.inject { script ->
                        callbacks.getGeckoSession()?.loadUri(script)
                    }
                }
            }
        }
    }

    /**
     * 设置内容代理
     */
    private fun setupContentDelegate(session: GeckoSession) {
        session.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onTitleChange(session: GeckoSession, title: String?) {}
            
            override fun onFullScreen(session: GeckoSession, fullScreen: Boolean) {
                if (fullScreen) {
                    callbacks.enterImmersiveMode()
                } else {
                    // 退出全屏时恢复系统栏
                    val controller = WindowInsetsControllerCompat(callbacks.getActivity().window, callbacks.getActivity().window.decorView)
                    controller.show(WindowInsetsCompat.Type.systemBars())
                }
            }
            
            override fun onExternalResponse(
                session: GeckoSession,
                response: org.mozilla.geckoview.WebResponse
            ) {
                callbacks.getPromptHandler().onExternalResponse(
                    response,
                    { msg -> callbacks.getUIHelper().showDownloadHint(msg) },
                    { callbacks.getUIHelper().hideDownloadHint() }
                )
            }
            
            override fun onCrash(session: GeckoSession) {
                FilePickerDiagnostics.record("gecko.content.crash", "sessionOpen=${session.isOpen}")
                Logger.w(TAG, "GeckoView crashed, recovering...")
                recoverSession("页面崩溃，正在恢复...")
            }
            
            override fun onKill(session: GeckoSession) {
                FilePickerDiagnostics.record("gecko.content.kill", "sessionOpen=${session.isOpen}")
                Logger.w(TAG, "GeckoView renderer process killed, recovering...")
                recoverSession("页面被系统终止，正在恢复...")
            }
        }
    }
    
    /**
     * 恢复 GeckoSession（处理 onCrash / onKill）
     *
     * 关闭旧 session，创建新 session，重新设置代理并加载页面。
     * 优先恢复到用户最后浏览的 URL（通过 AppStateManager 记录），
     * 如果没有记录则 fallback 到首页。
     *
     * @param message 恢复提示消息
     */
    private fun recoverSession(message: String) {
        callbacks.getUIHelper().showLoading(message)
        
        // 关闭旧 session（可能已经无效）
        try {
            callbacks.getGeckoSession()?.close()
        } catch (e: Exception) {
            Logger.w(TAG, "Error closing killed session", e)
        }
        
        // 创建新 session
        val newSession = GeckoSession()
        callbacks.setGeckoSession(newSession)
        
        // 重新设置代理（setupDelegates 内部已包含 setupPromptDelegate，无需重复注册）
        setupDelegates(newSession)
        
        try {
            val runtime = callbacks.getGeckoRuntime()
            if (runtime != null) {
                newSession.open(runtime)
                callbacks.setSessionToView(newSession)
                
                // 优先恢复到用户最后浏览的 URL
                val lastUrl = com.weiqi.app.AppStateManager.currentUrl
                val urlToLoad = if (!lastUrl.isNullOrEmpty() && lastUrl.startsWith(callbacks.getServerUrl())) {
                    Logger.i(TAG, "Recovering to last URL: ")
                    lastUrl
                } else {
                    Logger.i(TAG, "Recovering to home URL")
                    callbacks.getHomeUrl()
                }
                newSession.loadUri(urlToLoad)
            } else {
                callbacks.getUIHelper().showError("恢复失败，请重启应用")
            }
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to recover session", e)
            callbacks.getUIHelper().showError("恢复失败，请重启应用")
        }
    }
    
    /** 摄像头权限回调，等系统权限对话框返回后调用 */
    private var pendingCameraCallback: GeckoSession.PermissionDelegate.Callback? = null
    private var pendingAudioCallback: GeckoSession.PermissionDelegate.Callback? = null

    /**
     * 处理运行时权限请求结果（由 Activity 转发）
     */
    fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (requestCode == AUDIO_PERMISSION_REQUEST_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            val cb = pendingAudioCallback
            pendingAudioCallback = null
            if (granted) {
                Logger.d(TAG, "RECORD_AUDIO permission granted by user")
                cb?.grant()
            } else {
                Logger.w(TAG, "RECORD_AUDIO permission denied by user")
                cb?.reject()
            }
            return
        }
        if (requestCode == CAMERA_PERMISSION_REQUEST_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            val cb = pendingCameraCallback
            pendingCameraCallback = null
            if (granted) {
                Logger.d(TAG, "CAMERA permission granted by user")
                cb?.grant()
            } else {
                Logger.w(TAG, "CAMERA permission denied by user")
                cb?.reject()
            }
        }
    }

    /**
     * 设置权限代理
     *
     * 处理剪贴板读取权限等，让 navigator.clipboard.readText() 在 GeckoView 中可用
     */
    private fun setupPermissionDelegate(session: GeckoSession) {
        session.permissionDelegate = object : GeckoSession.PermissionDelegate {
            override fun onAndroidPermissionsRequest(
                session: GeckoSession,
                permissions: Array<String>?,
                callback: GeckoSession.PermissionDelegate.Callback
            ) {
                // 允许剪贴板读取权限
                if (permissions?.contains("android.permission.READ_CLIPBOARD") == true) {
                    Logger.d(TAG, "Granting READ_CLIPBOARD permission")
                    callback.grant()
                    return
                }
                // 麦克风权限：仅由宿主音频控制器请求，必须取得系统运行时授权。
                if (permissions?.contains(Manifest.permission.RECORD_AUDIO) == true) {
                    val activity = callbacks.getActivity()
                    val granted = ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        Logger.d(TAG, "RECORD_AUDIO permission already granted")
                        callback.grant()
                    } else {
                        Logger.d(TAG, "Requesting RECORD_AUDIO permission from system")
                        pendingAudioCallback = callback
                        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), AUDIO_PERMISSION_REQUEST_CODE)
                    }
                    return
                }
                // 摄像头权限：需要系统级运行时权限
                if (permissions?.contains("android.permission.CAMERA") == true) {
                    val activity = callbacks.getActivity()
                    val granted = ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        Logger.d(TAG, "CAMERA permission already granted")
                        callback.grant()
                    } else {
                        Logger.d(TAG, "Requesting CAMERA permission from system")
                        // 先保存 callback，等权限回调后再 grant
                        pendingCameraCallback = callback
                        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.CAMERA), CAMERA_PERMISSION_REQUEST_CODE)
                    }
                    return
                }
                // 其他权限默认拒绝
                callback.reject()
            }

            override fun onContentPermissionRequest(
                session: GeckoSession,
                perm: GeckoSession.PermissionDelegate.ContentPermission
            ): GeckoResult<Int>? {
                Logger.d(TAG, "Content permission request: ${perm.permission}")
                // 敏感权限默认拒绝，其他（包括摄像头）允许
                val denyPermissions = setOf(
                    org.mozilla.geckoview.GeckoSession.PermissionDelegate.PERMISSION_GEOLOCATION,
                    org.mozilla.geckoview.GeckoSession.PermissionDelegate.PERMISSION_MEDIA_KEY_SYSTEM_ACCESS,
                )
                return if (perm.permission in denyPermissions) {
                    GeckoResult.fromValue(GeckoSession.PermissionDelegate.ContentPermission.VALUE_DENY)
                } else {
                    GeckoResult.fromValue(GeckoSession.PermissionDelegate.ContentPermission.VALUE_ALLOW)
                }
            }

            override fun onMediaPermissionRequest(
                session: GeckoSession,
                uri: String,
                video: Array<GeckoSession.PermissionDelegate.MediaSource>?,
                audio: Array<GeckoSession.PermissionDelegate.MediaSource>?,
                callback: GeckoSession.PermissionDelegate.MediaCallback
            ) {
                // 只允许小程序宿主运行页申请麦克风；沙箱 iframe 本身没有媒体权限。
                val requestUri = android.net.Uri.parse(uri)
                val appUri = android.net.Uri.parse(callbacks.getServerUrl())
                val isMiniAppHostPage = requestUri.scheme.equals(appUri.scheme, ignoreCase = true)
                    && requestUri.host.equals(appUri.host, ignoreCase = true)
                    && requestUri.port == appUri.port
                    && requestUri.path == "/mini-app/index.html"
                if (isMiniAppHostPage && !audio.isNullOrEmpty() && video.isNullOrEmpty()) {
                    val microphone = audio[0]
                    Logger.d(TAG, "Granting microphone (audio) permission to mini-app host page")
                    callback.grant(null, microphone)
                // 扫码功能需要摄像头：授予视频源，拒绝音频
                } else if (video != null && video.isNotEmpty() && audio.isNullOrEmpty()) {
                    // 优先选后置摄像头（name 包含 back/rear/environment）
                    val backCamera = video.firstOrNull { v ->
                        val name = (v.name ?: "").lowercase()
                        name.contains("back") || name.contains("rear") || name.contains("environment")
                    }
                    val selected = backCamera ?: video[0]
                    Logger.d(TAG, "Granting camera (video) permission: ${selected.name}")
                    callback.grant(selected, null)
                } else {
                    callback.reject()
                }
            }
        }
    }

    /**
     * 设置弹窗代理
     *
     * 同时处理 JS→原生的协议桥接（debug:, sniffer://, console:, clipboard: 均由 PromptHandler 注册表路由）
     */
    private fun setupPromptDelegate(session: GeckoSession) {
        session.promptDelegate = object : GeckoSession.PromptDelegate {
            override fun onButtonPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.ButtonPrompt
            ) = callbacks.getPromptHandler().onButtonPrompt(prompt)
            
            override fun onAlertPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.AlertPrompt
            ) = callbacks.getPromptHandler().onAlertPrompt(prompt)
            
            override fun onTextPrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.TextPrompt
            ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
                return callbacks.getPromptHandler().onTextPrompt(prompt)
            }
            
            override fun onChoicePrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.ChoicePrompt
            ) = callbacks.getPromptHandler().onChoicePrompt(prompt)
            
            override fun onFilePrompt(
                session: GeckoSession,
                prompt: GeckoSession.PromptDelegate.FilePrompt
            ) = callbacks.getPromptHandler().onFilePrompt(prompt)
        }
    }
}
