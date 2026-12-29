package br.com.controlepessoal.auto

data class Parsed(
    val valor: Double,
    val descricao: String,
    val banco: String,
    val tipo: String,
    val forma: String,
    val cartaoId: String?,
)

/**
 * Parse de notificações de banco (formatos conhecidos + genéricos).
 * Ignora Carteira do Google/Google Pay (duplica a compra no cartão).
 */
object Parser {
    val PACOTES_IGNORADOS = setOf(
        "com.google.android.apps.wallet",
        "com.google.android.apps.pay",
        "com.google.android.gms",
        "com.android.systemui",
        "android",
    )

    private val RE_DINHEIRO = Regex("""R\$\s?([\d.]+,\d{2})""")
    private val RE_XP_COMPRA = Regex("""Compra de R\$\s?([\d.]+,\d{2}) APROVADA em (.+?)(?: via cartão digital| via cart|$|\.)""", RegexOption.IGNORE_CASE)

    fun parseValorBr(s: String): Double? =
        s.replace(".", "").replace(",", ".").toDoubleOrNull()

    private fun bancoDe(pkg: String, titulo: String, texto: String): String {
        val t = "$pkg $titulo $texto".lowercase()
        return when {
            t.contains("nubank") || pkg.contains(".nu.") || pkg.contains("nu.production") -> "Nubank"
            t.contains("mercado pago") || t.contains("mercadopago") || t.contains("mercado libre") -> "Mercado Pago"
            t.contains("xp investimentos") || t.contains("cartão xp") || t.contains("cartao xp") || pkg.contains("xpi") -> "XP"
            else -> "Outro"
        }
    }

    private fun cartaoDe(banco: String, isPix: Boolean): Triple<String, String, String?> {
        // (tipo, forma, cartaoId)
        return when (banco) {
            "Nubank" -> if (isPix) Triple("PIX", "Pix", Config.CARTAO_NUBANK_PIX)
                        else Triple("Fatura futura", "NU", Config.CARTAO_NUBANK_CREDITO)
            "XP" -> if (isPix) Triple("PIX", "Pix", null)
                    else Triple("Fatura futura", "XP", Config.CARTAO_XP_CREDITO)
            "Mercado Pago" -> if (isPix) Triple("PIX", "Pix", Config.CARTAO_MP_PIX)
                              else Triple("Fatura futura", "MP", Config.CARTAO_MP_CREDITO)
            else -> if (isPix) Triple("PIX", "Pix", null) else Triple("Fatura futura", "Pix", null)
        }
    }

    fun parse(pkg: String, titulo: String, texto: String): Parsed? {
        if (pkg in PACOTES_IGNORADOS) return null
        val tudo = "$titulo $texto".trim()
        val banco = bancoDe(pkg, titulo, texto)

        // XP (formato do print): "Compra de R$ 30,00 APROVADA em MP*BARBEARIA via cartão digital."
        RE_XP_COMPRA.find(texto)?.let { m ->
            val valor = parseValorBr(m.groupValues[1]) ?: return null
            val desc = m.groupValues[2].trim().removeSuffix(".")
            val (tipo, forma, cartao) = cartaoDe("XP", isPix = false)
            return Parsed(valor, desc.ifBlank { titulo }, "XP", tipo, forma, cartao)
        }

        val lower = tudo.lowercase()
        val ehPixRecebido = lower.contains("pix recebido") || lower.contains("recebeu um pix") || lower.contains("pix de") && lower.contains("recebido")
        val ehPixEnviado = !ehPixRecebido && (lower.contains("pix enviado") || lower.contains("enviou um pix") || lower.contains("pix aprovado"))
        val ehCompra = !ehPixEnviado && !ehPixRecebido &&
            (lower.contains("aprovada") || lower.contains("compra de r$") || lower.contains("compra aprovada"))
        if (!ehPixEnviado && !ehPixRecebido && !ehCompra) return null

        val valor = RE_DINHEIRO.find(tudo)?.let { parseValorBr(it.groupValues[1]) } ?: return null
        val isPix = ehPixEnviado || ehPixRecebido
        val (tipo, forma, cartao) = cartaoDe(banco, isPix)
        val desc = descricaoDe(titulo, texto, ehPixEnviado, ehPixRecebido) ?: titulo.ifBlank { texto.take(60) }
        return Parsed(valor, desc.trim(), banco, tipo, forma, cartao)
    }

    private fun descricaoDe(titulo: String, texto: String, enviado: Boolean, recebido: Boolean): String? {
        val padroes = if (enviado) listOf(
            Regex("""(?i)(?:para|pra)\s+(.{2,60}?)(?:\. link|via|$|\d{3}\b)"""),
            Regex("""(?i)enviou um pix[^:]*:\s*(.{2,60})"""),
        ) else if (recebido) listOf(
            Regex("""(?i)recebeu um pix[^:]*:\s*(.{2,60})"""),
            Regex("""(?i)(?:de)\s+([A-ZÀ-Ú][^.\n]{1,60})"""),
        ) else listOf(
            Regex("""(?i)(?:aprovada em|compra em|compra de[^.]*? em)\s+(.{2,60}?)(?: via|$|\.)"""),
            Regex("""(?i)^(.{2,60}?)\s*[-–—]"""),
        )
        for (re in padroes) {
            re.find(texto)?.let { return it.groupValues[1].trim().removeSuffix(".") }
            re.find(titulo)?.let { return it.groupValues[1].trim().removeSuffix(".") }
        }
        return titulo.ifBlank { null }
    }
}
