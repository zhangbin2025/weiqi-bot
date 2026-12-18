package com.weiqi.app

import com.weiqi.app.util.Logger
import fi.iki.elonen.NanoHTTPD
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * 反向代理处理器
 * 处理 /proxy 路由，转发 App 内前端的跨域请求
 * Cookie 由 OkHttp 的 CookieJar 自动管理，支持跨请求会话保持
 */
class ProxyHandler(
    private val client: OkHttpClient,
    private val cacheDir: java.io.File? = null
) {
    
    /**
     * 自定义响应类，持有 OkHttp Response 引用
     * 在 NanoHTTPD 发送完响应后自动关闭 OkHttp Response
     */
    private class ProxyResponse(
        private val responseStatus: NanoHTTPD.Response.Status,
        private val responseContentType: String,
        private val inputStream: InputStream,
        contentLength: Long,
        private val okHttpResponse: okhttp3.Response
    ) : NanoHTTPD.Response(responseStatus, responseContentType, inputStream, contentLength) {

        private val isEventStream = responseContentType.substringBefore(';').trim()
            .equals("text/event-stream", ignoreCase = true)
        private val responseHeaders = linkedMapOf<String, String>()

        init {
            if (isEventStream) {
                // SSE 使用 close-delimited HTTP body，避免 NanoHTTPD 的 chunked/gzip
                // 编码路径影响增量交付。HTTPSession 会根据此头在响应后关闭连接。
                addHeader("Connection", "close")
                addHeader("Cache-Control", "no-cache, no-transform")
                addHeader("X-Accel-Buffering", "no")
            }
        }

        override fun addHeader(name: String, value: String) {
            responseHeaders[name] = value
            super.addHeader(name, value)
        }

        /**
         * SSE 不经过 NanoHTTPD 的 chunked/gzip 包装，直接将 OkHttp 上游数据块写入
         * 本地 socket。HTTP/1.1 未指定 Content-Length/Transfer-Encoding 时以连接关闭
         * 标记响应结束；每次读取到数据立即 flush，避免 GeckoView 收到整段响应后才更新。
         */
        override fun send(outputStream: OutputStream) {
            if (!isEventStream) {
                super.send(outputStream)
                return
            }

            val streamStartedAt = System.currentTimeMillis()
            var firstChunkAt: Long? = null
            var chunkCount = 0
            var totalBytes = 0L
            try {
                val dateFormat = SimpleDateFormat(
                    "EEE, dd MMM yyyy HH:mm:ss 'GMT'",
                    Locale.US
                ).apply { timeZone = TimeZone.getTimeZone("GMT") }
                val headers = StringBuilder()
                    .append("HTTP/1.1 ").append(responseStatus.description).append("\r\n")
                    .append("Content-Type: ").append(responseContentType).append("\r\n")
                    .append("Date: ").append(dateFormat.format(Date())).append("\r\n")
                    // 明确使用 HTTP/1.1 chunked framing，避免 GeckoView 将 close-delimited
                    // 响应当作普通下载缓冲到连接结束后才交付给 ReadableStream。
                    .append("Transfer-Encoding: chunked\r\n")
                    .append("Connection: close\r\n")
                    .append("Cache-Control: no-cache, no-transform\r\n")
                    .append("X-Accel-Buffering: no\r\n")

                responseHeaders.forEach { (name, value) ->
                    if (!name.equals("content-type", ignoreCase = true)
                        && !name.equals("content-length", ignoreCase = true)
                        && !name.equals("transfer-encoding", ignoreCase = true)
                        && !name.equals("connection", ignoreCase = true)
                        && !name.equals("date", ignoreCase = true)
                        && !name.equals("cache-control", ignoreCase = true)
                        && !name.equals("x-accel-buffering", ignoreCase = true)
                    ) {
                        headers.append(name).append(": ").append(value).append("\r\n")
                    }
                }
                headers.append("\r\n")
                outputStream.write(headers.toString().toByteArray(Charsets.UTF_8))
                outputStream.flush()

                if (requestMethod != NanoHTTPD.Method.HEAD) {
                    val buffer = ByteArray(8 * 1024)
                    while (true) {
                        val count = inputStream.read(buffer)
                        if (count < 0) break
                        if (count == 0) continue
                        if (firstChunkAt == null) {
                            firstChunkAt = System.currentTimeMillis()
                            Logger.i(TAG, "SSE first upstream chunk: ${firstChunkAt!! - streamStartedAt}ms")
                        }
                        chunkCount++
                        totalBytes += count
                        outputStream.write(Integer.toHexString(count).toByteArray(Charsets.US_ASCII))
                        outputStream.write("\r\n".toByteArray(Charsets.US_ASCII))
                        outputStream.write(buffer, 0, count)
                        outputStream.write("\r\n".toByteArray(Charsets.US_ASCII))
                        outputStream.flush()
                    }
                }
                // HTTP chunked body 的结束标记；连接随后关闭，释放 GeckoView 的请求。
                outputStream.write("0\r\n\r\n".toByteArray(Charsets.US_ASCII))
                outputStream.flush()
                Logger.i(
                    TAG,
                    "SSE proxy stream completed: chunks=$chunkCount bytes=$totalBytes " +
                        "firstChunkMs=${firstChunkAt?.minus(streamStartedAt) ?: -1} " +
                        "durationMs=${System.currentTimeMillis() - streamStartedAt}"
                )
            } catch (e: Exception) {
                Logger.e(
                    TAG,
                    "SSE proxy stream failed: chunks=$chunkCount bytes=$totalBytes " +
                        "durationMs=${System.currentTimeMillis() - streamStartedAt}",
                    e
                )
            }
        }

        override fun close() {
            super.close()
            okHttpResponse.close()
            Logger.d(TAG, "ProxyResponse closed, OkHttp Response released")
        }
    }

    companion object {
        private const val TAG = "ProxyHandler"
        private const val DEFAULT_READ_TIMEOUT_MS = 60_000L
        private const val MAX_READ_TIMEOUT_MS = 300_000L
        private const val READ_TIMEOUT_HEADER = "x-proxy-timeout-ms"
    }

    /** 按需下载回调（用于显示进度） */
    var onDemandCallback: AssetServer.OnDemandCallback? = null

    /**
     * 处理 /proxy 反向代理请求
     *
     * 格式: GET /proxy?url=<encoded_url>
     * App 内前端通过此路由转发请求，绕过浏览器 CORS 限制
     *
     * 使用 use 自动关闭 Response
     * 对于大响应体，使用流式传输避免 OOM
     */
    @Suppress("DEPRECATION")
    fun handleProxy(session: NanoHTTPD.IHTTPSession): NanoHTTPD.Response {
        val targetUrl = session.parms["url"]
        if (targetUrl.isNullOrEmpty()) {
            Logger.w(TAG, "Proxy: missing url parameter from ${session.uri}")
            return NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.BAD_REQUEST, "application/json",
                "{\"error\":\"missing url parameter\"}"
            )
        }

        val startTime = System.currentTimeMillis()
        val method = session.method.name
        // POST 请求体一律按原始字节透传，绝不经过 String 解码。
        // 2026-11-19 修复：NanoHTTPD 2.3.1 的 parseBody(files) 对 application/json（前端
        // 发的 Content-Type 不带 charset）会用 ContentType.getEncoding()=US-ASCII 把 UTF-8
        // 字节解成 String 塞进 files["postData"]，再由 OkHttp 按 UTF-8 重编码 —— 中文全部
        // 变成 U+FFFD，但 JSON 外形仍合法（不报 400），模型于是丢了「深圳天气」这类当前句、
        // 只剩 ASCII 的工具名/域名/示例，产生「先读 prefs、按示例城市凑数」的幻觉。
        // 桌面端是 req.pipe(proxyReq) 字节透传，纯 Web 走 Worker fetch 透传，都不经此坑。
        var postBodyBytes: ByteArray? = null
        var postBodyText: String? = null
        Logger.i(TAG, "Proxy >> $method $targetUrl")

        return try {
            if (session.method == NanoHTTPD.Method.POST) {
                if (isRawBodyContentType(session.headers?.get("content-type"))) {
                    val raw = readRawPostBody(session)
                    postBodyBytes = raw
                    Logger.d(TAG, "Proxy: POST raw bytes = ${raw.size}")
                } else {
                    val files = mutableMapOf<String, String>()
                    session.parseBody(files)
                    postBodyText = buildPostData(session.parms, session.headers?.get("content-type"))
                    Logger.d(TAG, "Proxy: POST params = ${session.parms.filterKeys { it != "url" }}")
                }
            }

            val requestBuilder = Request.Builder().url(targetUrl)
            val isSseRequest = session.headers?.get("accept")
                ?.contains("text/event-stream", ignoreCase = true) == true
            if (isSseRequest) {
                // SSE 不应经过 gzip：小 token 可能被压缩层合并缓存，直到较大数据块才释放。
                requestBuilder.header("Accept", "text/event-stream")
                requestBuilder.header("Accept-Encoding", "identity")
                requestBuilder.header("Cache-Control", "no-cache")
            }
            val userAgent = session.headers?.get("x-user-agent")
                ?: session.headers?.get("user-agent")
            if (!userAgent.isNullOrEmpty()) {
                requestBuilder.header("User-Agent", userAgent)
                Logger.d(TAG, "Proxy: User-Agent=${userAgent.take(50)}...")
            }

            val referer = session.headers?.get("x-referer")
            if (!referer.isNullOrEmpty()) {
                requestBuilder.header("Referer", referer)
                Logger.d(TAG, "Proxy: Referer=$referer")
            }

            val cookie = session.headers?.get("cookie")
            val xCookie = session.headers?.get("x-cookie")
            val finalCookie = cookie ?: xCookie
            if (!finalCookie.isNullOrEmpty()) {
                requestBuilder.header("Cookie", finalCookie)
                Logger.d(TAG, "Proxy: Cookie=${finalCookie.take(50)}...")
            }

            val contentType = session.headers?.get("content-type")
            if (!contentType.isNullOrEmpty()) {
                requestBuilder.header("Content-Type", contentType)
            }

            val passthroughHeaders = listOf(
                "appkey", "checksum", "accesstoken", "nonce", "curtime",
                "timestamp", "usertoken", "version", "platform", "uuid",
                "accept", "accept-language", "authorization"
            )
            for (h in passthroughHeaders) {
                val value = session.headers?.get(h)
                if (!value.isNullOrEmpty()) {
                    requestBuilder.header(h, value)
                }
            }

                        // WebFetchTool 为浏览器受限/非白名单请求头使用此前缀传输。
            // 在原生代理边界还原为真正的上游请求头，避免 X-Requested-With 等字段丢失。
            val targetHeaderPrefix = "x-target-header-"
            val forbiddenTargetHeaders = setOf(
                "host", "connection", "content-length", "transfer-encoding", "upgrade",
                "keep-alive", "proxy-authorization", "proxy-authenticate", "te", "trailer"
            )
            session.headers?.forEach { (headerName, value) ->
                if (!headerName.startsWith(targetHeaderPrefix) || value.isEmpty()) return@forEach
                val targetName = headerName.removePrefix(targetHeaderPrefix)
                val lowerName = targetName.lowercase()
                val validName = targetName.isNotBlank() && targetName.all {
                    it.isLetterOrDigit() || it in "!#$%&'*+-.^`|~"
                }
                if (!validName || forbiddenTargetHeaders.contains(lowerName)
                    || lowerName.startsWith("proxy-") || lowerName.startsWith("cf-")
                    || lowerName.startsWith("x-target-header-")) return@forEach
                requestBuilder.header(targetName, value)
            }

            val origin = session.headers?.get("origin")
            if (!origin.isNullOrEmpty()) {
                requestBuilder.header("Origin", origin)
            }

            if (session.method == NanoHTTPD.Method.POST) {
                val mediaType = (contentType ?: "application/x-www-form-urlencoded").toMediaType()
                val body = if (postBodyBytes != null) {
                    postBodyBytes.toRequestBody(mediaType)
                } else {
                    (postBodyText ?: "").toRequestBody(mediaType)
                }
                val postBodyDesc = postBodyBytes?.let { "${it.size} bytes (raw)" }
                    ?: (postBodyText ?: "").take(100)
                Logger.d(TAG, "Proxy: POST body = $postBodyDesc")
                requestBuilder.post(body)
            }

            val requestedReadTimeoutMs = session.headers?.get(READ_TIMEOUT_HEADER)
                ?.toLongOrNull()
                ?.takeIf { it > 0L }
                ?: DEFAULT_READ_TIMEOUT_MS
            val readTimeoutMs = requestedReadTimeoutMs.coerceAtMost(MAX_READ_TIMEOUT_MS)
            val requestClient = if (readTimeoutMs == DEFAULT_READ_TIMEOUT_MS) {
                client
            } else {
                client.newBuilder().readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS).build()
            }
            Logger.d(TAG, "Proxy: read timeout = ${readTimeoutMs}ms")

            val response = requestClient.newCall(requestBuilder.build()).execute()
            val elapsed = System.currentTimeMillis() - startTime
            val responseContentType = response.header("Content-Type", "application/json") ?: "application/json"
            val contentLength = response.body?.contentLength() ?: -1L
            val inputStream = response.body?.byteStream()

            Logger.i(TAG, "Proxy << $method $targetUrl -> ${response.code} (${elapsed}ms, ${if (contentLength > 0) "$contentLength bytes" else "chunked"})")

            val proxyResponse = if (inputStream != null && contentLength > 0) {
                ProxyResponse(
                    NanoHTTPD.Response.Status.lookup(response.code),
                    responseContentType,
                    inputStream,
                    contentLength,
                    response
                )
            } else if (inputStream != null) {
                ProxyResponse(
                    NanoHTTPD.Response.Status.lookup(response.code),
                    responseContentType,
                    inputStream,
                    -1L,
                    response
                )
            } else {
                ProxyResponse(
                    NanoHTTPD.Response.Status.lookup(response.code),
                    responseContentType,
                    java.io.ByteArrayInputStream(ByteArray(0)),
                    0L,
                    response
                )
            }

            proxyResponse.apply {
                addHeader("Access-Control-Allow-Origin", "*")
                addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                addHeader("Access-Control-Allow-Headers", "*")
                addHeader("Access-Control-Expose-Headers", "X-Set-Cookie")

                val setCookies = response.headers("Set-Cookie")
                for (setCookie in setCookies) {
                    addHeader("X-Set-Cookie", setCookie)
                }
            }
        } catch (e: Exception) {
            val elapsed = System.currentTimeMillis() - startTime
            Logger.e(TAG, "Proxy !! $method $targetUrl FAILED (${elapsed}ms): ${e.message}")
            NanoHTTPD.newFixedLengthResponse(
                NanoHTTPD.Response.Status.INTERNAL_ERROR, "application/json",
                "{\"error\":\"proxy_failed\"}"
            )
        }
    }

    private fun isRawBodyContentType(contentType: String?): Boolean {
        val ct = contentType?.lowercase()?.trim() ?: return true
        return !ct.startsWith("application/x-www-form-urlencoded")
    }

    private fun readRawPostBody(session: NanoHTTPD.IHTTPSession): ByteArray {
        val headerValue = session.headers?.get("content-length")?.trim()
        val declared = headerValue?.toLongOrNull()
        val input: InputStream = session.getInputStream()
        val out = ByteArrayOutputStream()
        if (declared != null && declared > 0 && declared <= Int.MAX_VALUE) {
            val buf = ByteArray(declared.toInt())
            var off = 0
            while (off < buf.size) {
                val n = input.read(buf, off, buf.size - off)
                if (n < 0) break
                off += n
            }
            out.write(buf, 0, off)
        } else {
            val buf = ByteArray(512)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
            }
        }
        return out.toByteArray()
    }

    private fun buildPostData(parms: Map<String, String>?, contentType: String?): String {
        if (parms == null) return ""
        if (contentType?.contains("application/json") == true) {
            return ""
        }
        if (contentType?.contains("application/x-www-form-urlencoded") == true) {
            return parms
                .filterKeys { it != "url" }
                .entries
                .joinToString("&") { (key, value) ->
                    "${URLEncoder.encode(key, "UTF-8")}=${URLEncoder.encode(value, "UTF-8")}"
                }
        }
        return ""
    }
}
