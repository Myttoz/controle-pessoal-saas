package br.com.controlepessoal.auto

import android.app.Activity
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Formulário de revisão (popup): descrição vem da notificação, resto editável. */
class FormActivity : Activity() {
    companion object {
        const val EXTRA_ID = "pendente_id"
        const val PREFS = "configuracoes"
        const val PREF_TOKEN = "token_macro"
    }

    private var pendente: Pendente? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_form)

        val id = intent.getStringExtra(EXTRA_ID)
        val p = id?.let { Pendentes.get(this, it) } ?: run {
            finish()
            return
        }
        pendente = p

        val etValor = findViewById<EditText>(R.id.etValor)
        val etDescricao = findViewById<EditText>(R.id.etDescricao)
        val etData = findViewById<EditText>(R.id.etData)
        val etObs = findViewById<EditText>(R.id.etObservacao)
        val spCategoria = findViewById<Spinner>(R.id.spCategoria)
        val spForma = findViewById<Spinner>(R.id.spForma)
        val spTipo = findViewById<Spinner>(R.id.spTipo)
        val spQuem = findViewById<Spinner>(R.id.spQuem)

        findViewById<TextView>(R.id.txtOrigem).text = "Origem: ${p.banco} · ${p.texto.take(120)}"
        etValor.setText(String.format(Locale("pt", "BR"), "%.2f", p.valor))
        // Definitivo: a descrição da notificação vai para OBSERVAÇÃO;
        // DESCRIÇÃO começa vazia para o usuário preencher ao aprovar.
        etObs.setText(p.descricao)
        etData.setText(SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(p.quando)))

        fun adapter(lista: List<String>): ArrayAdapter<String> =
            ArrayAdapter(this, android.R.layout.simple_spinner_item, lista).apply {
                setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
            }
        fun selecionar(sp: Spinner, lista: List<String>, atual: String, padrao: String) {
            val idx = lista.indexOf(atual).let { if (it >= 0) it else lista.indexOf(padrao).coerceAtLeast(0) }
            sp.adapter = adapter(lista)
            sp.setSelection(idx)
        }
        selecionar(spCategoria, Config.CATEGORIAS, "", "Outros")
        selecionar(spForma, Config.FORMAS, p.forma, "Pix")
        selecionar(spTipo, Config.TIPOS, p.tipo, "PIX")
        selecionar(spQuem, Config.QUEM, "Eu", "Eu")

        findViewById<Button>(R.id.btnIgnorar).setOnClickListener {
            Pendentes.remove(this, p.id)
            Notificacoes.cancelar(this, p.id)
            Toast.makeText(this, "Lançamento ignorado.", Toast.LENGTH_SHORT).show()
            finish()
        }

        findViewById<Button>(R.id.btnSalvar).setOnClickListener {
            val token = getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_TOKEN, "") ?: ""
            if (token.isBlank()) {
                Toast.makeText(this, "Configure o token na tela inicial do app.", Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            val valor = parseValor(etValor.text.toString())
            if (valor == null || valor <= 0) {
                Toast.makeText(this, "Valor inválido.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            val btnSalvar = findViewById<Button>(R.id.btnSalvar)
            btnSalvar.isEnabled = false
            Thread {
                val r = Api.enviar(
                    token = token,
                    cartaoId = p.cartaoId,
                    valor = valor,
                    descricao = etDescricao.text.toString().trim(),
                    texto = p.texto,
                    tipo = spTipo.selectedItem?.toString() ?: p.tipo,
                    forma = spForma.selectedItem?.toString() ?: p.forma,
                    quem = spQuem.selectedItem?.toString() ?: "Eu",
                    categoria = spCategoria.selectedItem?.toString() ?: "",
                    observacao = etObs.text.toString().trim(),
                )
                runOnUiThread {
                    btnSalvar.isEnabled = true
                    if (r.ok) {
                        Pendentes.remove(this, p.id)
                        Notificacoes.cancelar(this, p.id)
                        Toast.makeText(this, "Lançamento salvo.", Toast.LENGTH_SHORT).show()
                        finish()
                    } else {
                        Toast.makeText(this, "Falha ao salvar: ${r.mensagem.take(140)}", Toast.LENGTH_LONG).show()
                    }
                }
            }.start()
        }
    }

    private fun parseValor(s: String): Double? {
        var t = s.trim().replace("R$", "").replace(" ", "")
        if (t.contains(",")) t = t.replace(".", "").replace(",", ".")
        return t.toDoubleOrNull()
    }
}
