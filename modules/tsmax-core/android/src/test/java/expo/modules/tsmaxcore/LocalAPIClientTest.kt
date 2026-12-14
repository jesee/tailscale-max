package expo.modules.tsmaxcore

import kotlinx.coroutines.test.runTest
import libtailscale.Application
import libtailscale.InputStream
import libtailscale.LocalAPIResponse
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyLong
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito
import java.io.ByteArrayOutputStream

class LocalAPIClientTest {

  @Test
  fun normalizesLocalApiPrefixAndReadsBody() = runTest {
    val app = Mockito.mock(Application::class.java)
    val response = Mockito.mock(LocalAPIResponse::class.java)
    Mockito.`when`(response.statusCode()).thenReturn(200L)
    Mockito.`when`(response.bodyBytes()).thenReturn("{\"BackendState\":\"Running\"}".toByteArray())
    Mockito.`when`(app.callLocalAPI(anyLong(), anyString(), anyString(), any()))
      .thenReturn(response)

    val client = LocalAPIClient({ app }, coroutineContext)
    val res = client.get("status")

    assertEquals(200, res.statusCode)
    assertEquals("{\"BackendState\":\"Running\"}", res.bodyAsString())
    Mockito.verify(app).callLocalAPI(
      LocalAPIClient.DEFAULT_TIMEOUT_MS,
      "GET",
      "/localapi/v0/status",
      null
    )
  }

  @Test
  fun throwsLocalApiExceptionOnHttp400OrGreater() = runTest {
    val app = Mockito.mock(Application::class.java)
    val response = Mockito.mock(LocalAPIResponse::class.java)
    Mockito.`when`(response.statusCode()).thenReturn(404L)
    Mockito.`when`(response.bodyBytes()).thenReturn("profile not found".toByteArray())
    Mockito.`when`(app.callLocalAPI(anyLong(), anyString(), anyString(), any()))
      .thenReturn(response)

    val client = LocalAPIClient({ app }, coroutineContext)
    try {
      client.post("/localapi/v0/profiles/missing")
      fail("Expected LocalAPIException")
    } catch (e: LocalAPIException) {
      assertEquals(404, e.statusCode)
      assertTrue(e.responseBody.contains("profile not found"))
    }
  }

  @Test
  fun inputStreamAdapterStreamsAllBytesAndReturnsNullAtEof() {
    val payload = ByteArray(10_000) { (it % 251).toByte() }
    val adapter = ByteArrayInputStreamAdapter(payload)
    val out = ByteArrayOutputStream()
    while (true) {
      val chunk = adapter.read() ?: break
      out.write(chunk)
    }
    assertNull(adapter.read())
    adapter.close()
    assertArrayEquals(payload, out.toByteArray())
  }
}
