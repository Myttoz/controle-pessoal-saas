package br.com.controlepessoal.auto

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Envio ao Supabase via RPC ingerir_notificacao_auto (token pessoal validado no banco). */
object Api {
    data class Resultado(val ok: Boolean, val mensagem: String)

    fun enviar(
        token: String,
        cartaoId: String?,
        valor: Double,
        descricao: String,
        texto: String,
        tipo: String,
        forma: String,
        quem: String,
        categoria: String,
        observacao: String,
    ): Resultado {
        return try {
            val conn = (URL(Config.SUPABASE_URL + "/rest/v1/rpc/ingerir_notificacao_auto").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 15000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("apikey", Config.ANON_KEY)
                setRequestProperty("Authorization", "Bearer " + Config.ANON_KEY)
            }
            val corpo = JSONObject()
                .put("p_token", token)
                .put("p_cartao_id", cartaoId ?: JSONObject.NULL)
                .put("p_valor", valor)
                .put("p_descricao", descricao)
                .put("p_texto", texto)
                .put("p_tipo", tipo)
                .put("p_forma", forma)
                .put("p_quem", quem)
                .put("p_categoria", categoria.ifBlank { JSONObject.NULL })
                .put("p_observacao", observacao)
            conn.outputStream.use { it.write(corpo.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val corpoResp = conn.inputStream?.bufferedReader()?.readText()
                ?: conn.errorStream?.bufferedReader()?.readText()
                ?: ""
            conn.disconnect()
            if (code in 200..299) Resultado(true, "ok") else Resultado(false, "HTTP $code: $corpoResp")
        } catch (e: Exception) {
            Resultado(false, e.message ?: "erro de rede")
        }
    }
}
