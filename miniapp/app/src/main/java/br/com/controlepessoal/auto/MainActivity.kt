package br.com.controlepessoal.auto

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast

/** Tela inicial: permissão de notificações, token e pendentes para reabrir. */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val etToken = findViewById<EditText>(R.id.etToken)
        etToken.setText(getSharedPreferences(FormActivity.PREFS, MODE_PRIVATE).getString(FormActivity.PREF_TOKEN, ""))

        findViewById<Button>(R.id.btnAcesso).setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            } catch (e: Exception) {
                Toast.makeText(this, "Não consegui abrir os ajustes de notificação.", Toast.LENGTH_LONG).show()
            }
        }
        findViewById<Button>(R.id.btnSalvarToken).setOnClickListener {
            getSharedPreferences(FormActivity.PREFS, MODE_PRIVATE).edit()
                .putString(FormActivity.PREF_TOKEN, etToken.text.toString().trim())
                .apply()
            Toast.makeText(this, "Token salvo.", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onResume() {
        super.onResume()
        atualizarPendentes()
    }

    private fun atualizarPendentes() {
        val container = findViewById<LinearLayout>(R.id.listaPendentes) ?: return
        container.removeAllViews()
        val lista = Pendentes.list(this)
        if (lista.isEmpty()) {
            container.addView(TextView(this).apply {
                text = "Nenhuma pendência. Notificações de Pix/compra dos bancos aparecerão aqui."
                setTextColor(Color.parseColor("#94a3b8"))
                textSize = 13f
            })
            return
        }
        for (p in lista) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, 8, 0, 8)
            }
            row.addView(TextView(this).apply {
                text = "${Notificacoes.formatarValor(p.valor)} — ${p.descricao} (${p.banco})"
                setTextColor(Color.parseColor("#f1f5f9"))
                textSize = 14f
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            })
            row.addView(Button(this).apply {
                text = "Revisar"
                setOnClickListener {
                    startActivity(Intent(this@MainActivity, FormActivity::class.java).apply {
                        putExtra(FormActivity.EXTRA_ID, p.id)
                    })
                }
            })
            container.addView(row)
        }
    }
}
