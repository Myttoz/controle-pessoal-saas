package br.com.controlepessoal.auto

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import java.text.NumberFormat
import java.util.Locale

/** Notificação persistente de revisão: [Revisar] abre o formulário; [Cancelar] descarta. */
object Notificacoes {
    private const val CHANNEL = "revisao_lancamento"

    fun garantirCanal(ctx: Context) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Revisar lançamentos", NotificationManager.IMPORTANCE_HIGH)
            )
        }
    }

    fun formatarValor(v: Double): String =
        "R$ " + NumberFormat.getNumberInstance(Locale("pt", "BR")).apply {
            minimumFractionDigits = 2
            maximumFractionDigits = 2
        }.format(v)

    fun postar(ctx: Context, p: Pendente) {
        garantirCanal(ctx)
        val intentRevisar = Intent(ctx, FormActivity::class.java).apply {
            putExtra(FormActivity.EXTRA_ID, p.id)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val piRevisar = PendingIntent.getActivity(
            ctx, p.id.hashCode(), intentRevisar,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val intentCancelar = Intent(ctx, ActionReceiver::class.java).apply {
            action = ActionReceiver.ACTION_CANCELAR
            putExtra(FormActivity.EXTRA_ID, p.id)
        }
        val piCancelar = PendingIntent.getBroadcast(
            ctx, p.id.hashCode() + 1, intentCancelar,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val texto = "${formatarValor(p.valor)} — ${p.descricao} (${p.banco})"
        val notif = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Novo lançamento para revisar")
            .setContentText(texto)
            .setStyle(Notification.BigTextStyle().bigText(texto))
            .setContentIntent(piRevisar)
            .addAction(0, "Revisar", piRevisar)
            .addAction(0, "Cancelar", piCancelar)
            .setAutoCancel(false)
            .build()
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .notify(p.id.hashCode(), notif)
    }

    fun cancelar(ctx: Context, id: String) {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id.hashCode())
    }
}

/** Botão Cancelar da notificação: descarta a pendência sem lançar nada. */
class ActionReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == ACTION_CANCELAR) {
            val id = intent.getStringExtra(FormActivity.EXTRA_ID) ?: return
            Pendentes.remove(ctx, id)
            Notificacoes.cancelar(ctx, id)
        }
    }

    companion object {
        const val ACTION_CANCELAR = "br.com.controlepessoal.auto.CANCELAR"
    }
}
