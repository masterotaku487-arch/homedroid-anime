package dev.homedroid

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/** Small-file FileNext client. Files over 90 MiB stay on local storage for now. */
object FileNext {
    private const val ENDPOINT = "https://openfile.one/api/v1/upload"
    private const val ME_ENDPOINT = "https://openfile.one/api/v1/me"
    private const val MAX_SIMPLE_UPLOAD = 90L * 1024 * 1024

    data class Result(val shareUrl: String, val fileId: String?)

    /** Checks an API key against GET /v1/me before it is saved, so a bad key is caught right away
     *  instead of silently falling back to local storage on the next upload. */
    fun verifyKey(apiKey: String) {
        require(apiKey.isNotBlank()) { "FileNext API key is empty" }
        val connection = (URL(ME_ENDPOINT).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            useCaches = false
            setRequestProperty("Authorization", "Bearer $apiKey")
        }
        try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                val message = runCatching { JSONObject(text).optString("error") }.getOrNull().orEmpty()
                throw IOException(
                    "FileNext rejected this key (HTTP $status)${message.takeIf { it.isNotBlank() }?.let { ": $it" } ?: ""}"
                )
            }
        } finally {
            connection.disconnect()
        }
    }

    fun upload(file: File, name: String, mime: String, apiKey: String): Result {
        require(apiKey.isNotBlank()) { "FileNext API key is empty" }
        require(file.isFile) { "upload source does not exist" }
        if (file.length() > MAX_SIMPLE_UPLOAD) {
            throw IOException("FileNext simple uploads are limited to 90 MiB; using local storage")
        }

        val boundary = "----Homedroid${UUID.randomUUID()}"
        val connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 30_000
            readTimeout = 900_000
            useCaches = false
            setRequestProperty("Authorization", "Bearer $apiKey")
            setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        }
        try {
            val prefix = ("--$boundary\r\n" +
                "Content-Disposition: form-data; name=\"file\"; filename=\"${headerName(name)}\"\r\n" +
                "Content-Type: ${if (mime.isBlank()) "application/octet-stream" else mime}\r\n\r\n").toByteArray(Charsets.UTF_8)
            val suffix = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(prefix.size.toLong() + file.length() + suffix.size)
            connection.outputStream.use { output ->
                output.write(prefix)
                file.inputStream().use { it.copyTo(output) }
                output.write(suffix)
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                val message = runCatching { JSONObject(text).optString("error") }.getOrNull().orEmpty()
                throw IOException("FileNext returned HTTP $status${message.takeIf { it.isNotBlank() }?.let { ": $it" } ?: ""}")
            }
            val body = JSONObject(text)
            val shareUrl = body.optString("share_url").trim()
            if (shareUrl.isEmpty()) throw IOException("FileNext response did not include share_url")
            return Result(shareUrl, body.optString("file_id").takeIf { it.isNotBlank() })
        } finally {
            connection.disconnect()
        }
    }

    private fun headerName(value: String): String = value
        .replace(Regex("[\\r\\n\\\"/]"), "_")
        .take(255)
        .ifBlank { "upload.bin" }
}
