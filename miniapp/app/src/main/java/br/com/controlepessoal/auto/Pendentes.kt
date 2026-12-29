package br.com.controlepessoal.auto

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

data class Pendente(
    val id: String,
    val valor: Double,
    val descricao: String,
    val banco: String,
    val tipo: String,
    val forma: String,
    val cartaoId: String?,
    val texto: String,
    val quando: Long,
)

/** Fila local de notificações parseadas aguardando revisão (SharedPreferences). */
object Pendentes {
    private const val PREFS = "pendentes"
    private const val KEY = "lista"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun list(ctx: Context): List<Pendente> {
        val raw = prefs(ctx).getString(KEY, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (e: Exception) { JSONArray() }
        val out = mutableListOf<Pendente>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.add(
                Pendente(
                    id = o.optString("id"),
                    valor = o.optDouble("valor", 0.0),
                    descricao = o.optString("descricao"),
                    banco = o.optString("banco"),
                    tipo = o.optString("tipo"),
                    forma = o.optString("forma"),
                    cartaoId = if (o.isNull("cartaoId")) null else o.optString("cartaoId").ifBlank { null },
                    texto = o.optString("texto"),
                    quando = o.optLong("quando", 0L),
                )
            )
        }
        return out.sortedByDescending { it.quando }
    }

    private fun saveAll(ctx: Context, lista: List<Pendente>) {
        val arr = JSONArray()
        for (p in lista) {
            arr.put(
                JSONObject()
                    .put("id", p.id)
                    .put("valor", p.valor)
                    .put("descricao", p.descricao)
                    .put("banco", p.banco)
                    .put("tipo", p.tipo)
                    .put("forma", p.forma)
                    .put("cartaoId", p.cartaoId ?: JSONObject.NULL)
                    .put("texto", p.texto)
                    .put("quando", p.quando)
            )
        }
        prefs(ctx).edit().putString(KEY, arr.toString()).apply()
    }

    fun add(ctx: Context, p: Pendente): Pendente {
        val atual = list(ctx).toMutableList()
        atual.add(0, p)
        saveAll(ctx, atual)
        return p
    }

    fun novoId(): String = UUID.randomUUID().toString()

    fun get(ctx: Context, id: String): Pendente? = list(ctx).firstOrNull { it.id == id }

    fun remove(ctx: Context, id: String) {
        saveAll(ctx, list(ctx).filter { it.id != id })
    }

    /** Duplicata recente (mesmo valor+descrição em até 2 min) para não repetir o popup. */
    fun ehDuplicataRecente(ctx: Context, valor: Double, descricao: String, agora: Long): Boolean =
        list(ctx).any {
            kotlin.math.abs(it.valor - valor) < 0.01 &&
                it.descricao.equals(descricao, ignoreCase = true) &&
                agora - it.quando < 120_000L
        }
}
