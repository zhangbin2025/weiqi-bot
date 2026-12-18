package com.weiqi.app.bridge

import com.weiqi.app.MainActivity
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession

/** 接收 Web 宿主同步的小程序状态栏图标主题。 */
class MiniAppThemeBridgeHandler(
    private val activity: MainActivity
) : BridgeHandler {
    override val prefix: String = "miniapp-theme:"

    override fun handle(
        prompt: GeckoSession.PromptDelegate.TextPrompt,
        message: String
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
        return try {
            val payload = message.removePrefix(prefix + "set:")
            val theme = JSONObject(payload)
            if (theme.optBoolean("reset")) {
                activity.applyMiniAppStatusBarTheme(null)
            } else {
                val style = theme.optString("statusBarStyle")
                if (style != "dark" && style != "light") {
                    return GeckoResult.fromValue(prompt.confirm("{\"error\":\"Invalid status bar style\"}"))
                }
                activity.applyMiniAppStatusBarTheme(style)
            }
            GeckoResult.fromValue(prompt.confirm("ok"))
        } catch (_: Exception) {
            GeckoResult.fromValue(prompt.confirm("{\"error\":\"Invalid mini-app theme\"}"))
        }
    }
}
