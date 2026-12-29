package br.com.controlepessoal.auto

import android.app.Notification
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Lê notificações de banco (parse em Parser), salva como pendente, posta a
 * notificação de revisão ([Revisar]/[Cancelar]) e tenta abrir o formulário
 * por cima. Se o sistema barrar a abertura automática, a notificação fica
 * na bandeja (e na lista do app) para reabrir quando quiser.
 */
class NotifListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return
        val extras = sbn.notification?.extras ?: return
        val titulo = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val texto = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString() ?: ""
        val parsed = Parser.parse(pkg, titulo, texto) ?: return
        val agora = System.currentTimeMillis()
        if (Pendentes.ehDuplicataRecente(this, parsed.valor, parsed.descricao, agora)) return

        val p = Pendente(
            id = Pendentes.novoId(),
            valor = parsed.valor,
            descricao = parsed.descricao,
            banco = parsed.banco,
            tipo = parsed.tipo,
            forma = parsed.forma,
            cartaoId = parsed.cartaoId,
            texto = "$titulo $texto".trim(),
            quando = agora,
        )
        Pendentes.add(this, p)
        Notificacoes.postar(this, p)

        // Tenta abrir o formulário na hora (Poco: permissão de popup em fundo).
        try {
            startActivity(
                Intent(this, FormActivity::class.java).apply {
                    putExtra(FormActivity.EXTRA_ID, p.id)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
            )
        } catch (e: Exception) {
            // Permissão negada: a notificação de revisão continua disponível.
        }
    }
}
