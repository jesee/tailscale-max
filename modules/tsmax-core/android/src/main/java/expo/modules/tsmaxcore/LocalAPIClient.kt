package expo.modules.tsmaxcore

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.io.InputStream
import kotlin.coroutines.CoroutineContext

class LocalAPIException(
  val statusCode: Int,
  val responseBody: String,
  message: String = "LocalAPI HTTP $statusCode: $responseBody"
) : Exception(message)

data class LocalAPIHttpResponse(
  val statusCode: Int,
  val body: ByteArray
) {
  fun bodyAsString(): String = body.toString(Charsets.UTF_8)
}

class ByteArrayInputStreamAdapter(
  private val stream: InputStream
) : libtailscale.InputStream {

  constructor(bytes: ByteArray) : this(ByteArrayInputStream(bytes))

  override fun read(): ByteArray? {
    val buffer = ByteArray(4096)
    val count = stream.read(buffer)
    if (count == -1) {
      return null
    }
    return if (count == buffer.size) buffer else buffer.copyOf(count)
  }

  override fun close() {
    stream.close()
  }
}

class LocalAPIClient(
  private val appProvider: () -> libtailscale.Application,
  private val ioDispatcher: CoroutineContext = Dispatchers.IO
) {

  suspend fun get(endpoint: String, timeoutMillis: Long = DEFAULT_TIMEOUT_MS): LocalAPIHttpResponse =
    request("GET", endpoint, null, timeoutMillis)

  suspend fun post(
    endpoint: String,
    body: ByteArray? = null,
    timeoutMillis: Long = DEFAULT_TIMEOUT_MS
  ): LocalAPIHttpResponse = request("POST", endpoint, body, timeoutMillis)

  suspend fun put(
    endpoint: String,
    body: ByteArray? = null,
    timeoutMillis: Long = DEFAULT_TIMEOUT_MS
  ): LocalAPIHttpResponse = request("PUT", endpoint, body, timeoutMillis)

  suspend fun patch(
    endpoint: String,
    body: ByteArray? = null,
    timeoutMillis: Long = DEFAULT_TIMEOUT_MS
  ): LocalAPIHttpResponse = request("PATCH", endpoint, body, timeoutMillis)

  suspend fun delete(
    endpoint: String,
    body: ByteArray? = null,
    timeoutMillis: Long = DEFAULT_TIMEOUT_MS
  ): LocalAPIHttpResponse = request("DELETE", endpoint, body, timeoutMillis)

  suspend fun request(
    method: String,
    endpoint: String,
    body: ByteArray? = null,
    timeoutMillis: Long = DEFAULT_TIMEOUT_MS
  ): LocalAPIHttpResponse = withContext(ioDispatcher) {
    val fullEndpoint = normalizeEndpoint(endpoint)
    val app = appProvider()
    val inputAdapter = body?.let { ByteArrayInputStreamAdapter(it) }
    val resp = app.callLocalAPI(timeoutMillis, method, fullEndpoint, inputAdapter)
      ?: throw LocalAPIException(500, "", "LocalAPI returned null response for $method $fullEndpoint")

    val status = resp.statusCode().toInt()
    val bytes = resp.bodyBytes() ?: ByteArray(0)
    if (status >= 400) {
      throw LocalAPIException(status, bytes.toString(Charsets.UTF_8))
    }
    LocalAPIHttpResponse(statusCode = status, body = bytes)
  }

  companion object {
    const val LOCALAPI_PREFIX = "/localapi/v0/"
    const val DEFAULT_TIMEOUT_MS = 30_000L

    fun normalizeEndpoint(endpoint: String): String {
      return if (endpoint.startsWith(LOCALAPI_PREFIX)) {
        endpoint
      } else {
        LOCALAPI_PREFIX + endpoint.trimStart('/')
      }
    }
  }
}
